package domain

import (
	"errors"
	"math"
	"strings"
	"time"
)

var (
	ErrInvalidRecoveryAmount = errors.New("settlement accounting: invalid recovery amount")
	// ErrRecoveryAmountNothing：应追偿定成零就是不追，那是结束这一项追偿，不是核定一个金额。
	ErrRecoveryAmountNothing = errors.New("settlement accounting: nothing to recover")
	// ErrRecoveryAmountReasonMissing：货损是人填的、核定的金额与算出来的不同、有一部分算不出来，或这是改定，都要写明依据。
	ErrRecoveryAmountReasonMissing = errors.New("settlement accounting: recovery amount needs a reason")
	// ErrRecoveryAmountUnchanged：金额与上一次一样，没有要改的。
	ErrRecoveryAmountUnchanged = errors.New("settlement accounting: recovery amount is unchanged")

	ErrInvalidRecoveryAcknowledgement = errors.New("settlement accounting: invalid recovery acknowledgement")
)

// RecoveryMatterReference 指名 VE 拥有的追偿事项。
type RecoveryMatterReference struct{ requiredValue }

func NewRecoveryMatterReference(value string) (RecoveryMatterReference, error) {
	required, err := newRequiredValue("recovery matter reference", value)
	return RecoveryMatterReference{required}, err
}

// RecoveryCounterpartyReference 指名追偿相对方（供应商、实际承运商或保险方）。
type RecoveryCounterpartyReference struct{ requiredValue }

func NewRecoveryCounterpartyReference(value string) (RecoveryCounterpartyReference, error) {
	required, err := newRequiredValue("recovery counterparty reference", value)
	return RecoveryCounterpartyReference{required}, err
}

// RecoveryAmountDecision 是核定一次应追偿金额的输入。Basis 是凭哪一版供应商协议，或不凭协议时凭什么；Goods 与 Freight 是有权
// 核定的人定下的两部分：货损，与那家供应商为这件包裹收的费用里该退的。
type RecoveryAmountDecision struct {
	Matter       RecoveryMatterReference
	Parcel       ParcelReference
	Counterparty RecoveryCounterpartyReference
	Basis        string
	LegalEntity  LegalEntityReference
	Currency     CurrencyCode
	GoodsMinor   int64
	FreightMinor int64
	Computation  CompensationComputation
	Reason       string
	DecidedBy    string
	DecidedAt    time.Time
}

// RecoveryAmount 是一次已定的应追偿金额：我们有权向对方要多少。它不说对方认没认、钱到没到——认可是另一条记录，到账归资金那一侧；
// 它也不与赔给客户的钱相抵，两边各算各的。改定另立一次，先前各次留着。
type RecoveryAmount struct {
	decision RecoveryAmountDecision
	sequence int
}

// DecideRecoveryAmount 核定一次；earlier 是同一事项先前各次，先定的在前。
func DecideRecoveryAmount(decision RecoveryAmountDecision, earlier []RecoveryAmount) (RecoveryAmount, error) {
	amount := RecoveryAmount{decision: decision.normalized(), sequence: len(earlier) + 1}
	if !amount.valid() || decision.Computation.Currency != decision.Currency.String() {
		return RecoveryAmount{}, ErrInvalidRecoveryAmount
	}
	if amount.TotalMinor() == 0 {
		return RecoveryAmount{}, ErrRecoveryAmountNothing
	}
	if len(earlier) > 0 {
		latest := earlier[len(earlier)-1]
		if latest.decision.Matter != decision.Matter || latest.sequence != len(earlier) {
			return RecoveryAmount{}, ErrInvalidRecoveryAmount
		}
		if latest.decision.Currency == decision.Currency && latest.decision.GoodsMinor == decision.GoodsMinor &&
			latest.decision.FreightMinor == decision.FreightMinor {
			return RecoveryAmount{}, ErrRecoveryAmountUnchanged
		}
	}
	asComputed := decision.Computation.Complete() && decision.Computation.LossSource != CompensationLossEntered &&
		decision.Computation.GoodsMinor == decision.GoodsMinor && decision.Computation.FreightMinor == decision.FreightMinor
	if amount.decision.Reason == "" && (len(earlier) > 0 || !asComputed) {
		return RecoveryAmount{}, ErrRecoveryAmountReasonMissing
	}
	return amount, nil
}

// RehydrateRecoveryAmount 重建一次已定的应追偿金额，复验行自己说得圆的那几件。
func RehydrateRecoveryAmount(decision RecoveryAmountDecision, sequence int) (RecoveryAmount, error) {
	amount := RecoveryAmount{decision: decision.normalized(), sequence: sequence}
	if !amount.valid() || sequence <= 0 || amount.TotalMinor() == 0 {
		return RecoveryAmount{}, ErrInvalidRecoveryAmount
	}
	return amount, nil
}

func (decision RecoveryAmountDecision) normalized() RecoveryAmountDecision {
	decision.Basis, decision.Reason = strings.TrimSpace(decision.Basis), strings.TrimSpace(decision.Reason)
	decision.DecidedBy = strings.TrimSpace(decision.DecidedBy)
	if !decision.DecidedAt.IsZero() {
		decision.DecidedAt = decision.DecidedAt.UTC()
	}
	return decision
}

func (amount RecoveryAmount) valid() bool {
	decision := amount.decision
	return decision.Matter.valid() && decision.Parcel.valid() && decision.Counterparty.valid() && decision.Basis != "" &&
		decision.LegalEntity.valid() && decision.Currency.valid() && decision.GoodsMinor >= 0 && decision.FreightMinor >= 0 &&
		decision.GoodsMinor <= math.MaxInt64-decision.FreightMinor && decision.DecidedBy != "" && !decision.DecidedAt.IsZero()
}

func (amount RecoveryAmount) Matter() RecoveryMatterReference { return amount.decision.Matter }
func (amount RecoveryAmount) Sequence() int                   { return amount.sequence }
func (amount RecoveryAmount) Parcel() ParcelReference         { return amount.decision.Parcel }
func (amount RecoveryAmount) Counterparty() RecoveryCounterpartyReference {
	return amount.decision.Counterparty
}
func (amount RecoveryAmount) Basis() string                     { return amount.decision.Basis }
func (amount RecoveryAmount) LegalEntity() LegalEntityReference { return amount.decision.LegalEntity }
func (amount RecoveryAmount) Currency() CurrencyCode            { return amount.decision.Currency }
func (amount RecoveryAmount) GoodsMinor() int64                 { return amount.decision.GoodsMinor }
func (amount RecoveryAmount) FreightMinor() int64               { return amount.decision.FreightMinor }
func (amount RecoveryAmount) Computation() CompensationComputation {
	return amount.decision.Computation
}
func (amount RecoveryAmount) Reason() string       { return amount.decision.Reason }
func (amount RecoveryAmount) DecidedBy() string    { return amount.decision.DecidedBy }
func (amount RecoveryAmount) DecidedAt() time.Time { return amount.decision.DecidedAt }

func (amount RecoveryAmount) TotalMinor() int64 {
	return amount.decision.GoodsMinor + amount.decision.FreightMinor
}

// RecoveryAcknowledgement 是对方认可要付给我们的钱，一项追偿一条，身份就是那一项：对方改了数、先认后拒，改的是这一条，银行流水始终
// 指着同一个号。Response 是 VE 那边第几次答复说的，后到的旧答复不盖过新的。AcknowledgedMinor 为零即对方收回了认可。
type RecoveryAcknowledgement struct {
	Matter            RecoveryMatterReference
	Response          int
	Parcel            ParcelReference
	Counterparty      RecoveryCounterpartyReference
	LegalEntity       LegalEntityReference
	Currency          CurrencyCode
	AcknowledgedMinor int64
	// AmountSequence 是对方答复时我们主张的是第几次核定的金额。
	AmountSequence int
	// Reference 是对方来函的编号或存档处。
	Reference   string
	RespondedAt time.Time
}

// Valid 在落库与读回两处用同一道门。收回了认可的那一条照样留着币种与哪一次核定：它们是先前认可时的。
func (acknowledgement RecoveryAcknowledgement) Valid() bool {
	return acknowledgement.Matter.valid() && acknowledgement.Response > 0 && acknowledgement.Parcel.valid() &&
		acknowledgement.Counterparty.valid() && acknowledgement.LegalEntity.valid() && acknowledgement.Currency.valid() &&
		acknowledgement.AcknowledgedMinor >= 0 && acknowledgement.AmountSequence > 0 &&
		strings.TrimSpace(acknowledgement.Reference) != "" && !acknowledgement.RespondedAt.IsZero()
}
