package governanceregistration

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/pilotgovernance/application"
	"go.idp.xyz/idp-parcel/internal/pilotgovernance/domain"
)

// 「改归范围」把一批已经归入某个对象范围的准入要求，在切换时刻改归另一个范围：原来那一行对照在切换时刻结束，新一行自同一
// 时刻起登，两行首尾相接；本产品在新范围、同一对能力与事实类型上的生产权威区间自切换时刻起登上（已覆盖的不另登）。原范围上
// 的区间不动——区间册只追加，那一段仍是「那时由谁写」的事实，对照挪走之后没有写再落到它上面。
//
// 整份一笔，要么全落要么全不落。开通可以停在半路——停下的那一对只是还没放行；改归停在半路是另一回事：旧行结束了、新行没登，
// 一项原本放行着的写入就此被拒。所以任何一项办不了，整份撤回，逐项说办不了在哪。
//
// 改归不追溯：要挪的那一项，切换时刻不能早于登记落册的这一刻。两人规则下提议与确认之间隔着一段，那一段里的写入是照旧范围
// 放行的；让切换时刻落在它前面，册上就会说那些写入归新范围，而它们从没被新范围的区间与暂停判过。切换时刻过了还没确认的，
// 重新提议。
//
// 重放同一份：切换时刻生效的已是新范围那一行，区间已覆盖，逐项答已在位，册上不多一行。

// 改归的答复词。
const (
	rescopeRescoped       = "RESCOPED"
	rescopeAlreadyInPlace = "ALREADY_RESCOPED"
	rescopeRefused        = "RESCOPE_REFUSED"

	// rescopeItemLimit 与开通同一个上限，理由相同：一次看过的一批。
	rescopeItemLimit = 200
)

// errRescopeNotLanded 让改归那一笔事务在有一项办不了时整笔撤回。它只在事务闭包与 perform 之间传话，不是故障。
var errRescopeNotLanded = errors.New("admission rescope did not land")

// rescopeMappings 是改归对准入范围对照册的依赖：读一个键的各行、结束一行、登一行。aipg.AdmissionScopeMappings 满足它。
type rescopeMappings interface {
	accessidentity.AdmissionScopeMappingReader
	accessidentity.AdmissionScopeMappingRegistrar
}

type rescopeItemDocument struct {
	Capability string `json:"capability"`
	FactKind   string `json:"factKind"`
}

// rescopeRequestDocument 是管理台送来的那一半：改归到哪、何时切、凭什么、哪几项。租户与权威串不在里面——那两格由登记台从
// 认证信封与部署取值填，页上传不进来。
type rescopeRequestDocument struct {
	ToScope  string                `json:"toScope"`
	SwitchAt time.Time             `json:"switchAt"`
	Basis    string                `json:"basis"`
	Items    []rescopeItemDocument `json:"items"`
}

// admissionRescopeDocument 是登记链收的整份输入，也是提议册里存下、确认人看到的那一份。受控命令行跑这一种时，租户与权威串
// 同别的格一样来自输入文件。
type admissionRescopeDocument struct {
	Tenant    string                `json:"tenant"`
	Authority string                `json:"authority"`
	ToScope   string                `json:"toScope"`
	SwitchAt  time.Time             `json:"switchAt"`
	Basis     string                `json:"basis"`
	Items     []rescopeItemDocument `json:"items"`
}

type admissionRescope struct {
	tenant    string
	authority string
	toScope   string
	switchAt  time.Time
	basis     string
	items     []accessidentity.AdmissionRequirement
}

func admissionRescopeFromJSON(raw []byte) (admissionRescope, error) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var document admissionRescopeDocument
	if err := decoder.Decode(&document); err != nil {
		return admissionRescope{}, fmt.Errorf("改归范围输入不是本入口的形状：%w", err)
	}
	input := admissionRescope{
		tenant: strings.TrimSpace(document.Tenant), authority: strings.TrimSpace(document.Authority),
		toScope: strings.TrimSpace(document.ToScope), switchAt: document.SwitchAt, basis: strings.TrimSpace(document.Basis),
	}
	if input.tenant == "" || input.authority == "" || input.toScope == "" || input.switchAt.IsZero() || input.basis == "" {
		return admissionRescope{}, errors.New("改归范围缺件：租户、权威串、新的对象范围、切换时刻与依据都要给")
	}
	if len(document.Items) == 0 || len(document.Items) > rescopeItemLimit {
		return admissionRescope{}, fmt.Errorf("改归范围一次办 1 到 %d 项", rescopeItemLimit)
	}
	seen := map[accessidentity.AdmissionRequirement]bool{}
	for _, item := range document.Items {
		requirement := accessidentity.AdmissionRequirement{
			Capability: strings.TrimSpace(item.Capability), FactKind: strings.TrimSpace(item.FactKind),
		}
		if requirement.Capability == "" || requirement.FactKind == "" {
			return admissionRescope{}, errors.New("改归范围的每一项都要给能力与事实类型")
		}
		// 同一项写两遍不算两项：第二遍读不到第一遍在这一笔里刚登的区间，会把它当冲突。
		if seen[requirement] {
			return admissionRescope{}, fmt.Errorf("改归范围里 %s/%s 重复了", requirement.Capability, requirement.FactKind)
		}
		seen[requirement] = true
		input.items = append(input.items, requirement)
	}
	return input, nil
}

// rescopeDocumentFor 把管理台送来的那一半补成整份：租户取认证信封的，权威串取本部署的。
func rescopeDocumentFor(tenant, authority string, payload []byte) ([]byte, error) {
	decoder := json.NewDecoder(bytes.NewReader(payload))
	decoder.DisallowUnknownFields()
	var request rescopeRequestDocument
	if err := decoder.Decode(&request); err != nil {
		return nil, domain.ErrIncompleteRegistrationProposal
	}
	return json.Marshal(admissionRescopeDocument{
		Tenant: tenant, Authority: authority, ToScope: request.ToScope, SwitchAt: request.SwitchAt,
		Basis: request.Basis, Items: request.Items,
	})
}

// rescopeTenantOf 读一份存下的改归输入是哪个租户的；读不出答空串。
func rescopeTenantOf(payload []byte) string {
	var document struct {
		Tenant string `json:"tenant"`
	}
	if json.Unmarshal(payload, &document) != nil {
		return ""
	}
	return strings.TrimSpace(document.Tenant)
}

func rescopeReference(input admissionRescope) string {
	return input.tenant + "/" + input.toScope + "/" + input.switchAt.UTC().Format(time.RFC3339)
}

// rescopeMappingID 是改归登的新一行对照的标识：同一项、同一个切换时刻总是同一个标识，重放答「已在册」。
func rescopeMappingID(requirement accessidentity.AdmissionRequirement, switchAt time.Time) string {
	return "RESCOPE/" + requirement.Capability + "/" + requirement.FactKind + "/" + switchAt.UTC().Format("20060102T150405Z")
}

type rescopeResult struct {
	// moved 是这一份里真动了册的项数；零即整份已在位。
	moved    int
	refusals []string
}

// rescope 在调用方开的事务里逐项改归。办不了的项记进 refusals，不中断——人一次看全哪几项办不了；调用方见 refusals 非空即整笔撤回。
// 返回 error 的只有依赖故障。
func rescope(ctx context.Context, regs registrars, input admissionRescope) (rescopeResult, error) {
	var result rescopeResult
	if regs.mappings == nil || regs.intervalBook == nil {
		return result, errors.New("改归范围的对照册与区间册没有装配")
	}
	coverage, err := application.NewAuthorityCoverage(regs.intervalBook, input.authority)
	if err != nil {
		return result, err
	}
	for _, requirement := range input.items {
		moved, refusal, err := rescopeOne(ctx, regs, coverage, input, requirement)
		if err != nil {
			return result, err
		}
		if refusal != "" {
			result.refusals = append(result.refusals, requirement.Capability+"/"+requirement.FactKind+"："+refusal)
			continue
		}
		if moved {
			result.moved++
		}
	}
	return result, nil
}

func rescopeOne(
	ctx context.Context,
	regs registrars,
	coverage *application.AuthorityCoverage,
	input admissionRescope,
	requirement accessidentity.AdmissionRequirement,
) (bool, string, error) {
	recorded, err := regs.mappings.FindAdmissionScopeMappings(ctx, input.tenant, requirement)
	if err != nil {
		return false, "", err
	}
	var effective []accessidentity.RecordedAdmissionScopeMapping
	for _, row := range recorded {
		if row.EffectiveAt(input.switchAt) {
			effective = append(effective, row)
		}
	}
	switch {
	case len(effective) == 0:
		return false, "切换时刻没有生效中的归属；没归过范围的写入直接放行即可", nil
	case len(effective) > 1:
		return false, "切换时刻有两行归属同时生效，要先结束其中一行", nil
	}
	current := effective[0].Mapping()
	moved := false
	if current.ObjectScope() != input.toScope {
		if input.switchAt.Before(regs.clock.Now()) {
			return false, "切换时刻已经过去，改归不追溯；把切换时刻定在确认之后重新提议", nil
		}
		refusal, err := moveMapping(ctx, regs, input, requirement, current)
		if err != nil || refusal != "" {
			return false, refusal, err
		}
		moved = true
	}

	covered, err := coverage.Covers(ctx, application.AuthorityCoordinates{
		ObjectScope: input.toScope, Capability: requirement.Capability, FactKind: requirement.FactKind,
	}, input.switchAt)
	if err != nil {
		return false, "", err
	}
	if covered {
		return moved, "", nil
	}
	registered, err := regs.intervals.Handle(ctx, domain.AuthorityInterval{
		ObjectScope: input.toScope, Capability: requirement.Capability, FactKind: requirement.FactKind,
		Authority: input.authority, From: input.switchAt,
	})
	if err != nil {
		return false, "", err
	}
	switch registered.Outcome() {
	case application.IntervalRegistered:
		return true, "", nil
	case application.IntervalAlreadyRegistered:
		return moved, "", nil
	case application.IntervalConflictBlocked:
		return false, "新范围上的生产权威区间登不上，与在册的区间冲突：" + strings.Join(conflictLines(registered.Conflicts()), "；"), nil
	case application.IntervalUndecided:
		return false, "", errors.New("生产权威区间落没落不知道")
	default:
		return false, "新范围上的生产权威区间不成立（" + registered.Outcome().String() + "）", nil
	}
}

// moveMapping 结束原来那一行、自同一时刻起登新一行，新一行沿用原来那一行自带的终点。
func moveMapping(
	ctx context.Context,
	regs registrars,
	input admissionRescope,
	requirement accessidentity.AdmissionRequirement,
	current accessidentity.AdmissionScopeMapping,
) (string, error) {
	end, err := accessidentity.NewAdmissionScopeMappingEnd(input.tenant, current.MappingID(), input.switchAt, input.basis)
	if err != nil {
		return "原归属的结束缺件", nil
	}
	ended, err := regs.mappings.RegisterAdmissionScopeMappingEnd(ctx, end)
	if err != nil {
		return "", err
	}
	switch ended {
	case accessidentity.AdmissionScopeMappingRecorded, accessidentity.AdmissionScopeMappingAlreadyRegistered:
	case accessidentity.AdmissionScopeMappingContentConflict:
		return fmt.Sprintf("原归属（%s）已经登过另一个结束时刻，改归要等它结束之后另行放行", current.ObjectScope()), nil
	default:
		return fmt.Sprintf("原归属（%s）结束不了（%s）", current.ObjectScope(), ended), nil
	}

	// 原归属自带终点的，新归属沿用同一个终点：改归换的是范围，不该顺手把一段有期限的准入变成无期限。
	endsAt, _ := current.Interval().EndsAt()
	interval, err := accessidentity.NewEffectiveInterval(input.switchAt, endsAt)
	if err != nil {
		return "切换时刻不成立", nil
	}
	mapping, err := accessidentity.NewAdmissionScopeMapping(input.tenant, rescopeMappingID(requirement, input.switchAt),
		requirement, input.toScope, interval, input.basis)
	switch {
	case errors.Is(err, accessidentity.ErrAdmissionRequirementUnknown):
		return "没有哪一口问这一对准入要求", nil
	case err != nil:
		return "新归属缺件", nil
	}
	registered, err := regs.mappings.RegisterAdmissionScopeMapping(ctx, mapping)
	if err != nil {
		return "", err
	}
	switch registered {
	case accessidentity.AdmissionScopeMappingRecorded, accessidentity.AdmissionScopeMappingAlreadyRegistered:
		return "", nil
	case accessidentity.AdmissionScopeMappingOverlaps:
		return "切换时刻之后已有别的归属登着；把切换时刻挪到它之后，或先结束那一行", nil
	default:
		return "同标识的归属已按另一份内容在册", nil
	}
}

// rescopeAnswer 把改归的结果译成一格答复。
func rescopeAnswer(command domain.ChannelCommand, input admissionRescope, result rescopeResult) Answer {
	answer := Answer{Command: command, Reference: rescopeReference(input), Conflicts: result.refusals}
	at := input.switchAt.UTC().Format(time.RFC3339)
	switch {
	case len(result.refusals) > 0:
		answer.Verdict, answer.Outcome = GovernanceAnswer, rescopeRefused
		answer.Message = fmt.Sprintf("%s: 未改归：%d 项里有 %d 项办不了，整份没有落册\n%s",
			command, len(input.items), len(result.refusals), indented(result.refusals))
	case result.moved > 0:
		answer.Verdict, answer.Outcome, answer.Landed = Registered, rescopeRescoped, true
		answer.Message = fmt.Sprintf("%s: 已改归 %d 项到 %s，自 %s 起", command, len(input.items), input.toScope, at)
	default:
		answer.Verdict, answer.Outcome, answer.Landed = Registered, rescopeAlreadyInPlace, true
		answer.Message = fmt.Sprintf("%s: %d 项在 %s 已归在 %s，册上没有新增", command, len(input.items), at, input.toScope)
	}
	return answer
}
