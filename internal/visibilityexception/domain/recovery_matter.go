package domain

import (
	"errors"
	"math"
	"strings"
	"time"
)

var (
	ErrInvalidRecovery         = errors.New("visibility exception: invalid recovery matter")
	ErrInvalidRecoveryDeadline = errors.New("visibility exception: invalid recovery deadline")
	ErrInvalidRecoveryAction   = errors.New("visibility exception: invalid recovery action")
	ErrInvalidRecoveryResponse = errors.New("visibility exception: invalid recovery response")
	// ErrRecoveryClosed：事项已经结束，不再往里记。要重新追就另立一项。
	ErrRecoveryClosed = errors.New("visibility exception: the recovery matter is closed")
	// ErrRecoveryDeadlineNotLater：延期后的期限不比现在的晚。
	ErrRecoveryDeadlineNotLater = errors.New("visibility exception: an extended recovery deadline must be later")
	// ErrRecoveryDeadlineAbsent：没有期限可延。
	ErrRecoveryDeadlineAbsent = errors.New("visibility exception: there is no recovery deadline to extend")
	// ErrRecoveryAttemptUnknown：指着的那一次没有发出去过，或它的这一步已经记过。
	ErrRecoveryAttemptUnknown = errors.New("visibility exception: the recovery attempt does not take this step")
	// ErrRecoveryNotSubmitted：还没向对方提出过，不会有对方的答复。
	ErrRecoveryNotSubmitted = errors.New("visibility exception: nothing was submitted to the counterparty yet")
	// ErrRecoveryAmountMissing：应追偿金额还没核定，记不了对方认可多少。
	ErrRecoveryAmountMissing = errors.New("visibility exception: the amount to recover is not decided yet")
	// ErrRecoveryPartOfNothing：部分认可的金额要大于零、小于应追偿金额。
	ErrRecoveryPartOfNothing = errors.New("visibility exception: a partial acceptance must be below the amount to recover")
	// ErrRecoveryBelowCollected：改成的认可金额比已经收到的还少。先撤销多收的那笔核销。
	ErrRecoveryBelowCollected = errors.New("visibility exception: the acceptance would fall below what was already collected")
	// ErrRecoveryStillOwed：对方已经认可、还没付清，不能结束。
	ErrRecoveryStillOwed = errors.New("visibility exception: the counterparty still owes an accepted amount")
)

// RecoveryMatterID 是追偿事项的标识。
type RecoveryMatterID struct{ requiredValue }

func NewRecoveryMatterID(value string) (RecoveryMatterID, error) {
	required, err := newRequiredValue("recovery matter ID", value)
	return RecoveryMatterID{required}, err
}

// CounterpartyReference 指名责任相对方：供应商、保险人或别的该负责的一方。
type CounterpartyReference struct{ requiredValue }

func NewCounterpartyReference(value string) (CounterpartyReference, error) {
	required, err := newRequiredValue("counterparty reference", value)
	return CounterpartyReference{required}, err
}

// LiabilityBasisReference 指名责任依据里的那一版供应商协议。它承运（或办理）时用的是哪一版，就按哪一版追；协议此后换版不改已立的事项。
type LiabilityBasisReference struct{ requiredValue }

func NewLiabilityBasisReference(value string) (LiabilityBasisReference, error) {
	required, err := newRequiredValue("liability basis reference", value)
	return LiabilityBasisReference{required}, err
}

// LegalEntityReference 指名运营责任法人：钱追回来归哪个主体。
type LegalEntityReference struct{ requiredValue }

func NewLegalEntityReference(value string) (LegalEntityReference, error) {
	required, err := newRequiredValue("legal entity reference", value)
	return LegalEntityReference{required}, err
}

// RecoveryMatterSpec 是建立一项追偿事项所需的全部输入。Agreement 与 Grounds 至少一样：有协议的按协议追；没有协议、或要说的不止
// 协议上那几句的（保单、事故认定、对方来函），由人写明凭什么追。
//
// Case 与 Claim 只是从哪里来的记号，都可以没有：追偿不等客户提索赔，也不等给客户的结论和赔付（CONTEXT「无需等待客户提出索赔」）。
type RecoveryMatterSpec struct {
	ID           RecoveryMatterID
	Parcel       TrackedParcelReference
	Kind         ClaimKindReference
	Counterparty CounterpartyReference
	Agreement    LiabilityBasisReference
	Grounds      string
	LegalEntity  LegalEntityReference
	Case         CaseID
	Claim        ClaimReference
	OpenedBy     string
	OpenedAt     time.Time
}

// RecoveryMatter 是向一个责任相对方追一件包裹的一种损失：凭什么追、最晚哪天要提、提过几次、对方怎么答。
//
// 应追偿多少由结算核定，收到多少也由结算核销，这里只带着它们最近一次告诉的数：事项走到哪一步要看这两个数，对方认可多少也要拿应
// 追偿的数来比。期限、动作与答复都只往后加，不改写。
type RecoveryMatter struct {
	spec      RecoveryMatterSpec
	deadlines []RecoveryDeadline
	actions   []RecoveryAction
	responses []RecoveryResponse
	amount    RecoveryAmount
	collected RecoveryCollection
	closure   RecoveryClosure
}

func OpenRecoveryMatter(spec RecoveryMatterSpec) (*RecoveryMatter, error) {
	spec.Grounds = strings.TrimSpace(spec.Grounds)
	spec.OpenedBy = strings.TrimSpace(spec.OpenedBy)
	if !spec.ID.valid() || !spec.Parcel.valid() || !spec.Kind.valid() || !spec.Counterparty.valid() ||
		!spec.LegalEntity.valid() || (!spec.Agreement.valid() && spec.Grounds == "") ||
		spec.OpenedBy == "" || spec.OpenedAt.IsZero() ||
		spec.Claim.Batch.valid() != spec.Claim.Item.valid() {
		return nil, ErrInvalidRecovery
	}
	spec.OpenedAt = spec.OpenedAt.UTC()
	return &RecoveryMatter{spec: spec}, nil
}

func (matter *RecoveryMatter) ID() RecoveryMatterID                { return matter.spec.ID }
func (matter *RecoveryMatter) Parcel() TrackedParcelReference      { return matter.spec.Parcel }
func (matter *RecoveryMatter) Kind() ClaimKindReference            { return matter.spec.Kind }
func (matter *RecoveryMatter) Counterparty() CounterpartyReference { return matter.spec.Counterparty }
func (matter *RecoveryMatter) Grounds() string                     { return matter.spec.Grounds }
func (matter *RecoveryMatter) LegalEntity() LegalEntityReference   { return matter.spec.LegalEntity }
func (matter *RecoveryMatter) OpenedBy() string                    { return matter.spec.OpenedBy }
func (matter *RecoveryMatter) OpenedAt() time.Time                 { return matter.spec.OpenedAt }

// Agreement 的第二个返回值为假即这一项不是凭供应商协议追的。
func (matter *RecoveryMatter) Agreement() (LiabilityBasisReference, bool) {
	return matter.spec.Agreement, matter.spec.Agreement.valid()
}

func (matter *RecoveryMatter) Case() (CaseID, bool) {
	return matter.spec.Case, matter.spec.Case.valid()
}

func (matter *RecoveryMatter) Claim() (ClaimReference, bool) {
	return matter.spec.Claim, matter.spec.Claim.Batch.valid()
}

func (matter *RecoveryMatter) Deadlines() []RecoveryDeadline {
	return append([]RecoveryDeadline(nil), matter.deadlines...)
}

func (matter *RecoveryMatter) Actions() []RecoveryAction {
	return append([]RecoveryAction(nil), matter.actions...)
}

func (matter *RecoveryMatter) Responses() []RecoveryResponse {
	return append([]RecoveryResponse(nil), matter.responses...)
}

// Amount 的第二个返回值为假即结算还没核定应追偿多少。
func (matter *RecoveryMatter) Amount() (RecoveryAmount, bool) {
	return matter.amount, matter.amount.Sequence > 0
}

func (matter *RecoveryMatter) Collected() RecoveryCollection { return matter.collected }

// Closure 的第二个返回值为假即还没结束。
func (matter *RecoveryMatter) Closure() (RecoveryClosure, bool) {
	return matter.closure, !matter.closure.ClosedAt.IsZero()
}

// Revision 是这一项被人记过几笔。页面带着它看到的那个数来办下一步，对不上就是有人先动过了：同一笔重发、两个人同时记，都停在这里，
// 不会记成两遍。
func (matter *RecoveryMatter) Revision() int {
	revision := 1 + len(matter.deadlines) + len(matter.actions) + len(matter.responses)
	if _, closed := matter.Closure(); closed {
		revision++
	}
	return revision
}

// RecoveryStepKind 是追偿的两步：先发书面通知，再正式提出索赔（CONTEXT「不能合并为一个模糊的“已追偿”」）。期限与动作都按它分。
type RecoveryStepKind uint8

const (
	RecoveryStepKindInvalid RecoveryStepKind = iota
	PreliminaryNotice
	FormalAssertion
)

func (kind RecoveryStepKind) valid() bool {
	return kind == PreliminaryNotice || kind == FormalAssertion
}

func (kind RecoveryStepKind) String() string {
	switch kind {
	case PreliminaryNotice:
		return "PRELIMINARY_NOTICE"
	case FormalAssertion:
		return "FORMAL_ASSERTION"
	default:
		return ""
	}
}

// ParseRecoveryStepKind 按词取值；认不出的词答假。
func ParseRecoveryStepKind(word string) (RecoveryStepKind, bool) {
	return parseWord(word, PreliminaryNotice, FormalAssertion)
}

// RecoveryReceipt 是做到哪一步才算在期限内提出了，取自供应商协议；协议没说、由人填期限的，也由人说明。
type RecoveryReceipt uint8

const (
	RecoveryReceiptInvalid RecoveryReceipt = iota
	RecoveryCountsWhenSent
	RecoveryCountsWhenDelivered
	RecoveryCountsWhenAcknowledged
)

func (receipt RecoveryReceipt) valid() bool {
	return receipt >= RecoveryCountsWhenSent && receipt <= RecoveryCountsWhenAcknowledged
}

func (receipt RecoveryReceipt) String() string {
	switch receipt {
	case RecoveryCountsWhenSent:
		return "SENT"
	case RecoveryCountsWhenDelivered:
		return "DELIVERED"
	case RecoveryCountsWhenAcknowledged:
		return "ACKNOWLEDGED"
	default:
		return ""
	}
}

// ParseRecoveryReceipt 按词取值；认不出的词答假。
func ParseRecoveryReceipt(word string) (RecoveryReceipt, bool) {
	return parseWord(word, RecoveryCountsWhenSent, RecoveryCountsWhenDelivered, RecoveryCountsWhenAcknowledged)
}

// RecoveryDeadlineSource 说一个期限从哪来。
type RecoveryDeadlineSource uint8

const (
	RecoveryDeadlineSourceInvalid RecoveryDeadlineSource = iota
	// RecoveryDeadlineFromAgreement：立项时照供应商协议算出来的。
	RecoveryDeadlineFromAgreement
	// RecoveryDeadlineEntered：协议没写或系统算不出，由人照合同、保单或往来文件填的。
	RecoveryDeadlineEntered
	// RecoveryDeadlineExtended：对方确认过的延期。
	RecoveryDeadlineExtended
)

func (source RecoveryDeadlineSource) valid() bool {
	return source >= RecoveryDeadlineFromAgreement && source <= RecoveryDeadlineExtended
}

func (source RecoveryDeadlineSource) String() string {
	switch source {
	case RecoveryDeadlineFromAgreement:
		return "AGREEMENT"
	case RecoveryDeadlineEntered:
		return "ENTERED"
	case RecoveryDeadlineExtended:
		return "EXTENDED"
	default:
		return ""
	}
}

// ParseRecoveryDeadlineSource 按词取值；认不出的词答假。
func ParseRecoveryDeadlineSource(word string) (RecoveryDeadlineSource, bool) {
	return parseWord(word, RecoveryDeadlineFromAgreement, RecoveryDeadlineEntered, RecoveryDeadlineExtended)
}

// RecoveryDeadlineStart 是照协议算期限时从哪一天数起。
type RecoveryDeadlineStart uint8

const (
	RecoveryDeadlineStartInvalid RecoveryDeadlineStart = iota
	// RecoveryStartsFromService：它承运（或办理）这件包裹的那天。
	RecoveryStartsFromService
	// RecoveryStartsFromDelivery：包裹签收那天。
	RecoveryStartsFromDelivery
)

func (start RecoveryDeadlineStart) String() string {
	switch start {
	case RecoveryStartsFromService:
		return "SERVICE"
	case RecoveryStartsFromDelivery:
		return "DELIVERY"
	default:
		return ""
	}
}

// ParseRecoveryDeadlineStart 按词取值；认不出的词答假。
func ParseRecoveryDeadlineStart(word string) (RecoveryDeadlineStart, bool) {
	return parseWord(word, RecoveryStartsFromService, RecoveryStartsFromDelivery)
}

// RecoveryDeadline 是一个期限版本。同一步的期限以最后一版为准，先前各版留着。Basis 说它的依据：照协议算的写哪一版协议，连同从哪天
// 数起、数了几天（Start、StartedAt、Days）；人填的写出处；延期的写对方的确认（编号或来函）。只有我们申请、对方没确认的延期不成立，
// 原期限继续有效。
type RecoveryDeadline struct {
	Kind       RecoveryStepKind
	At         time.Time
	MetBy      RecoveryReceipt
	Source     RecoveryDeadlineSource
	Basis      string
	Start      RecoveryDeadlineStart
	StartedAt  time.Time
	Days       int
	RecordedBy string
	RecordedAt time.Time
}

// SetDeadline 加一个期限版本。
func (matter *RecoveryMatter) SetDeadline(deadline RecoveryDeadline) error {
	if err := matter.open(); err != nil {
		return err
	}
	deadline.Basis = strings.TrimSpace(deadline.Basis)
	deadline.RecordedBy = strings.TrimSpace(deadline.RecordedBy)
	current, exists := matter.DeadlineOf(deadline.Kind)
	if deadline.Source == RecoveryDeadlineExtended {
		if !exists {
			return ErrRecoveryDeadlineAbsent
		}
		// 延期改的是哪一天，不改做到哪一步才算数。
		deadline.MetBy = current.MetBy
		if !deadline.At.After(current.At) {
			return ErrRecoveryDeadlineNotLater
		}
	}
	if !deadline.Kind.valid() || deadline.At.IsZero() || !deadline.MetBy.valid() || !deadline.Source.valid() ||
		deadline.Basis == "" || deadline.RecordedBy == "" || deadline.RecordedAt.IsZero() {
		return ErrInvalidRecoveryDeadline
	}
	if computed := deadline.Source == RecoveryDeadlineFromAgreement; computed != (deadline.Start.String() != "") ||
		computed != (deadline.Days > 0) || computed != !deadline.StartedAt.IsZero() {
		return ErrInvalidRecoveryDeadline
	}
	deadline.At, deadline.StartedAt, deadline.RecordedAt = deadline.At.UTC(), deadline.StartedAt.UTC(), deadline.RecordedAt.UTC()
	matter.deadlines = append(matter.deadlines, deadline)
	return nil
}

// DeadlineOf 取这一步当前有效的期限；第二个返回值为假即没有期限。
func (matter *RecoveryMatter) DeadlineOf(kind RecoveryStepKind) (RecoveryDeadline, bool) {
	for index := len(matter.deadlines) - 1; index >= 0; index-- {
		if matter.deadlines[index].Kind == kind {
			return matter.deadlines[index], true
		}
	}
	return RecoveryDeadline{}, false
}

// DeadlineMet 答这一步的期限有没有赶上：有一次动作在期限之前做到了协议要求的那一步。直接正式提出索赔的，通知那一步也算做到了。
// 期限过了而没赶上，只如实说没赶上，不由系统认定追不了：对方可能照样受理，延期也可能补得下来。
func (matter *RecoveryMatter) DeadlineMet(deadline RecoveryDeadline) bool {
	for _, action := range matter.actions {
		if action.Kind != deadline.Kind && !(deadline.Kind == PreliminaryNotice && action.Kind == FormalAssertion) {
			continue
		}
		if action.Milestone.satisfies(deadline.MetBy) && !action.OccurredAt.After(deadline.At) {
			return true
		}
	}
	return false
}

// NextDeadline 是还没赶上的期限里最早的那一个。对方已经有了定论（认可或拒赔），或事项已结束，就没有要赶的期限。
func (matter *RecoveryMatter) NextDeadline() (RecoveryDeadline, bool) {
	switch matter.Stage() {
	case RecoveryAmountPending, RecoveryToClaim, RecoveryAwaitingAnswer, RecoveryMaterialsWanted:
	default:
		return RecoveryDeadline{}, false
	}
	var next RecoveryDeadline
	found := false
	for _, kind := range []RecoveryStepKind{PreliminaryNotice, FormalAssertion} {
		deadline, exists := matter.DeadlineOf(kind)
		if exists && !matter.DeadlineMet(deadline) && (!found || deadline.At.Before(next.At)) {
			next, found = deadline, true
		}
	}
	return next, found
}

// RecoveryMilestone 是一次通知或索赔走到哪一步（CONTEXT「必须分别记录准备完成、对外提交」那一句）。我们自己准备好、内部批完不算动作，
// 不在其中：它们满足不了对外的期限。
type RecoveryMilestone uint8

const (
	RecoveryMilestoneInvalid RecoveryMilestone = iota
	RecoverySubmitted
	RecoveryDelivered
	RecoveryAcknowledged
	RecoverySubmissionFailed
	RecoveryDeliveryFailed
)

func (milestone RecoveryMilestone) valid() bool {
	return milestone >= RecoverySubmitted && milestone <= RecoveryDeliveryFailed
}

func (milestone RecoveryMilestone) String() string {
	switch milestone {
	case RecoverySubmitted:
		return "SUBMITTED"
	case RecoveryDelivered:
		return "DELIVERED"
	case RecoveryAcknowledged:
		return "ACKNOWLEDGED"
	case RecoverySubmissionFailed:
		return "SUBMISSION_FAILED"
	case RecoveryDeliveryFailed:
		return "DELIVERY_FAILED"
	default:
		return ""
	}
}

// ParseRecoveryMilestone 按词取值；认不出的词答假。
func ParseRecoveryMilestone(word string) (RecoveryMilestone, bool) {
	return parseWord(word, RecoverySubmitted, RecoveryDelivered, RecoveryAcknowledged, RecoverySubmissionFailed, RecoveryDeliveryFailed)
}

func (milestone RecoveryMilestone) satisfies(receipt RecoveryReceipt) bool {
	switch milestone {
	case RecoveryAcknowledged:
		return receipt.valid()
	case RecoveryDelivered:
		return receipt == RecoveryCountsWhenSent || receipt == RecoveryCountsWhenDelivered
	case RecoverySubmitted:
		return receipt == RecoveryCountsWhenSent
	default:
		return false
	}
}

// startsAttempt 说这一步是一次新的提出，其余几步都跟在某一次后面。
func (milestone RecoveryMilestone) startsAttempt() bool {
	return milestone == RecoverySubmitted || milestone == RecoverySubmissionFailed
}

// RecoveryAction 是一次通知或索赔的一步。Attempt 是这一种的第几次提出：没发出去、没送到的可以再来，每一次都留着。Channel 是怎么发的，
// Reference 是对方或快递给的编号，Content 是提了什么、附了哪些材料；后两样只有新提出的那一步才必须说清提了什么。
type RecoveryAction struct {
	Kind       RecoveryStepKind
	Attempt    int
	Milestone  RecoveryMilestone
	Channel    string
	Reference  string
	Content    string
	OccurredAt time.Time
	RecordedBy string
	RecordedAt time.Time
}

// RecordAction 记一步。新提出的由系统编第几次；跟在后面的几步（送到、对方确认收到、没送到）要指着发出去过的那一次，同一步不记两遍，
// 没送到之后这一次就到头了，再送是新的一次。
func (matter *RecoveryMatter) RecordAction(action RecoveryAction) error {
	if err := matter.open(); err != nil {
		return err
	}
	action.Channel, action.Reference = strings.TrimSpace(action.Channel), strings.TrimSpace(action.Reference)
	action.Content, action.RecordedBy = strings.TrimSpace(action.Content), strings.TrimSpace(action.RecordedBy)
	if !action.Kind.valid() || !action.Milestone.valid() || action.OccurredAt.IsZero() ||
		action.RecordedBy == "" || action.RecordedAt.IsZero() || action.OccurredAt.After(action.RecordedAt) {
		return ErrInvalidRecoveryAction
	}
	action.OccurredAt, action.RecordedAt = action.OccurredAt.UTC(), action.RecordedAt.UTC()
	if action.Milestone.startsAttempt() {
		if action.Channel == "" || action.Content == "" {
			return ErrInvalidRecoveryAction
		}
		action.Attempt = 1
		for _, earlier := range matter.actions {
			if earlier.Kind == action.Kind && earlier.Attempt >= action.Attempt {
				action.Attempt = earlier.Attempt + 1
			}
		}
		matter.actions = append(matter.actions, action)
		return nil
	}
	submitted := false
	for _, earlier := range matter.actions {
		if earlier.Kind != action.Kind || earlier.Attempt != action.Attempt {
			continue
		}
		if earlier.Milestone == RecoverySubmitted {
			submitted = true
		}
		if earlier.Milestone == action.Milestone || earlier.Milestone == RecoveryDeliveryFailed ||
			earlier.Milestone == RecoveryAcknowledged ||
			(earlier.Milestone == RecoveryDelivered && action.Milestone == RecoveryDeliveryFailed) {
			return ErrRecoveryAttemptUnknown
		}
		if action.OccurredAt.Before(earlier.OccurredAt) {
			return ErrInvalidRecoveryAction
		}
	}
	if !submitted {
		return ErrRecoveryAttemptUnknown
	}
	matter.actions = append(matter.actions, action)
	return nil
}

// standing 答这一种有没有一次提出还立着：发出去了，而且没有记它没送到。after 之后发出去的才算；零值不限。
func (matter *RecoveryMatter) standing(kind RecoveryStepKind, after time.Time) bool {
	return matter.standingSince(kind).After(after)
}

// standingSince 是最近一次还立着的提出记下的时刻；一次都没有时是零值。
func (matter *RecoveryMatter) standingSince(kind RecoveryStepKind) time.Time {
	failed := map[int]bool{}
	for _, action := range matter.actions {
		if action.Kind == kind && action.Milestone == RecoveryDeliveryFailed {
			failed[action.Attempt] = true
		}
	}
	var since time.Time
	for _, action := range matter.actions {
		if action.Kind == kind && action.Milestone == RecoverySubmitted && !failed[action.Attempt] && action.RecordedAt.After(since) {
			since = action.RecordedAt
		}
	}
	return since
}

// RecoveryAnswer 是对方怎么答的。没有「没答复」：那是还没有答复可记。对方确认收到是动作的一步，不是对责任的答复。
type RecoveryAnswer uint8

const (
	RecoveryAnswerInvalid RecoveryAnswer = iota
	RecoveryMoreInformation
	RecoveryUnderReview
	RecoveryAccepted
	RecoveryPartiallyAccepted
	RecoveryRejected
)

func (answer RecoveryAnswer) valid() bool {
	return answer >= RecoveryMoreInformation && answer <= RecoveryRejected
}

func (answer RecoveryAnswer) String() string {
	switch answer {
	case RecoveryMoreInformation:
		return "MORE_INFORMATION"
	case RecoveryUnderReview:
		return "UNDER_REVIEW"
	case RecoveryAccepted:
		return "ACCEPTED"
	case RecoveryPartiallyAccepted:
		return "PARTIALLY_ACCEPTED"
	case RecoveryRejected:
		return "REJECTED"
	default:
		return ""
	}
}

// ParseRecoveryAnswer 按词取值；认不出的词答假。
func ParseRecoveryAnswer(word string) (RecoveryAnswer, bool) {
	return parseWord(word, RecoveryMoreInformation, RecoveryUnderReview, RecoveryAccepted, RecoveryPartiallyAccepted, RecoveryRejected)
}

// Decides 说这一种答复对责任下了定论。要补材料与还在审都没有，不动先前的定论。
func (answer RecoveryAnswer) Decides() bool {
	return answer == RecoveryAccepted || answer == RecoveryPartiallyAccepted || answer == RecoveryRejected
}

// RecoveryResponse 是对方的一次答复。Reference 是来函编号或存档处，必备：答复是对方的话，要找得到原件。AcceptedMinor 只有认可时
// 才有：全部认可由系统取应追偿金额，部分认可由人照来函填。AmountSequence 记下拿哪一次核定的应追偿金额来比的。
type RecoveryResponse struct {
	Answer         RecoveryAnswer
	Reference      string
	Note           string
	Currency       string
	AcceptedMinor  int64
	AmountSequence int
	ReplyBy        time.Time
	RespondedAt    time.Time
	RecordedBy     string
	RecordedAt     time.Time
}

// RecordResponse 记一次答复。后一次定论盖过前一次：对方先拒后认、认了又改数，都照最近那一次算，先前的留着。
func (matter *RecoveryMatter) RecordResponse(response RecoveryResponse) error {
	if err := matter.open(); err != nil {
		return err
	}
	response.Reference, response.Note = strings.TrimSpace(response.Reference), strings.TrimSpace(response.Note)
	response.RecordedBy = strings.TrimSpace(response.RecordedBy)
	if !response.Answer.valid() || response.Reference == "" || response.RecordedBy == "" ||
		response.RespondedAt.IsZero() || response.RecordedAt.IsZero() || response.RespondedAt.After(response.RecordedAt) {
		return ErrInvalidRecoveryResponse
	}
	first := time.Time{}
	for _, action := range matter.actions {
		if action.Milestone == RecoverySubmitted && (first.IsZero() || action.OccurredAt.Before(first)) {
			first = action.OccurredAt
		}
	}
	if first.IsZero() {
		return ErrRecoveryNotSubmitted
	}
	if response.RespondedAt.Before(first) {
		return ErrInvalidRecoveryResponse
	}
	amount, decided := matter.Amount()
	entered := response.AcceptedMinor
	response.Currency, response.AcceptedMinor, response.AmountSequence = "", 0, 0
	if response.Answer == RecoveryAccepted || response.Answer == RecoveryPartiallyAccepted {
		if !decided {
			return ErrRecoveryAmountMissing
		}
		response.Currency, response.AmountSequence = amount.Currency, amount.Sequence
		response.AcceptedMinor = amount.TotalMinor
		if response.Answer == RecoveryPartiallyAccepted {
			if entered <= 0 || entered >= amount.TotalMinor {
				return ErrRecoveryPartOfNothing
			}
			response.AcceptedMinor = entered
		}
	}
	if response.Answer.Decides() && response.AcceptedMinor < matter.collected.AmountMinor {
		return ErrRecoveryBelowCollected
	}
	if response.Answer != RecoveryMoreInformation {
		response.ReplyBy = time.Time{}
	}
	if !response.ReplyBy.IsZero() {
		response.ReplyBy = response.ReplyBy.UTC()
	}
	response.RespondedAt, response.RecordedAt = response.RespondedAt.UTC(), response.RecordedAt.UTC()
	matter.responses = append(matter.responses, response)
	return nil
}

// Verdict 是对方最近一次定论；第二个返回值为假即还没有。
func (matter *RecoveryMatter) Verdict() (RecoveryResponse, bool) {
	for index := len(matter.responses) - 1; index >= 0; index-- {
		if matter.responses[index].Answer.Decides() {
			return matter.responses[index], true
		}
	}
	return RecoveryResponse{}, false
}

// RecoveryAmount 是结算最近一次核定的应追偿金额。Sequence 为零即还没核定。
type RecoveryAmount struct {
	Sequence   int
	Currency   string
	TotalMinor int64
	DecidedAt  time.Time
}

// LearnAmount 记下结算核定的应追偿金额，只往后走：晚到的旧一次不盖过新一次。已结束的事项也记——它是结算那边的事实，不是这里的一步。
func (matter *RecoveryMatter) LearnAmount(amount RecoveryAmount) error {
	if amount.Sequence <= 0 || strings.TrimSpace(amount.Currency) == "" || amount.TotalMinor <= 0 || amount.DecidedAt.IsZero() {
		return ErrInvalidRecovery
	}
	if amount.Sequence > matter.amount.Sequence {
		amount.DecidedAt = amount.DecidedAt.UTC()
		matter.amount = amount
	}
	return nil
}

// RecoveryCollection 是结算已经核销到对方认可上的钱，币种同认可的那一笔。AsOf 是结算说这个数的时刻。
type RecoveryCollection struct {
	AmountMinor int64
	AsOf        time.Time
}

// LearnCollection 记下收到多少，只往后走。
func (matter *RecoveryMatter) LearnCollection(collection RecoveryCollection) error {
	if collection.AmountMinor < 0 || collection.AmountMinor == math.MaxInt64 || collection.AsOf.IsZero() {
		return ErrInvalidRecovery
	}
	if !collection.AsOf.Before(matter.collected.AsOf) {
		collection.AsOf = collection.AsOf.UTC()
		matter.collected = collection
	}
	return nil
}

// RecoveryClosure 是不再追了的决定：放弃、协商了结或立错了。
type RecoveryClosure struct {
	Reason   string
	ClosedBy string
	ClosedAt time.Time
}

// Close 结束一项。对方认可了、还没付清的不能结束：那是对方欠着的钱，要么收到，要么照对方的来函把认可改掉。
func (matter *RecoveryMatter) Close(closure RecoveryClosure) error {
	if err := matter.open(); err != nil {
		return err
	}
	closure.Reason, closure.ClosedBy = strings.TrimSpace(closure.Reason), strings.TrimSpace(closure.ClosedBy)
	if closure.Reason == "" || closure.ClosedBy == "" || closure.ClosedAt.IsZero() {
		return ErrInvalidRecovery
	}
	if verdict, decided := matter.Verdict(); decided && verdict.AcceptedMinor > matter.collected.AmountMinor {
		return ErrRecoveryStillOwed
	}
	closure.ClosedAt = closure.ClosedAt.UTC()
	matter.closure = closure
	return nil
}

func (matter *RecoveryMatter) open() error {
	if _, closed := matter.Closure(); closed {
		return ErrRecoveryClosed
	}
	return nil
}

// RecoveryStage 是一项追偿走到哪一步、下一步该谁动，由期限之外的几样推出来。期限有没有过是另一回事，不占一格。
type RecoveryStage uint8

const (
	RecoveryStageInvalid RecoveryStage = iota
	// RecoveryAmountPending：还没提出索赔，应追偿多少也没核定。
	RecoveryAmountPending
	// RecoveryToClaim：金额定了，正式索赔还没提出去（或没送到）。
	RecoveryToClaim
	// RecoveryAwaitingAnswer：提出去了，等对方答复。
	RecoveryAwaitingAnswer
	// RecoveryMaterialsWanted：对方要我们补材料，还没再提。
	RecoveryMaterialsWanted
	// RecoveryAwaitingPayment：对方认可了，钱还没收齐。
	RecoveryAwaitingPayment
	RecoveryRecovered
	// RecoveryRefused：对方拒赔。接着追就再提一次，不追了就结束。
	RecoveryRefused
	RecoveryEnded
)

func (stage RecoveryStage) String() string {
	switch stage {
	case RecoveryAmountPending:
		return "AMOUNT_PENDING"
	case RecoveryToClaim:
		return "TO_CLAIM"
	case RecoveryAwaitingAnswer:
		return "AWAITING_ANSWER"
	case RecoveryMaterialsWanted:
		return "MATERIALS_WANTED"
	case RecoveryAwaitingPayment:
		return "AWAITING_PAYMENT"
	case RecoveryRecovered:
		return "RECOVERED"
	case RecoveryRefused:
		return "REFUSED"
	case RecoveryEnded:
		return "ENDED"
	default:
		return ""
	}
}

// Stage 推出走到哪一步。定论之后、要补材料之后又正式提了一次的，回到等答复。
func (matter *RecoveryMatter) Stage() RecoveryStage {
	if _, closed := matter.Closure(); closed {
		return RecoveryEnded
	}
	if verdict, decided := matter.Verdict(); decided {
		switch {
		case verdict.Answer != RecoveryRejected && matter.collected.AmountMinor >= verdict.AcceptedMinor:
			return RecoveryRecovered
		case verdict.Answer != RecoveryRejected:
			return RecoveryAwaitingPayment
		case !matter.standing(FormalAssertion, verdict.RecordedAt):
			return RecoveryRefused
		}
	}
	if count := len(matter.responses); count > 0 {
		latest := matter.responses[count-1]
		if latest.Answer == RecoveryMoreInformation && !matter.standing(FormalAssertion, latest.RecordedAt) {
			return RecoveryMaterialsWanted
		}
	}
	if matter.standing(FormalAssertion, time.Time{}) {
		return RecoveryAwaitingAnswer
	}
	if _, decided := matter.Amount(); !decided {
		return RecoveryAmountPending
	}
	return RecoveryToClaim
}

// StageSince 是从哪一刻起停在这一步：照把它带到这一步的那一笔记下的时刻取，待办按它说等了多久。待提出的，从金额定下与上一次没送到里较晚
// 的那一刻起算。
func (matter *RecoveryMatter) StageSince() time.Time {
	switch matter.Stage() {
	case RecoveryToClaim:
		since := matter.amount.DecidedAt
		for _, action := range matter.actions {
			if action.Kind == FormalAssertion && action.Milestone == RecoveryDeliveryFailed && action.RecordedAt.After(since) {
				since = action.RecordedAt
			}
		}
		return since
	case RecoveryAwaitingAnswer:
		return matter.standingSince(FormalAssertion)
	case RecoveryMaterialsWanted:
		return matter.responses[len(matter.responses)-1].RecordedAt
	case RecoveryAwaitingPayment, RecoveryRefused:
		verdict, _ := matter.Verdict()
		return verdict.RecordedAt
	case RecoveryRecovered:
		// 认可改少到已收的数时，收齐是那次答复带来的。
		if verdict, _ := matter.Verdict(); verdict.RecordedAt.After(matter.collected.AsOf) {
			return verdict.RecordedAt
		}
		return matter.collected.AsOf
	case RecoveryEnded:
		return matter.closure.ClosedAt
	default:
		return matter.OpenedAt()
	}
}

// RehydrateRecoveryMatterSpec 是一项追偿在库里的全部。
type RehydrateRecoveryMatterSpec struct {
	RecoveryMatterSpec
	Deadlines []RecoveryDeadline
	Actions   []RecoveryAction
	Responses []RecoveryResponse
	Amount    RecoveryAmount
	Collected RecoveryCollection
	Closure   RecoveryClosure
}

// RehydrateRecoveryMatter 重建一项。各步写入时已判过先后，这里只复验每一行自己说得圆，不重放判断：规则此后收紧，不该让旧事项读不出来。
func RehydrateRecoveryMatter(spec RehydrateRecoveryMatterSpec) (*RecoveryMatter, error) {
	matter, err := OpenRecoveryMatter(spec.RecoveryMatterSpec)
	if err != nil {
		return nil, err
	}
	for _, deadline := range spec.Deadlines {
		if !deadline.Kind.valid() || deadline.At.IsZero() || !deadline.MetBy.valid() || !deadline.Source.valid() {
			return nil, ErrInvalidRecoveryDeadline
		}
	}
	for _, action := range spec.Actions {
		if !action.Kind.valid() || !action.Milestone.valid() || action.Attempt <= 0 || action.OccurredAt.IsZero() {
			return nil, ErrInvalidRecoveryAction
		}
	}
	for _, response := range spec.Responses {
		if !response.Answer.valid() || response.RespondedAt.IsZero() || response.AcceptedMinor < 0 {
			return nil, ErrInvalidRecoveryResponse
		}
	}
	matter.deadlines = append([]RecoveryDeadline(nil), spec.Deadlines...)
	matter.actions = append([]RecoveryAction(nil), spec.Actions...)
	matter.responses = append([]RecoveryResponse(nil), spec.Responses...)
	matter.amount, matter.collected, matter.closure = spec.Amount, spec.Collected, spec.Closure
	return matter, nil
}

// parseWord 在给定的取值里按 String() 的词反查。
func parseWord[Word interface {
	comparable
	String() string
}](word string, values ...Word) (Word, bool) {
	for _, value := range values {
		if word != "" && value.String() == word {
			return value, true
		}
	}
	var none Word
	return none, false
}
