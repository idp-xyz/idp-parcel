package domain

import (
	"errors"
	"math"
	"strings"
	"time"
)

var (
	ErrInvalidClaimCompensation = errors.New("settlement accounting: invalid claim compensation")
	// ErrCompensationReasonMissing：货损是人填的、核定的金额与算出来的不同、有一部分算不出来，或这是改定，都要写明依据。
	ErrCompensationReasonMissing = errors.New("settlement accounting: claim compensation needs a reason")
	// ErrCompensationWithoutLiability：责任不成立或认定不了，没有可赔的；只有把先前赔出去的收回来时才核定，且只能定为零。
	ErrCompensationWithoutLiability = errors.New("settlement accounting: claim liability does not support a compensation")
	// ErrCompensationRecoversByPayout：这次要从客户那里收回一部分，只能记进对账单；另行付款是付给客户的。
	ErrCompensationRecoversByPayout = errors.New("settlement accounting: taking compensation back cannot be a payout")
	// ErrCompensationUnchanged：依同一版结论、金额与给付方式都和上一次一样，没有要改的。
	ErrCompensationUnchanged = errors.New("settlement accounting: claim compensation is unchanged")
	// ErrCompensationPayoutOfNothing：赔付额为零时没有要另行付的钱。
	ErrCompensationPayoutOfNothing = errors.New("settlement accounting: nothing to pay out")
)

// ClaimCompensationID 是一次赔付核定的稳定身份。改定是另一次核定，另起身份。
type ClaimCompensationID struct{ requiredValue }

func NewClaimCompensationID(value string) (ClaimCompensationID, error) {
	required, err := newRequiredValue("claim compensation ID", value)
	return ClaimCompensationID{required}, err
}

// CompensatedClaim 指名被赔的那一项索赔：项标识只在批次内唯一，所以两样一起才认得出是哪一项。
type CompensatedClaim struct {
	batch requiredValue
	item  requiredValue
}

func NewCompensatedClaim(batch, item string) (CompensatedClaim, error) {
	batchValue, err := newRequiredValue("claim batch", batch)
	if err != nil {
		return CompensatedClaim{}, err
	}
	itemValue, err := newRequiredValue("claim item", item)
	if err != nil {
		return CompensatedClaim{}, err
	}
	return CompensatedClaim{batch: batchValue, item: itemValue}, nil
}

func (claim CompensatedClaim) Batch() string { return claim.batch.String() }
func (claim CompensatedClaim) Item() string  { return claim.item.String() }
func (claim CompensatedClaim) valid() bool   { return claim.batch.valid() && claim.item.valid() }

// CompensationMethod 是赔给客户的两条路。
type CompensationMethod uint8

const (
	CompensationMethodInvalid CompensationMethod = iota
	// CompensationOffset：记进客户的对账单，抵减应付给我们的钱。核定即抵减余额，下一张对账单带上这一行。
	CompensationOffset
	// CompensationPayout：另行付款给客户，不进对账单；银行流水核到这一笔上就是付了。
	CompensationPayout
)

func (method CompensationMethod) valid() bool {
	return method == CompensationOffset || method == CompensationPayout
}

func (method CompensationMethod) String() string {
	switch method {
	case CompensationOffset:
		return "OFFSET"
	case CompensationPayout:
		return "PAYOUT"
	default:
		return ""
	}
}

// CompensationMethodNamed 按词取值；认不出的词答假。
func CompensationMethodNamed(word string) (CompensationMethod, bool) {
	for _, method := range []CompensationMethod{CompensationOffset, CompensationPayout} {
		if method.String() == word {
			return method, true
		}
	}
	return CompensationMethodInvalid, false
}

// ClaimLiability 是结算从责任结论里要的那一点：能不能赔。结论本身归索赔那一侧，结算不改、不另判。
type ClaimLiability uint8

const (
	ClaimLiabilityPending ClaimLiability = iota
	ClaimLiabilityEstablished
	ClaimLiabilityNotEstablished
	ClaimLiabilityUndeterminable
)

func (liability ClaimLiability) String() string {
	switch liability {
	case ClaimLiabilityPending:
		return "PENDING"
	case ClaimLiabilityEstablished:
		return "ESTABLISHED"
	case ClaimLiabilityNotEstablished:
		return "NOT_ESTABLISHED"
	case ClaimLiabilityUndeterminable:
		return "UNDETERMINABLE"
	default:
		return ""
	}
}

// ClaimCompensationDecision 是核定一次赔付的输入。Goods 与 Freight 是有权核定的人定下的两部分，结算账户币种。
//
// Reference 与 Customer 是索赔的单据号（没有号的是项标识）与客户，照核定那一刻记下：财务照着付钱、对账单上列这一行，都要认得出是
// 谁的哪一项索赔。它们只给人认，不参与判断。
type ClaimCompensationDecision struct {
	ID                ClaimCompensationID
	Claim             CompensatedClaim
	Reference         string
	Customer          string
	Parcel            ParcelReference
	ConclusionVersion int
	Liability         ClaimLiability
	Scope             SettlementScope
	GoodsMinor        int64
	FreightMinor      int64
	Method            CompensationMethod
	Computation       CompensationComputation
	Reason            string
	DecidedBy         string
	DecidedAt         time.Time
}

// ClaimCompensation 是一次已定的赔付：这项索赔一共该赔多少，这一次相对已经赔出去的改变多少（entry），走哪条路给。
// 它不改索赔、费用与对账单；金额此后要变，是另一次核定。
type ClaimCompensation struct {
	id                ClaimCompensationID
	claim             CompensatedClaim
	reference         string
	customer          string
	sequence          int
	parcel            ParcelReference
	conclusionVersion int
	scope             SettlementScope
	goodsMinor        int64
	freightMinor      int64
	entryMinor        int64
	method            CompensationMethod
	computation       CompensationComputation
	reason            string
	decidedBy         string
	decidedAt         time.Time
}

// EarlierCompensation 是同一项索赔先前的一次核定，连同它此刻走到哪：给出去了（已在未作废的对账单上，或已有付款对上），
// 还是被后来的核定替掉了。
type EarlierCompensation struct {
	Compensation ClaimCompensation
	Delivered    bool
	Superseded   bool
}

// DecideClaimCompensation 核定一次。先前还没给出去的那些由这一次替掉；给出去的不动，这一次只记差额——已发布的对账单与
// 已付出的钱都改不了，差额为负就是从客户那里收回，只能记进对账单。第二个返回值是被替掉的那几次。
func DecideClaimCompensation(
	decision ClaimCompensationDecision,
	earlier []EarlierCompensation,
) (ClaimCompensation, []ClaimCompensationID, error) {
	reason := strings.TrimSpace(decision.Reason)
	if !decision.ID.valid() || !decision.Claim.valid() || !decision.Parcel.valid() || decision.ConclusionVersion <= 0 ||
		!decision.Scope.valid() || decision.GoodsMinor < 0 || decision.FreightMinor < 0 ||
		decision.GoodsMinor > math.MaxInt64-decision.FreightMinor || !decision.Method.valid() ||
		strings.TrimSpace(decision.Reference) == "" || strings.TrimSpace(decision.Customer) == "" ||
		strings.TrimSpace(decision.DecidedBy) == "" || decision.DecidedAt.IsZero() ||
		decision.Computation.Currency != decision.Scope.Currency().String() {
		return ClaimCompensation{}, nil, ErrInvalidClaimCompensation
	}
	total := decision.GoodsMinor + decision.FreightMinor
	if decision.Liability != ClaimLiabilityEstablished && (total != 0 || len(earlier) == 0) {
		return ClaimCompensation{}, nil, ErrCompensationWithoutLiability
	}

	entry, superseded := total, []ClaimCompensationID(nil)
	var latest *EarlierCompensation
	for index := range earlier {
		previous := &earlier[index]
		if previous.Compensation.claim != decision.Claim {
			return ClaimCompensation{}, nil, ErrInvalidClaimCompensation
		}
		if latest == nil || previous.Compensation.sequence > latest.Compensation.sequence {
			latest = previous
		}
		switch {
		case previous.Superseded:
		case previous.Delivered:
			// 给出去的那一次记在哪个账户、哪个币种，差额就只能在那里记；换了账户的两笔加减没有意义。
			if previous.Compensation.scope != decision.Scope {
				return ClaimCompensation{}, nil, ErrInvalidClaimCompensation
			}
			entry -= previous.Compensation.entryMinor
		default:
			superseded = append(superseded, previous.Compensation.id)
		}
	}

	sequence := 1
	if latest != nil {
		sequence = latest.Compensation.sequence + 1
		if latest.Compensation.conclusionVersion == decision.ConclusionVersion &&
			latest.Compensation.goodsMinor == decision.GoodsMinor &&
			latest.Compensation.freightMinor == decision.FreightMinor &&
			latest.Compensation.method == decision.Method {
			return ClaimCompensation{}, nil, ErrCompensationUnchanged
		}
	}
	if decision.Method == CompensationPayout {
		if entry < 0 {
			return ClaimCompensation{}, nil, ErrCompensationRecoversByPayout
		}
		if entry == 0 {
			return ClaimCompensation{}, nil, ErrCompensationPayoutOfNothing
		}
	}
	asComputed := decision.Computation.Complete() && decision.Computation.LossSource != CompensationLossEntered &&
		decision.Computation.GoodsMinor == decision.GoodsMinor && decision.Computation.FreightMinor == decision.FreightMinor
	if reason == "" && (latest != nil || !asComputed) {
		return ClaimCompensation{}, nil, ErrCompensationReasonMissing
	}

	return ClaimCompensation{
		id: decision.ID, claim: decision.Claim, reference: decision.Reference, customer: decision.Customer,
		sequence: sequence, parcel: decision.Parcel,
		conclusionVersion: decision.ConclusionVersion, scope: decision.Scope,
		goodsMinor: decision.GoodsMinor, freightMinor: decision.FreightMinor, entryMinor: entry,
		method: decision.Method, computation: decision.Computation, reason: reason,
		decidedBy: strings.TrimSpace(decision.DecidedBy), decidedAt: decision.DecidedAt.UTC(),
	}, superseded, nil
}

func (compensation ClaimCompensation) ID() ClaimCompensationID    { return compensation.id }
func (compensation ClaimCompensation) Claim() CompensatedClaim    { return compensation.claim }
func (compensation ClaimCompensation) Reference() string          { return compensation.reference }
func (compensation ClaimCompensation) Customer() string           { return compensation.customer }
func (compensation ClaimCompensation) Sequence() int              { return compensation.sequence }
func (compensation ClaimCompensation) Parcel() ParcelReference    { return compensation.parcel }
func (compensation ClaimCompensation) ConclusionVersion() int     { return compensation.conclusionVersion }
func (compensation ClaimCompensation) Scope() SettlementScope     { return compensation.scope }
func (compensation ClaimCompensation) GoodsMinor() int64          { return compensation.goodsMinor }
func (compensation ClaimCompensation) FreightMinor() int64        { return compensation.freightMinor }
func (compensation ClaimCompensation) Method() CompensationMethod { return compensation.method }
func (compensation ClaimCompensation) Reason() string             { return compensation.reason }
func (compensation ClaimCompensation) DecidedBy() string          { return compensation.decidedBy }
func (compensation ClaimCompensation) DecidedAt() time.Time       { return compensation.decidedAt }
func (compensation ClaimCompensation) Computation() CompensationComputation {
	return compensation.computation
}

// TotalMinor 是这项索赔到这一次为止一共该赔多少。
func (compensation ClaimCompensation) TotalMinor() int64 {
	return compensation.goodsMinor + compensation.freightMinor
}

// EntryMinor 是这一次要给出去的：正数给客户，负数从客户收回，零是什么都不用动。
func (compensation ClaimCompensation) EntryMinor() int64 { return compensation.entryMinor }

// RehydrateClaimCompensationSpec 是核定行在库里的样子。
type RehydrateClaimCompensationSpec struct {
	ClaimCompensationDecision
	Sequence   int
	EntryMinor int64
}

// RehydrateClaimCompensation 重建一次已定的赔付，复验行自己说得圆的那几件；责任与先前各次在写入时已判过。
func RehydrateClaimCompensation(spec RehydrateClaimCompensationSpec) (ClaimCompensation, error) {
	if !spec.ID.valid() || !spec.Claim.valid() || !spec.Parcel.valid() || spec.ConclusionVersion <= 0 || spec.Sequence <= 0 ||
		!spec.Scope.valid() || spec.GoodsMinor < 0 || spec.FreightMinor < 0 || !spec.Method.valid() ||
		(spec.Method == CompensationPayout && spec.EntryMinor <= 0) ||
		strings.TrimSpace(spec.Reference) == "" || strings.TrimSpace(spec.Customer) == "" ||
		strings.TrimSpace(spec.DecidedBy) == "" || spec.DecidedAt.IsZero() {
		return ClaimCompensation{}, ErrInvalidClaimCompensation
	}
	return ClaimCompensation{
		id: spec.ID, claim: spec.Claim, reference: spec.Reference, customer: spec.Customer,
		sequence: spec.Sequence, parcel: spec.Parcel,
		conclusionVersion: spec.ConclusionVersion, scope: spec.Scope,
		goodsMinor: spec.GoodsMinor, freightMinor: spec.FreightMinor, entryMinor: spec.EntryMinor,
		method: spec.Method, computation: spec.Computation, reason: spec.Reason,
		decidedBy: spec.DecidedBy, decidedAt: spec.DecidedAt.UTC(),
	}, nil
}
