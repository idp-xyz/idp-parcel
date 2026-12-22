package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// RecoveryOutcome 是办一步追偿的业务答案。
type RecoveryOutcome uint8

const (
	RecoveryOutcomeInvalid RecoveryOutcome = iota
	RecoveryRecorded
	// RecoveryExists：这件包裹对这个相对方、这种损失已经有一项没结束的，交回那一项，不另立。
	RecoveryExists
	RecoveryUnknown
	// RecoveryChanged：页面打开之后已有人办过别的步，要重看再办。
	RecoveryChanged
	RecoveryNotAccepted
)

func (outcome RecoveryOutcome) String() string {
	switch outcome {
	case RecoveryRecorded:
		return "RECOVERY_RECORDED"
	case RecoveryExists:
		return "RECOVERY_ALREADY_OPEN"
	case RecoveryUnknown:
		return "RECOVERY_NOT_FOUND"
	case RecoveryChanged:
		return "RECOVERY_CHANGED"
	case RecoveryNotAccepted:
		return "NOT_ACCEPTED"
	default:
		return ""
	}
}

// RecoveryRefusal 指名没受理是因为哪一件。
type RecoveryRefusal string

const (
	RecoveryRefusedParcelUnknown    RecoveryRefusal = "PARCEL_NOT_FOUND"
	RecoveryRefusedClaimUnknown     RecoveryRefusal = "CLAIM_NOT_OF_PARCEL"
	RecoveryRefusedSupplierUnknown  RecoveryRefusal = "SUPPLIER_DID_NOT_SERVE"
	RecoveryRefusedIncomplete       RecoveryRefusal = "INCOMPLETE"
	RecoveryRefusedClosed           RecoveryRefusal = "ALREADY_CLOSED"
	RecoveryRefusedNotStated        RecoveryRefusal = "AGREEMENT_STATES_NO_LIMIT"
	RecoveryRefusedAwaitingDelivery RecoveryRefusal = "AWAITING_DELIVERY"
	RecoveryRefusedDeadlineNotLater RecoveryRefusal = "DEADLINE_NOT_LATER"
	RecoveryRefusedNoDeadline       RecoveryRefusal = "NO_DEADLINE_TO_EXTEND"
	RecoveryRefusedAttempt          RecoveryRefusal = "ATTEMPT_STEP_NOT_OPEN"
	RecoveryRefusedNotSubmitted     RecoveryRefusal = "NOT_SUBMITTED_YET"
	RecoveryRefusedAmountMissing    RecoveryRefusal = "AMOUNT_NOT_DECIDED"
	RecoveryRefusedPartialAmount    RecoveryRefusal = "PARTIAL_AMOUNT_OUT_OF_RANGE"
	RecoveryRefusedBelowCollected   RecoveryRefusal = "BELOW_COLLECTED"
	RecoveryRefusedStillOwed        RecoveryRefusal = "ACCEPTED_AMOUNT_OUTSTANDING"
)

// refusalOfRecovery 把领域拒绝译成答复；不在表上的是缺陷，原样上抛。
func refusalOfRecovery(err error) (RecoveryRefusal, bool) {
	for _, known := range []struct {
		err     error
		refusal RecoveryRefusal
	}{
		{domain.ErrRecoveryClosed, RecoveryRefusedClosed},
		{domain.ErrRecoveryDeadlineNotLater, RecoveryRefusedDeadlineNotLater},
		{domain.ErrRecoveryDeadlineAbsent, RecoveryRefusedNoDeadline},
		{domain.ErrRecoveryAttemptUnknown, RecoveryRefusedAttempt},
		{domain.ErrRecoveryNotSubmitted, RecoveryRefusedNotSubmitted},
		{domain.ErrRecoveryAmountMissing, RecoveryRefusedAmountMissing},
		{domain.ErrRecoveryPartOfNothing, RecoveryRefusedPartialAmount},
		{domain.ErrRecoveryBelowCollected, RecoveryRefusedBelowCollected},
		{domain.ErrRecoveryStillOwed, RecoveryRefusedStillOwed},
		{errAgreementSilent, RecoveryRefusedNotStated},
		{errAgreementAwaitingDelivery, RecoveryRefusedAwaitingDelivery},
		{domain.ErrInvalidRecovery, RecoveryRefusedIncomplete},
		{domain.ErrInvalidRecoveryDeadline, RecoveryRefusedIncomplete},
		{domain.ErrInvalidRecoveryAction, RecoveryRefusedIncomplete},
		{domain.ErrInvalidRecoveryResponse, RecoveryRefusedIncomplete},
	} {
		if errors.Is(err, known.err) {
			return known.refusal, true
		}
	}
	return "", false
}

// RecoveryResult 是办一步的答案。Matter 在这一项存在时都在：办成了是办完的样子，没办成是它此刻的样子。
type RecoveryResult struct {
	Outcome RecoveryOutcome
	Refusal RecoveryRefusal
	Matter  *domain.RecoveryMatter
}

// EnteredDeadline 是立项时由人填的一个期限，协议写了的那一步不收它。
type EnteredDeadline struct {
	Kind  domain.RecoveryStepKind
	At    time.Time
	MetBy domain.RecoveryReceipt
	Basis string
}

// OpenRecoveryCommand 立一项追偿。Agreement 在场即凭供应商协议追：它得是这一家为这件包裹用过的那一版，责任法人与期限都从那里来。
// 不在场即凭别的依据追（保单、事故认定），法人、依据与期限由人填。
type OpenRecoveryCommand struct {
	TenantID     domain.TenantID
	Parcel       domain.TrackedParcelReference
	Kind         domain.ClaimKindReference
	Counterparty domain.CounterpartyReference
	Agreement    domain.LiabilityBasisReference
	LegalEntity  domain.LegalEntityReference
	Grounds      string
	Deadlines    []EnteredDeadline
	Claim        domain.ClaimReference
	Case         domain.CaseID
	Operator     string
}

// RecoveryStep 是往下办一步共有的几格：哪一项，办的人看到的是它的第几笔。
type RecoveryStep struct {
	TenantID domain.TenantID
	Matter   domain.RecoveryMatterID
	Revision int
	Operator string
}

// SetRecoveryDeadlineCommand 加一个期限版本。Source 为照协议算的，只看 Kind，日期与依据由系统重算：立项时包裹还没签收、算不出来的那一种
// 期限，签收之后就从这里补上。
type SetRecoveryDeadlineCommand struct {
	RecoveryStep
	Kind   domain.RecoveryStepKind
	Source domain.RecoveryDeadlineSource
	At     time.Time
	MetBy  domain.RecoveryReceipt
	Basis  string
}

type RecordRecoveryActionCommand struct {
	RecoveryStep
	Kind       domain.RecoveryStepKind
	Milestone  domain.RecoveryMilestone
	Attempt    int
	Channel    string
	Reference  string
	Content    string
	OccurredAt time.Time
}

type RecordRecoveryResponseCommand struct {
	RecoveryStep
	Answer        domain.RecoveryAnswer
	Reference     string
	Note          string
	AcceptedMinor int64
	ReplyBy       time.Time
	RespondedAt   time.Time
}

type CloseRecoveryCommand struct {
	RecoveryStep
	Reason string
}

// RecoveryDeps 收拢协作方，一个都不许缺。
type RecoveryDeps struct {
	Matters    ports.RecoveryStore
	Identities ports.RecoveryIdentityFactory
	Accounts   ports.ParcelCustomerAccountView
	Claims     ports.ClaimStore
	Suppliers  ports.RecoverySupplierView
	Limits     ports.SupplierClaimLimitView
	StartFacts ports.ClaimStartFactView
	Settlement ports.RecoveryResponseHandoff
	Clock      ports.Clock
}

// RecoveryHandler 办向供应商（或别的责任方）的追偿：立项、期限、提出、答复、结束。追偿与客户索赔是两件事，不等索赔、不等给客户的结论，
// 客户撤回索赔也不动它；它认得出从哪一项索赔来，只为看的人对得上。
type RecoveryHandler struct {
	deps RecoveryDeps
}

func NewRecoveryHandler(deps RecoveryDeps) (*RecoveryHandler, error) {
	if deps.Matters == nil || deps.Identities == nil || deps.Accounts == nil || deps.Claims == nil || deps.Suppliers == nil ||
		deps.Limits == nil || deps.StartFacts == nil || deps.Settlement == nil || deps.Clock == nil {
		return nil, errors.New("visibility exception application: recovery handler dependency is nil")
	}
	return &RecoveryHandler{deps: deps}, nil
}

// AgreementLimitState 说照协议能不能算出期限。
type AgreementLimitState string

const (
	// AgreementLimitNotStated：协议没约定这种损失最晚哪天提，或这一项不凭协议。
	AgreementLimitNotStated AgreementLimitState = "NOT_STATED"
	AgreementLimitComputed  AgreementLimitState = "COMPUTED"
	// AgreementLimitAwaitingDelivery：协议从签收那天数起，还没签收。
	AgreementLimitAwaitingDelivery AgreementLimitState = "AWAITING_DELIVERY"
)

// AgreementDeadlines 是照协议算出来的期限。NoticeDays 与 ClaimDays 在协议写了时都在，还没签收时也要说得出约定了几天。
type AgreementDeadlines struct {
	State     AgreementLimitState
	Limit     ports.SupplierClaimLimit
	Deadlines []domain.RecoveryDeadline
}

// RecoveryCandidate 是可以追的一家：它为这件包裹做过什么，照协议最晚哪天要提，以及同一种损失是不是已经在追。
type RecoveryCandidate struct {
	ports.RecoverySupplier
	Agreed AgreementDeadlines
}

// RecoveryOptions 是为一件包裹立项之前能选的。Matters 是这件包裹名下已有的追偿，结束了的也在。
type RecoveryOptions struct {
	Candidates []RecoveryCandidate
	Matters    []*domain.RecoveryMatter
}

// Options 的第二个返回值为假即没有这件包裹，或它是看不见的客户的。kind 没选时不算期限。
func (handler *RecoveryHandler) Options(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	parcel domain.TrackedParcelReference,
	kind domain.ClaimKindReference,
) (RecoveryOptions, bool, error) {
	if visible, err := handler.parcelVisible(ctx, tenant, customers, parcel); err != nil || !visible {
		return RecoveryOptions{}, false, err
	}
	suppliers, err := handler.deps.Suppliers.SuppliersOfParcel(ctx, tenant, parcel)
	if err != nil {
		return RecoveryOptions{}, false, fmt.Errorf("recovery options: suppliers: %w", err)
	}
	options := RecoveryOptions{}
	for _, supplier := range suppliers {
		candidate := RecoveryCandidate{RecoverySupplier: supplier, Agreed: AgreementDeadlines{State: AgreementLimitNotStated}}
		if kind.String() != "" {
			if candidate.Agreed, err = handler.agreedWith(ctx, tenant, parcel, kind, supplier); err != nil {
				return RecoveryOptions{}, false, err
			}
		}
		options.Candidates = append(options.Candidates, candidate)
	}
	if options.Matters, err = handler.deps.Matters.ListOfParcel(ctx, tenant, parcel); err != nil {
		return RecoveryOptions{}, false, fmt.Errorf("recovery options: matters: %w", err)
	}
	return options, true, nil
}

// parcelKnown 答这件包裹是不是本租户的。认得出它属于哪个客户就是；属于不止一份委托的也是，只是分不清哪一份，追供应商用不着分清。
func (handler *RecoveryHandler) parcelKnown(ctx context.Context, tenant domain.TenantID, parcel domain.TrackedParcelReference) (bool, error) {
	_, attributed, err := handler.deps.Accounts.FindCustomerAccount(ctx, tenant, parcel)
	if errors.Is(err, ports.ErrAmbiguousCustomerAccount) {
		return true, nil
	}
	if err != nil {
		return false, fmt.Errorf("recovery: parcel: %w", err)
	}
	return attributed, nil
}

// parcelVisible 答查阅的人看不看得见这件包裹：看得见全部客户的只要它是本租户的，其余的要认得出它属于哪个客户、且看得见那个客户。
func (handler *RecoveryHandler) parcelVisible(
	ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility, parcel domain.TrackedParcelReference,
) (bool, error) {
	if customers.All() {
		return handler.parcelKnown(ctx, tenant, parcel)
	}
	account, attributed, err := handler.deps.Accounts.FindCustomerAccount(ctx, tenant, parcel)
	if errors.Is(err, ports.ErrAmbiguousCustomerAccount) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("recovery: parcel: %w", err)
	}
	return attributed && customers.Sees(account.String()), nil
}

// agreedWith 照一家供应商用的那一版协议算期限。从它承运那天数起的，同一版协议下做过几次服务就取最早那一次：算早了只是提醒得早，
// 算晚了会错过。
func (handler *RecoveryHandler) agreedWith(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.TrackedParcelReference,
	kind domain.ClaimKindReference,
	supplier ports.RecoverySupplier,
) (AgreementDeadlines, error) {
	none := AgreementDeadlines{State: AgreementLimitNotStated}
	agreement, err := domain.NewLiabilityBasisReference(supplier.Agreement)
	if err != nil {
		return none, nil
	}
	limit, stated, err := handler.deps.Limits.ClaimLimitFor(ctx, tenant, agreement, kind)
	if err != nil {
		return none, fmt.Errorf("recovery: agreement limit: %w", err)
	}
	if !stated {
		return none, nil
	}
	agreed := AgreementDeadlines{State: AgreementLimitComputed, Limit: limit}
	var startedAt time.Time
	switch limit.Start {
	case domain.RecoveryStartsFromService:
		for _, service := range supplier.Services {
			if startedAt.IsZero() || service.At.Before(startedAt) {
				startedAt = service.At
			}
		}
		if startedAt.IsZero() {
			return none, nil
		}
	case domain.RecoveryStartsFromDelivery:
		target, err := domain.NewRequestScopeReference(parcel.String())
		if err != nil {
			return none, err
		}
		delivered, known, err := handler.deps.StartFacts.ClaimStartedAt(ctx, tenant, target, domain.ClaimStartsWhenDelivered)
		if err != nil {
			return none, fmt.Errorf("recovery: delivery: %w", err)
		}
		if !known {
			agreed.State = AgreementLimitAwaitingDelivery
			return agreed, nil
		}
		startedAt = delivered
	default:
		return none, fmt.Errorf("recovery: unexpected claim limit start %d", limit.Start)
	}
	for _, step := range []struct {
		kind domain.RecoveryStepKind
		days int
	}{{domain.PreliminaryNotice, limit.NoticeDays}, {domain.FormalAssertion, limit.ClaimDays}} {
		at, computable := domain.NaturalDaysDeadline(startedAt, step.days, limit.Zone)
		if !computable {
			continue
		}
		agreed.Deadlines = append(agreed.Deadlines, domain.RecoveryDeadline{
			Kind: step.kind, At: at, MetBy: limit.CountsWhen, Source: domain.RecoveryDeadlineFromAgreement,
			Basis: agreement.String(), Start: limit.Start, StartedAt: startedAt, Days: step.days,
		})
	}
	return agreed, nil
}

// servedUnder 在这件包裹经手的各家里找这个相对方用这一版协议的那一行。
func (handler *RecoveryHandler) servedUnder(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.TrackedParcelReference,
	counterparty domain.CounterpartyReference,
	agreement domain.LiabilityBasisReference,
) (ports.RecoverySupplier, bool, error) {
	suppliers, err := handler.deps.Suppliers.SuppliersOfParcel(ctx, tenant, parcel)
	if err != nil {
		return ports.RecoverySupplier{}, false, fmt.Errorf("recovery: suppliers: %w", err)
	}
	for _, supplier := range suppliers {
		if supplier.Supplier == counterparty.String() && supplier.Agreement == agreement.String() {
			return supplier, true, nil
		}
	}
	return ports.RecoverySupplier{}, false, nil
}

// Open 立一项，须在事务里。
func (handler *RecoveryHandler) Open(ctx context.Context, command OpenRecoveryCommand) (RecoveryResult, error) {
	refused := func(refusal RecoveryRefusal) (RecoveryResult, error) {
		return RecoveryResult{Outcome: RecoveryNotAccepted, Refusal: refusal}, nil
	}
	known, err := handler.parcelKnown(ctx, command.TenantID, command.Parcel)
	if err != nil {
		return RecoveryResult{}, err
	}
	if !known {
		return refused(RecoveryRefusedParcelUnknown)
	}
	if command.Claim.Batch.String() != "" {
		claim, found, err := handler.deps.Claims.FindByBatchItem(ctx, command.TenantID, command.Claim.Batch, command.Claim.Item)
		if err != nil {
			return RecoveryResult{}, fmt.Errorf("open recovery: claim: %w", err)
		}
		if !found || claim.Target().String() != command.Parcel.String() {
			return refused(RecoveryRefusedClaimUnknown)
		}
	}

	// 截到微秒：库里的时刻只到微秒，同一步立下去的与读回来的要是同一个时刻。
	now := handler.deps.Clock.Now().UTC().Truncate(time.Microsecond)
	legalEntity, agreed := command.LegalEntity, AgreementDeadlines{State: AgreementLimitNotStated}
	if command.Agreement.String() != "" {
		supplier, served, err := handler.servedUnder(ctx, command.TenantID, command.Parcel, command.Counterparty, command.Agreement)
		if err != nil {
			return RecoveryResult{}, err
		}
		if !served {
			return refused(RecoveryRefusedSupplierUnknown)
		}
		if legalEntity, err = domain.NewLegalEntityReference(supplier.LegalEntity); err != nil {
			return RecoveryResult{}, fmt.Errorf("open recovery: legal entity: %w", err)
		}
		if agreed, err = handler.agreedWith(ctx, command.TenantID, command.Parcel, command.Kind, supplier); err != nil {
			return RecoveryResult{}, err
		}
	}
	id, err := handler.deps.Identities.NextRecoveryMatterID(ctx)
	if err != nil {
		return RecoveryResult{}, fmt.Errorf("open recovery: identity: %w", err)
	}
	matter, err := domain.OpenRecoveryMatter(domain.RecoveryMatterSpec{
		ID: id, Parcel: command.Parcel, Kind: command.Kind, Counterparty: command.Counterparty, Agreement: command.Agreement,
		Grounds: command.Grounds, LegalEntity: legalEntity, Case: command.Case, Claim: command.Claim,
		OpenedBy: command.Operator, OpenedAt: now,
	})
	if err != nil {
		return handler.refusedStep(nil, err)
	}
	deadlines := agreed.Deadlines
	for _, entered := range command.Deadlines {
		stated := false
		for _, deadline := range agreed.Deadlines {
			stated = stated || deadline.Kind == entered.Kind
		}
		if !stated {
			deadlines = append(deadlines, domain.RecoveryDeadline{
				Kind: entered.Kind, At: entered.At, MetBy: entered.MetBy, Source: domain.RecoveryDeadlineEntered, Basis: entered.Basis,
			})
		}
	}
	for _, deadline := range deadlines {
		deadline.RecordedBy, deadline.RecordedAt = command.Operator, now
		if err := matter.SetDeadline(deadline); err != nil {
			return handler.refusedStep(nil, err)
		}
	}
	saved, err := handler.deps.Matters.Open(ctx, command.TenantID, matter)
	if err != nil {
		return RecoveryResult{}, fmt.Errorf("open recovery: save: %w", err)
	}
	if saved == ports.RecoveryAlreadyOpen {
		standing, err := handler.deps.Matters.ListOfParcel(ctx, command.TenantID, command.Parcel)
		if err != nil {
			return RecoveryResult{}, fmt.Errorf("open recovery: read back: %w", err)
		}
		for _, other := range standing {
			if _, closed := other.Closure(); !closed && other.Counterparty() == command.Counterparty && other.Kind() == command.Kind {
				return RecoveryResult{Outcome: RecoveryExists, Matter: other}, nil
			}
		}
		return RecoveryResult{}, errors.New("open recovery: the standing matter cannot be read back")
	}
	return RecoveryResult{Outcome: RecoveryRecorded, Matter: matter}, nil
}

// refusedStep 把领域的拒绝折成答复；它认不出的错是缺陷，上抛。
func (handler *RecoveryHandler) refusedStep(matter *domain.RecoveryMatter, err error) (RecoveryResult, error) {
	refusal, known := refusalOfRecovery(err)
	if !known {
		return RecoveryResult{}, err
	}
	return RecoveryResult{Outcome: RecoveryNotAccepted, Refusal: refusal, Matter: matter}, nil
}

// advance 是往下办一步共用的外框：锁住这一项，核对页面看到的是不是最新的，办，落库。
func (handler *RecoveryHandler) advance(
	ctx context.Context,
	step RecoveryStep,
	take func(matter *domain.RecoveryMatter, now time.Time) error,
) (RecoveryResult, error) {
	matter, found, err := handler.deps.Matters.Lock(ctx, step.TenantID, step.Matter)
	if err != nil {
		return RecoveryResult{}, fmt.Errorf("recovery: lock: %w", err)
	}
	if !found {
		return RecoveryResult{Outcome: RecoveryUnknown}, nil
	}
	if matter.Revision() != step.Revision {
		return RecoveryResult{Outcome: RecoveryChanged, Matter: matter}, nil
	}
	now := handler.deps.Clock.Now().UTC().Truncate(time.Microsecond)
	if err := take(matter, now); err != nil {
		return handler.refusedStep(matter, err)
	}
	if err := handler.deps.Matters.Save(ctx, step.TenantID, matter); err != nil {
		return RecoveryResult{}, fmt.Errorf("recovery: save: %w", err)
	}
	return RecoveryResult{Outcome: RecoveryRecorded, Matter: matter}, nil
}

// errAgreementSilent 与 errAgreementAwaitingDelivery 只在 SetDeadline 里流转：照协议补期限时协议算不出来。
var (
	errAgreementSilent           = errors.New("recovery: the agreement states no limit")
	errAgreementAwaitingDelivery = errors.New("recovery: the agreed limit starts from a delivery that is not recorded")
)

// SetDeadline 加一个期限版本，须在事务里。
func (handler *RecoveryHandler) SetDeadline(ctx context.Context, command SetRecoveryDeadlineCommand) (RecoveryResult, error) {
	return handler.advance(ctx, command.RecoveryStep, func(matter *domain.RecoveryMatter, now time.Time) error {
		deadline := domain.RecoveryDeadline{
			Kind: command.Kind, At: command.At, MetBy: command.MetBy, Source: command.Source, Basis: command.Basis,
		}
		if command.Source == domain.RecoveryDeadlineFromAgreement {
			agreed, err := handler.AgreedDeadlines(ctx, command.TenantID, matter)
			if err != nil {
				return err
			}
			if agreed.State == AgreementLimitAwaitingDelivery {
				return errAgreementAwaitingDelivery
			}
			found := false
			for _, computed := range agreed.Deadlines {
				if computed.Kind == command.Kind {
					deadline, found = computed, true
				}
			}
			if !found {
				return errAgreementSilent
			}
		}
		deadline.RecordedBy, deadline.RecordedAt = command.Operator, now
		return matter.SetDeadline(deadline)
	})
}

// AgreedDeadlines 照这一项凭的协议现算一遍期限，给看的人与补期限的那一步用。
func (handler *RecoveryHandler) AgreedDeadlines(ctx context.Context, tenant domain.TenantID, matter *domain.RecoveryMatter) (AgreementDeadlines, error) {
	none := AgreementDeadlines{State: AgreementLimitNotStated}
	agreement, backed := matter.Agreement()
	if !backed {
		return none, nil
	}
	supplier, served, err := handler.servedUnder(ctx, tenant, matter.Parcel(), matter.Counterparty(), agreement)
	if err != nil || !served {
		return none, err
	}
	return handler.agreedWith(ctx, tenant, matter.Parcel(), matter.Kind(), supplier)
}

// RecordAction 记一次通知或索赔的一步，须在事务里。
func (handler *RecoveryHandler) RecordAction(ctx context.Context, command RecordRecoveryActionCommand) (RecoveryResult, error) {
	return handler.advance(ctx, command.RecoveryStep, func(matter *domain.RecoveryMatter, now time.Time) error {
		return matter.RecordAction(domain.RecoveryAction{
			Kind: command.Kind, Attempt: command.Attempt, Milestone: command.Milestone, Channel: command.Channel,
			Reference: command.Reference, Content: command.Content, OccurredAt: command.OccurredAt,
			RecordedBy: command.Operator, RecordedAt: now,
		})
	})
}

// RecordResponse 记对方一次答复，须在事务里；定论同一笔事务交给结算。
func (handler *RecoveryHandler) RecordResponse(ctx context.Context, command RecordRecoveryResponseCommand) (RecoveryResult, error) {
	result, err := handler.advance(ctx, command.RecoveryStep, func(matter *domain.RecoveryMatter, now time.Time) error {
		return matter.RecordResponse(domain.RecoveryResponse{
			Answer: command.Answer, Reference: command.Reference, Note: command.Note, AcceptedMinor: command.AcceptedMinor,
			ReplyBy: command.ReplyBy, RespondedAt: command.RespondedAt, RecordedBy: command.Operator, RecordedAt: now,
		})
	})
	if err != nil || result.Outcome != RecoveryRecorded {
		return result, err
	}
	if command.Answer.Decides() {
		if err := handler.deps.Settlement.HandOffRecoveryResponse(ctx, command.TenantID, result.Matter); err != nil {
			return RecoveryResult{}, fmt.Errorf("record recovery response: hand off: %w", err)
		}
	}
	return result, nil
}

// Close 结束一项，须在事务里。
func (handler *RecoveryHandler) Close(ctx context.Context, command CloseRecoveryCommand) (RecoveryResult, error) {
	return handler.advance(ctx, command.RecoveryStep, func(matter *domain.RecoveryMatter, now time.Time) error {
		return matter.Close(domain.RecoveryClosure{Reason: command.Reason, ClosedBy: command.Operator, ClosedAt: now})
	})
}

// RecoveryDescription 是一项追偿的全貌。Agreed 是照协议此刻算出来的期限，页面拿它说「签收之后才开始算」，或提醒补上一个算得出来了的。
type RecoveryDescription struct {
	Matter *domain.RecoveryMatter
	Agreed AgreementDeadlines
}

// Describe 的第二个返回值为假即没有这一项，或包裹是看不见的客户的。
func (handler *RecoveryHandler) Describe(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	id domain.RecoveryMatterID,
) (RecoveryDescription, bool, error) {
	matter, found, err := handler.deps.Matters.Find(ctx, tenant, id)
	if err != nil || !found {
		return RecoveryDescription{}, false, err
	}
	if visible, err := handler.parcelVisible(ctx, tenant, customers, matter.Parcel()); err != nil || !visible {
		return RecoveryDescription{}, false, err
	}
	agreed, err := handler.AgreedDeadlines(ctx, tenant, matter)
	if err != nil {
		return RecoveryDescription{}, false, err
	}
	return RecoveryDescription{Matter: matter, Agreed: agreed}, true, nil
}

// RecoveryLedger 把结算告诉的两个数记到追偿事项上：应追偿多少、收到多少。它们都不算办一步，不改 Revision。
type RecoveryLedger struct {
	matters ports.RecoveryStore
}

func NewRecoveryLedger(matters ports.RecoveryStore) (*RecoveryLedger, error) {
	if matters == nil {
		return nil, errors.New("visibility exception application: recovery ledger store is nil")
	}
	return &RecoveryLedger{matters: matters}, nil
}

// ErrRecoveryMatterMissing：结算说的那一项这里没有。结算核定之前先从这里读过它，读得到而此刻找不到就是缺陷。
var ErrRecoveryMatterMissing = errors.New("visibility exception: the recovery matter settlement refers to is missing")

func (ledger *RecoveryLedger) LearnAmount(ctx context.Context, tenant domain.TenantID, id domain.RecoveryMatterID, amount domain.RecoveryAmount) error {
	return ledger.learn(ctx, tenant, id, func(matter *domain.RecoveryMatter) error { return matter.LearnAmount(amount) })
}

func (ledger *RecoveryLedger) LearnCollection(ctx context.Context, tenant domain.TenantID, id domain.RecoveryMatterID, collection domain.RecoveryCollection) error {
	return ledger.learn(ctx, tenant, id, func(matter *domain.RecoveryMatter) error { return matter.LearnCollection(collection) })
}

func (ledger *RecoveryLedger) learn(
	ctx context.Context,
	tenant domain.TenantID,
	id domain.RecoveryMatterID,
	note func(*domain.RecoveryMatter) error,
) error {
	matter, found, err := ledger.matters.Lock(ctx, tenant, id)
	if err != nil {
		return fmt.Errorf("recovery ledger: lock: %w", err)
	}
	if !found {
		return fmt.Errorf("%w: %s", ErrRecoveryMatterMissing, id)
	}
	if err := note(matter); err != nil {
		return err
	}
	return ledger.matters.Save(ctx, tenant, matter)
}
