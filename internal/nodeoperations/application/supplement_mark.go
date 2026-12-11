package application

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
)

// 本文件是补录货物上的号码（node-operations「补录货物上的号码」）：一件待识别实物，送站时扫到或录入的号认不出——号填错了、录成了
// 运单号，或货上本没号——网点照货物再看一遍、或与交货人核对之后，把货上的号补录进来。补录是又一次观察，不是身份判断：身份照旧
// 由 PS 答，补完立即拿补录的号走收寄步骤 4 同一份身份判断。原来那次送站的来源不改，补录随追加的那一版保全。

// ErrSupplementCommandRejected 说明补录命令本身缺件（租户、判断版本、号码、补录人或所凭依据），重发同样的内容不会变好。
var ErrSupplementCommandRejected = errors.New("node operations: mark supplement command rejected")

// SupplementOutcome 是一次补录的应用结果。追加了一版的、已有结果的、补录冲突的，与说明为什么不补录的，都是形成了的答案。
type SupplementOutcome uint8

const (
	SupplementOutcomeInvalid SupplementOutcome = iota
	// SupplementIntakeFormed：按补录的号唯一识别、包裹没有关联到别的实物，追加了一版`节点收寄已形成`并交出收寄意图。
	SupplementIntakeFormed
	// SupplementIdentityConflict：按补录的号答多候选、带歧义信号的一个候选，或唯一但包裹已关联到别的实物，追加了冲突版。
	SupplementIdentityConflict
	// SupplementStillPending：按补录的号仍是零候选或范围未证，照样追加了一版「待识别 · 已核对」——补录的号要留在册上，PS 日后
	// 形成这个号的关联时，门铃才找得到这一件。
	SupplementStillPending
	// SupplementExistingResult：同一版已按同一个号补录过（重放），或指名的那一版已有后继；答当前有效那一版，不再追加。
	SupplementExistingResult
	// SupplementConflict：指名的那一版已补录过另一个号。要再补，指名补录之后的当前有效版本。
	SupplementConflict
	// SupplementIdentityConflictRecorded：指名的待识别记着身份冲突，来由不是只因歧义信号；这几格只经身份冲突处置解除（ADR-0210
	// 决定一），补录一个号替不了那次处置。
	SupplementIdentityConflictRecorded
	// SupplementSourceNotPreserved：指名的是来源保全之前落下的行，没有来源文档可随之保全补录。
	SupplementSourceNotPreserved
	// SupplementNotPendingIdentification：指名的那一版不是待识别实物（已形成、未收寄或待确认）。
	SupplementNotPendingIdentification
)

func (outcome SupplementOutcome) String() string {
	switch outcome {
	case SupplementIntakeFormed:
		return "INTAKE_FORMED"
	case SupplementIdentityConflict:
		return "IDENTITY_CONFLICT"
	case SupplementStillPending:
		return "STILL_PENDING_IDENTIFICATION"
	case SupplementExistingResult:
		return "EXISTING_RESULT"
	case SupplementConflict:
		return "SUPPLEMENT_CONFLICT"
	case SupplementIdentityConflictRecorded:
		return "IDENTITY_CONFLICT_RECORDED"
	case SupplementSourceNotPreserved:
		return "SOURCE_NOT_PRESERVED"
	case SupplementNotPendingIdentification:
		return "NOT_PENDING_IDENTIFICATION"
	default:
		return ""
	}
}

// SupplementMarkCommand 指名一件待识别实物补录号码：租户与补录人只取认证结果，判断版本是收寄册上那一版，号码与所凭依据由补录人写。
type SupplementMarkCommand struct {
	TenantID   domain.TenantID
	Version    domain.IntakeResultVersion
	Mark       string
	RecordedBy string
	Basis      string
}

// SupplementMarkResult 是一次补录的结果。Record 交回这一格答复所说的那一版：追加了一版的各格是追加的那一版，已有结果与补录冲突是
// 当前有效那一版或先补录的那一版，其余是指名的那一版本身。
type SupplementMarkResult struct {
	outcome      SupplementOutcome
	supplemented domain.IntakeResultVersion
	record       ports.ReceptionRecord
	hasRecord    bool
}

func (result SupplementMarkResult) Outcome() SupplementOutcome { return result.outcome }

// Supplemented 是指名补录的那一版判断版本。
func (result SupplementMarkResult) Supplemented() domain.IntakeResultVersion {
	return result.supplemented
}

func (result SupplementMarkResult) Record() (ports.ReceptionRecord, bool) {
	return result.record, result.hasRecord
}

// Supplement 给指名的那一件补录号码。补录对象与重核对象同一组条件（当前有效版本是待识别、不带关联、不记身份冲突或冲突来由是只因
// 歧义信号、来源已保全），判不过的各答一格业务结果；指名本租户册上没有的版本交回 ErrRecheckSubjectNotFound。
//
// 与重核不同，按补录的号仍认不出也照样追加：重核问的是册上已有的号，答案不变就不必多一行；补录带来的是册上还没有的号，不落册
// 它就丢了，PS 日后形成这个号的关联时门铃也找不到这一件。身份核对读不动不形成答案、什么也不写（交回带 ErrParcelIdentityUnreadable
// 的错），补录人稍后重试——落一版「未核对」会把补录的号说成问过了。
//
// 调用方负责事务，理由同 Recheck：身份判断里的包裹锁、追加的那一版与它的意图必须同生共死。
func (handler *RecheckPendingIdentityHandler) Supplement(
	ctx context.Context,
	command SupplementMarkCommand,
) (SupplementMarkResult, error) {
	if strings.TrimSpace(command.TenantID.String()) == "" || strings.TrimSpace(command.Version.String()) == "" {
		return SupplementMarkResult{}, fmt.Errorf("%w: tenant and judgment version are required", ErrSupplementCommandRejected)
	}
	supplement, err := domain.NewMarkSupplement(command.Mark, command.RecordedBy, command.Basis)
	if err != nil {
		return SupplementMarkResult{}, fmt.Errorf("%w: %v", ErrSupplementCommandRejected, err)
	}
	record, found, err := handler.deps.Pending.FindByJudgmentVersion(ctx, command.TenantID, command.Version)
	if err != nil {
		return SupplementMarkResult{}, fmt.Errorf("find the named judgment: %w", err)
	}
	if !found {
		return SupplementMarkResult{}, ErrRecheckSubjectNotFound
	}
	answered := func(outcome SupplementOutcome, about ports.ReceptionRecord) SupplementMarkResult {
		return SupplementMarkResult{outcome: outcome, supplemented: record.JudgmentVersion, record: about, hasRecord: true}
	}

	// 先认重放：同一版补录过就有派生键上的那一行，不论那一版此刻还是不是当前有效版本。
	key := ports.ReceptionKey{TenantID: record.Key.TenantID, SourceID: markSupplementSourceID(record.JudgmentVersion)}
	earlier, recorded, err := handler.deps.Receptions.FindByKey(ctx, key)
	if err != nil {
		return SupplementMarkResult{}, fmt.Errorf("find an earlier supplement of the named judgment: %w", err)
	}
	if recorded {
		return answered(replayedSupplementOutcome(earlier, supplement), earlier), nil
	}

	_, associated := record.Intake.Association()
	switch {
	case record.Kind != ports.RecordPendingIdentification || associated:
		return answered(SupplementNotPendingIdentification, record), nil
	case record.IdentityConflict && record.IdentityConflictCause != ports.ConflictByAmbiguityOnly:
		return answered(SupplementIdentityConflictRecorded, record), nil
	case !record.Source.Preserved():
		return answered(SupplementSourceNotPreserved, record), nil
	}
	tenant := record.Key.TenantID
	current, err := handler.deps.Receptions.CurrentVersion(ctx, tenant, record.JudgmentVersion)
	if err != nil {
		return SupplementMarkResult{}, fmt.Errorf("current version of the named judgment: %w", err)
	}
	if current != record.JudgmentVersion {
		// 补录要接在当前有效那一版之后：接在旧版上，就是在操作者没看过的那一版上补录。答当前有效那一版，由人对着它再补。
		head, found, err := handler.deps.Pending.FindByJudgmentVersion(ctx, tenant, current)
		if err != nil {
			return SupplementMarkResult{}, fmt.Errorf("read the current judgment: %w", err)
		}
		if !found {
			return SupplementMarkResult{}, fmt.Errorf("node operations: current judgment %q is not readable", current)
		}
		return answered(SupplementExistingResult, head), nil
	}

	source, err := record.Source.WithSupplement(supplement)
	if err != nil {
		return SupplementMarkResult{}, fmt.Errorf("%w: %v", ErrSupplementCommandRejected, err)
	}
	// 范围与重核同一种重算：按存下的依据与此刻的证据状态，时窗按原收寄的业务时间判（ADR-0212 决定六）；处置确认过「不是」的那件
	// 照旧排除（ADR-0210 决定九）。
	judgment, err := identityJudge{
		identity:   handler.deps.Identity,
		services:   handler.deps.ServiceResults,
		receptions: handler.deps.Receptions,
		scope:      handler.deps.Scope,
		excluded:   record.Disposition.ExcludedFor(record.Intake.Unit()),
	}.judge(ctx, tenant, identitySubject{
		mark:           ports.ExternalMarkObservation{Mark: source.EffectiveMark()},
		unit:           record.Intake.Unit(),
		node:           record.Intake.Node(),
		receivedAt:     record.Intake.ReceivedAt(),
		basis:          source.ScopeBasis,
		afterReception: true,
	})
	if err != nil {
		return SupplementMarkResult{}, err
	}
	// 拼法与重核追加的那一版相同，只换来源标识与来源文档。
	appended, err := handler.appendedVersion(ctx, record, judgment)
	if err != nil {
		return SupplementMarkResult{}, err
	}
	appended.Key = key
	appended.Source = source
	saved, err := handler.deps.Receptions.Save(ctx, appended)
	if err != nil {
		return SupplementMarkResult{}, fmt.Errorf("record the supplemented judgment: %w", err)
	}
	switch saved {
	case ports.ReceptionSaved:
	case ports.ReceptionAlreadyRecorded:
		// 派生键已在册：并发里另一方先补录了这一版，读回它作答。它的意图与它同一笔交出，这里不重发。
		winner, found, err := handler.deps.Receptions.FindByKey(ctx, key)
		if err != nil {
			return SupplementMarkResult{}, fmt.Errorf("read back the supplemented judgment: %w", err)
		}
		if !found {
			return SupplementMarkResult{}, errors.New("node operations: supplemented judgment already recorded but not readable")
		}
		return answered(replayedSupplementOutcome(winner, supplement), winner), nil
	default:
		return SupplementMarkResult{}, fmt.Errorf("%w: %d", ErrUnexpectedReceptionSave, saved)
	}
	if judgment.identified {
		// 意图交不出去就不形成答案，理由同重核：补录口没有人读续办引用。
		if _, err := handOffIntake(ctx, handler.deps.Downstream, appended); err != nil {
			return SupplementMarkResult{}, fmt.Errorf("hand off the supplemented intake: %w", err)
		}
		return answered(SupplementIntakeFormed, appended), nil
	}
	if judgment.conflict() {
		if len(judgment.others) > 0 {
			if err := appendIdentityConflicts(ctx, handler.deps.Receptions, handler.deps.Versions, appended, judgment.others); err != nil {
				return SupplementMarkResult{}, err
			}
		}
		return answered(SupplementIdentityConflict, appended), nil
	}
	return answered(SupplementStillPending, appended), nil
}

// replayedSupplementOutcome 判派生键上那一行与这次补录是不是同一笔：补录的号相同是重放，答已有结果；不同是补录冲突——同一版只接
// 一次补录，另一个号要接在当前有效那一版之后。补录人与所凭依据不进比对，同 EnteredBy 与原件不进收寄的内容指纹：换一个人照同一个
// 号重录，答的是已有结果。
func replayedSupplementOutcome(earlier ports.ReceptionRecord, supplement domain.MarkSupplement) SupplementOutcome {
	if earlier.Source.Supplement.Mark == supplement.Mark {
		return SupplementExistingResult
	}
	return SupplementConflict
}

// markSupplementSourceID 派生补录追加版的来源标识：由指名补录的那一版判断版本派生，同一版再补录撞键即重放。手法与理由同
// identityRecheckSourceID，前缀把补录与重核、设备上报分开。
func markSupplementSourceID(supplemented domain.IntakeResultVersion) string {
	return "MARK-SUPPLEMENT/" + supplemented.String()
}
