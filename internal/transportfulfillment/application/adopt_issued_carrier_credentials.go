package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件把外部方给一件载运对象签发的号登成外部承运凭证，并让凭证跟着号的适用状态走：号还适用，凭证就在册；号被作废
// 或被替代，凭证落同一格终态。它不另立一套登记规则——首登与改变适用关系都交给人工登记口后面的同一只编排
// （RegisterExternalCarrierCredentialHandler），这里只决定「对哪个号、做哪一步」。
//
// 每次都按来源此刻的全貌对一遍，不记「上次做到哪」：同一件对象先后来几次（定案、作废、换单各一次），每次读到的都是
// 当下，登记编排按（凭证，版本）认重放，做过的那一步再做一遍落在`已有版本`上。

// ErrIssuedCredentialAdoptionUndecided 说明这一次没做完：来源读不动，或凭证登记册此刻读写不动。过一会儿重来即可。
var ErrIssuedCredentialAdoptionUndecided = errors.New("transport fulfillment: issued carrier credential adoption is undecided")

// ErrIssuedCredentialIdentifiesAnotherObject 说明外部方签给这件对象的号，在凭证登记册上已经指着另一个对象。本编排不
// 顶替（登记册按内容分重放与冲突，不按最后到达顶替），也不装作登好了：凭这个号进来的轨迹会落到那另一个对象上，要人来
// 看是哪一边错了。重来不会变。
var ErrIssuedCredentialIdentifiesAnotherObject = errors.New(
	"transport fulfillment: the issued credential is already registered to another object")

// issuedCredentialVersionPrefix 是本编排登的版本的名字空间：版本取自形成这个号的来源事实，同一件事再来认得出是重放；
// 人工登记的版本由登记的人指名，带着这个前缀就不会与它撞。
const issuedCredentialVersionPrefix = "ISSUED/"

// IssuedCredentialRegistrar 是本编排用到的登记编排那两步。真实装配交 RegisterExternalCarrierCredentialHandler。
type IssuedCredentialRegistrar interface {
	Register(ctx context.Context, command RegisterExternalCarrierCredentialCommand) (RegisterExternalCarrierCredentialResult, error)
	ChangeApplicability(ctx context.Context, command ChangeCredentialApplicabilityCommand) (RegisterExternalCarrierCredentialResult, error)
}

// AdoptIssuedCarrierCredentialsCommand 指名一件载运对象。
type AdoptIssuedCarrierCredentialsCommand struct {
	TenantID domain.TenantID
	Object   string
}

// AdoptIssuedCarrierCredentialsResult 是这一次做了什么：新登了几份、落了几份终态、几份早已是该有的样子、几份登不进
// （号或落定时刻过不了凭证的领域门，重来不会变，不算错）。
type AdoptIssuedCarrierCredentialsResult struct {
	Registered int
	Ended      int
	Unchanged  int
	Skipped    int
}

type AdoptIssuedCarrierCredentialsDeps struct {
	Issued    ports.IssuedCarrierCredentialSource
	Registrar IssuedCredentialRegistrar
}

type AdoptIssuedCarrierCredentialsHandler struct {
	deps AdoptIssuedCarrierCredentialsDeps
}

func NewAdoptIssuedCarrierCredentialsHandler(deps AdoptIssuedCarrierCredentialsDeps) (*AdoptIssuedCarrierCredentialsHandler, error) {
	if deps.Issued == nil || deps.Registrar == nil {
		return nil, errors.New("transport fulfillment: issued credential adoption needs a source and a registrar")
	}
	return &AdoptIssuedCarrierCredentialsHandler{deps: deps}, nil
}

// Adopt 对一件对象把凭证与来源对齐。一个号一份凭证：同一个号在来源那一侧可以先后有几条（沿用原号重签），只要其中
// 一条还适用，凭证就该在册；全都不适用了，凭证按最后落定的那一条落终态。
func (handler *AdoptIssuedCarrierCredentialsHandler) Adopt(
	ctx context.Context,
	command AdoptIssuedCarrierCredentialsCommand,
) (AdoptIssuedCarrierCredentialsResult, error) {
	var result AdoptIssuedCarrierCredentialsResult
	object, err := domain.NewCarriedObjectReference(command.Object)
	if err != nil {
		return result, fmt.Errorf("adopt issued carrier credentials: %w", err)
	}
	issued, err := handler.deps.Issued.ListIssuedCredentials(ctx, command.TenantID, object)
	if err != nil {
		return result, fmt.Errorf("%w: %v", ErrIssuedCredentialAdoptionUndecided, err)
	}
	var order []string
	groups := map[string][]ports.IssuedCarrierCredential{}
	for _, entry := range issued {
		if _, seen := groups[entry.Credential]; !seen {
			order = append(order, entry.Credential)
		}
		groups[entry.Credential] = append(groups[entry.Credential], entry)
	}
	for _, credential := range order {
		if err := handler.align(ctx, command.TenantID, object, groups[credential], &result); err != nil {
			return result, err
		}
	}
	return result, nil
}

// align 对齐一个号。entries 是来源那一侧同一个号的各条，按签发先后。
func (handler *AdoptIssuedCarrierCredentialsHandler) align(
	ctx context.Context,
	tenant domain.TenantID,
	object domain.CarriedObjectReference,
	entries []ports.IssuedCarrierCredential,
	result *AdoptIssuedCarrierCredentialsResult,
) error {
	// 首版照还适用的那一条登；都不适用了，照最早的那一条登——先让登记册上有它，终态才有版本可回指。
	base, applicable := entries[0], false
	for _, entry := range entries {
		if entry.Standing == domain.CredentialApplicable {
			base, applicable = entry, true
			break
		}
	}
	registered, err := handler.deps.Registrar.Register(ctx, RegisterExternalCarrierCredentialCommand{
		TenantID:       tenant,
		Credential:     base.Credential,
		Version:        issuedCredentialVersionPrefix + base.IssuedBy,
		Assigner:       base.Assigner,
		IdentifiedKind: domain.IdentifiesCarriedObject.String(),
		IdentifiedRef:  object.String(),
		EffectiveFrom:  base.IssuedAt,
	})
	if err != nil {
		return err
	}
	// 这几格都带着登记册上那一版：新登的、重放的、或撞上的当前版。终态的落定时刻要对着它的适用起点收。
	onRegister, _ := registered.Record()
	fresh := false
	switch registered.Outcome() {
	case CredentialRegistered:
		fresh = true
	case CredentialExistingVersion, CredentialAlreadyChained, CredentialContentConflict:
		// 登记册上已经有这个号：本编排登过，或人先登了。指着同一个对象就是该有的样子，分配方与起点以先登的为准。
		if identified, carried := onRegister.Credential.Identifies().CarriedObject(); !carried || identified != object {
			return fmt.Errorf("%w: credential %s", ErrIssuedCredentialIdentifiesAnotherObject, base.Credential)
		}
	case CredentialRegistrationNotAccepted:
		result.Skipped++
		return nil
	case CredentialRegistrationUndecided:
		return fmt.Errorf("%w: %s", ErrIssuedCredentialAdoptionUndecided, registered.UndecidedReason())
	default:
		return fmt.Errorf("adopt issued carrier credentials: unexpected registration outcome %q", registered.Outcome())
	}
	if applicable {
		countAligned(result, fresh, false)
		return nil
	}

	ending, ends := lastEnding(entries)
	if !ends {
		countAligned(result, fresh, false)
		return nil
	}
	changed, err := handler.deps.Registrar.ChangeApplicability(ctx, ChangeCredentialApplicabilityCommand{
		TenantID:    tenant,
		Credential:  ending.Credential,
		Change:      ending.Standing,
		At:          endingInstant(ending.ChangedAt, onRegister.Credential.Applicability().From()),
		NewVersion:  issuedCredentialVersionPrefix + ending.IssuedBy + "/" + ending.Standing.String(),
		Replacement: replacementOf(ending),
	})
	if err != nil {
		return err
	}
	switch changed.Outcome() {
	case CredentialApplicabilityChanged:
		countAligned(result, fresh, true)
	case CredentialExistingVersion, CredentialNoLongerApplicable, CredentialContentConflict:
		// 已经落过终态：本编排上一次落的，或人先落了。终态一次，不再改。
		countAligned(result, fresh, false)
	case CredentialRegistrationNotAccepted, CredentialNotRegistered:
		result.Skipped++
	case CredentialRegistrationUndecided:
		return fmt.Errorf("%w: %s", ErrIssuedCredentialAdoptionUndecided, changed.UndecidedReason())
	default:
		return fmt.Errorf("adopt issued carrier credentials: unexpected applicability outcome %q", changed.Outcome())
	}
	return nil
}

// lastEnding 在都已不适用的各条里挑凭证该落的那一格：落定最晚的一条。被同字面的号接替的那一条不算——号没有换，
// 那一条的结局由接替它的那一条说。
func lastEnding(entries []ports.IssuedCarrierCredential) (ports.IssuedCarrierCredential, bool) {
	var ending ports.IssuedCarrierCredential
	found := false
	for _, entry := range entries {
		switch entry.Standing {
		case domain.CredentialRevoked:
		case domain.CredentialSuperseded:
			if entry.ReplacedBy == entry.Credential {
				continue
			}
		default:
			continue
		}
		if !found || entry.ChangedAt.After(ending.ChangedAt) {
			ending, found = entry, true
		}
	}
	return ending, found
}

// endingInstant 是终态落在登记册上的时刻。凭证的适用区间不收空的：终点须严格晚于起点。来源那一侧却放行「号在签发的
// 同一刻被作废」（两格时刻都是人填的），人先登的凭证起点也可能晚于来源的落定时刻。这时终点取起点之后登记册分得清的
// 最近一刻——不这样，终态落不下去，一个已经作废的号在登记册上一直是适用的，轨迹照样认到那件包裹上。同样的输入算出
// 同一个时刻，重放仍落在`已有版本`上。
func endingInstant(changedAt, from time.Time) time.Time {
	if domain.AtRegistryPrecision(changedAt).After(domain.AtRegistryPrecision(from)) {
		return changedAt
	}
	return domain.AtRegistryPrecision(from).Add(time.Microsecond)
}

func replacementOf(ending ports.IssuedCarrierCredential) string {
	if ending.Standing == domain.CredentialSuperseded {
		return ending.ReplacedBy
	}
	return ""
}

func countAligned(result *AdoptIssuedCarrierCredentialsResult, registered, ended bool) {
	if registered {
		result.Registered++
	}
	if ended {
		result.Ended++
	}
	if !registered && !ended {
		result.Unchanged++
	}
}
