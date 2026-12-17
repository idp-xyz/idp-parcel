package domain

import (
	"errors"
	"fmt"
	"slices"
	"time"
)

var (
	ErrInvalidStatementDraft = errors.New("settlement accounting: invalid statement draft")
	// ErrChargeNotConfirmed：只有达到确认条件的费用进入对账单；预估与暂估保持在外
	// （AT-SA-060）——纳入它们等于把未定的数发给客户。
	ErrChargeNotConfirmed = errors.New("settlement accounting: the charge has not reached confirmation")
	// ErrChargeNotAttributed：进草稿的费用必须已形成归属日。没形成的由截单编排先判；判不出的不入本期，
	// 不按调用方列出的清单放行（ADR-0269 决定四）。
	ErrChargeNotAttributed = errors.New("settlement accounting: the charge has no attribution date")
	// ErrChargeAfterPeriod：归属日晚于本期最后一个归属日的费用不入本期。
	ErrChargeAfterPeriod = errors.New("settlement accounting: the charge is attributed after the period")
	// ErrChargeAccountMismatch：费用确认时固定的结算账户不是这张单的账户。结算账户按责任范围归集同方向费用
	// （CONTEXT「结算账户」），别户的费用进来就是把别人的数记到这个账户头上，与别户调整进草稿同一条理由。
	ErrChargeAccountMismatch = errors.New("settlement accounting: the charge belongs to another settlement account")
	ErrInvalidStatement      = errors.New("settlement accounting: invalid customer statement")
	// ErrStatementImbalance：费用行金额与声明总额不勾稽时发布被阻断，不修正为「约等于」
	// （AT-SA-065）。
	ErrStatementImbalance = errors.New("settlement accounting: statement lines do not reconcile with the declared total")
	ErrStatementVoided    = errors.New("settlement accounting: the statement is already voided")
	ErrInvalidInclusion   = errors.New("settlement accounting: invalid subsequent inclusion")
	// ErrInclusionBackfillsPeriod：截单快照不可扩张——发布后到达的费用与调整归后续
	// 账期，回填原周期就是改写已发布快照。
	ErrInclusionBackfillsPeriod = errors.New("settlement accounting: an inclusion cannot backfill the original period")
	ErrInvalidDispute           = errors.New("settlement accounting: invalid statement dispute")
	ErrDisputeResolved          = errors.New("settlement accounting: the dispute is already resolved")
	// ErrDisputeOnVoidedStatement：提出时刻在作废之后的争议不登记在这张单上（ADR-0354 决定三）。作废之后整单已不应继续有效，
	// 那之后才提出的异议没有一张有效的单可以落；作废之前提出的照收，已开的争议照旧等人处理。
	ErrDisputeOnVoidedStatement = errors.New("settlement accounting: a voided statement takes no new dispute")
)

// StatementNumber 是对账单的固定单号：同一发布意图不得生成两个单号，作废后替代单
// 使用新身份。它就是对账单的单据号（ADR-0355 决定九），在发布事务里按编号规则取得，
// 不另带一个 DocumentNumber；本决定之前发布的单照旧是当时的单号。
type StatementNumber struct{ requiredValue }

func NewStatementNumber(value string) (StatementNumber, error) {
	required, err := newRequiredValue("statement number", value)
	return StatementNumber{required}, err
}

// StatementDraftVersion 是草稿的截止版本：发布前收到新确认费用可重算，每次重算换
// 版本保存新范围（AT-SA-063）。
type StatementDraftVersion struct{ requiredValue }

func NewStatementDraftVersion(value string) (StatementDraftVersion, error) {
	required, err := newRequiredValue("statement draft version", value)
	return StatementDraftVersion{required}, err
}

// StatementVoidBasisReference 指名整单作废的依据。
type StatementVoidBasisReference struct{ requiredValue }

func NewStatementVoidBasisReference(value string) (StatementVoidBasisReference, error) {
	required, err := newRequiredValue("statement void basis reference", value)
	return StatementVoidBasisReference{required}, err
}

// StatementDraftSpec 是形成一次截单草稿所需的全部输入。LastAttributionDate 是截单命令点名的本期最后
// 一个归属日，判哪一件费用属于本期只看它；CutOffAt 是截单这一动作的业务时点，记在草稿上，不参与纳入
// （ADR-0269 决定四）。
type StatementDraftSpec struct {
	Account             SettlementAccountID
	Period              BillingPeriodReference
	Version             StatementDraftVersion
	Currency            CurrencyCode
	CutOffAt            time.Time
	LastAttributionDate AttributionDate
	Charges             []CustomerCharge
	Adjustments         []ChargeAdjustment
	// PriorStatements 是同一账户已经发布、未作废的对账单。调整可以挂在本期费用上，也可以挂在这些单的费用行上。
	PriorStatements []PublishedStatement
	// Compensations 是这一户记进对账单、还没上过单的赔付。它不挂在哪一笔费用上：赔的是货或退的是运费，依据是一次赔付核定。
	Compensations []ClaimCompensation
}

// StatementDraft 是当前可重算的候选费用集合（UC-SA-003「草稿」）。草稿不是已发布
// 对账单也不是客户应付确认；它只纳入唯一创建用例已形成的费用与既有调整，本用例不
// 创建任何金额。
type StatementDraft struct {
	account             SettlementAccountID
	period              BillingPeriodReference
	version             StatementDraftVersion
	currency            CurrencyCode
	cutOffAt            time.Time
	lastAttributionDate AttributionDate
	charges             []CustomerCharge
	adjustments         []ChargeAdjustment
	compensations       []StatementCompensationLine
	// originalStatements 按费用记下：调整挂的费用不在本期、而在更早一张对账单上时，那张原账单的单号。
	originalStatements map[CustomerChargeID]StatementNumber
}

// CutStatementDraft 形成截单草稿。只有已确认、已形成归属日且归属日不晚于本期最后一个归属日的费用
// 可入（AT-SA-059/060、AT-SA-212）。调整挂在本期费用上，或者挂在同一账户一张已发布、未作废对账单的费用行上；
// 币种必须与这张单一致。别的费用的调整进来就是把别人的数记到这个账户头上。
//
// 本期可以一笔费用都没有、只有带过来的调整或赔付：它们不必等到客户下一次有新费用才出单。三样都没有的不成草稿。
func CutStatementDraft(spec StatementDraftSpec) (StatementDraft, error) {
	if !spec.Account.valid() ||
		!spec.Period.valid() ||
		!spec.Version.valid() ||
		!spec.Currency.valid() ||
		spec.CutOffAt.IsZero() ||
		!spec.LastAttributionDate.Valid() ||
		(len(spec.Charges) == 0 && len(spec.Adjustments) == 0 && len(spec.Compensations) == 0) {
		return StatementDraft{}, ErrInvalidStatementDraft
	}
	chargeIDs := make(map[CustomerChargeID]struct{}, len(spec.Charges))
	for _, charge := range spec.Charges {
		if !charge.ID().valid() {
			return StatementDraft{}, ErrInvalidStatementDraft
		}
		if charge.Stage() != ChargeConfirmed {
			return StatementDraft{}, ErrChargeNotConfirmed
		}
		if facts, _ := charge.ConfirmedFacts(); facts.SettlementAccount != spec.Account {
			return StatementDraft{}, ErrChargeAccountMismatch
		}
		date, attributed := charge.AttributionDate()
		if !attributed {
			return StatementDraft{}, ErrChargeNotAttributed
		}
		if date.After(spec.LastAttributionDate) {
			return StatementDraft{}, ErrChargeAfterPeriod
		}
		// 对账单以合同结算币立单，入单比对的是费用的结算币一对。
		currency, _ := charge.SettlementAmount()
		if currency != spec.Currency {
			return StatementDraft{}, ErrInvalidStatementDraft
		}
		if _, exists := chargeIDs[charge.ID()]; exists {
			return StatementDraft{}, ErrInvalidStatementDraft
		}
		chargeIDs[charge.ID()] = struct{}{}
	}
	originalStatements := map[CustomerChargeID]StatementNumber{}
	for _, adjustment := range spec.Adjustments {
		if !adjustment.ID().valid() {
			return StatementDraft{}, ErrInvalidStatementDraft
		}
		if _, covered := chargeIDs[adjustment.Charge()]; !covered {
			original, carried := priorStatementCarrying(spec.Account, spec.PriorStatements, adjustment.Charge())
			if !carried {
				return StatementDraft{}, ErrInvalidStatementDraft
			}
			originalStatements[adjustment.Charge()] = original
		}
		currency, _ := adjustment.SettlementAmount()
		if currency != spec.Currency {
			return StatementDraft{}, ErrInvalidStatementDraft
		}
	}
	compensations := make([]StatementCompensationLine, 0, len(spec.Compensations))
	for _, compensation := range spec.Compensations {
		if compensation.Method() != CompensationOffset || compensation.EntryMinor() == 0 ||
			compensation.Scope().Account() != spec.Account || compensation.Scope().Currency() != spec.Currency {
			return StatementDraft{}, ErrInvalidStatementDraft
		}
		compensations = append(compensations, StatementCompensationLine{
			Compensation: compensation.ID(), Parcel: compensation.Parcel(), EntryMinor: compensation.EntryMinor(),
		})
	}
	return StatementDraft{
		account:             spec.Account,
		period:              spec.Period,
		version:             spec.Version,
		currency:            spec.Currency,
		cutOffAt:            spec.CutOffAt.UTC(),
		lastAttributionDate: spec.LastAttributionDate,
		charges:             append([]CustomerCharge(nil), spec.Charges...),
		adjustments:         append([]ChargeAdjustment(nil), spec.Adjustments...),
		compensations:       compensations,
		originalStatements:  originalStatements,
	}, nil
}

// priorStatementCarrying 交回同一账户上载有这笔费用的那张未作废的已发布对账单。
func priorStatementCarrying(account SettlementAccountID, statements []PublishedStatement, charge CustomerChargeID) (StatementNumber, bool) {
	for _, statement := range statements {
		if statement.Account() != account {
			continue
		}
		if _, _, voided := statement.Voided(); voided {
			continue
		}
		if _, found := statement.LineFor(charge); found {
			return statement.Number(), true
		}
	}
	return StatementNumber{}, false
}

// LastAttributionDate 是这份草稿的本期最后一个归属日。
func (draft StatementDraft) LastAttributionDate() AttributionDate {
	return draft.lastAttributionDate
}

func (draft StatementDraft) Account() SettlementAccountID {
	return draft.account
}

func (draft StatementDraft) Period() BillingPeriodReference {
	return draft.period
}

func (draft StatementDraft) Version() StatementDraftVersion {
	return draft.version
}

func (draft StatementDraft) CutOffAt() time.Time {
	return draft.cutOffAt
}

func (draft StatementDraft) Charges() []CustomerCharge {
	return append([]CustomerCharge(nil), draft.charges...)
}

func (draft StatementDraft) Adjustments() []ChargeAdjustment {
	return append([]ChargeAdjustment(nil), draft.adjustments...)
}

// NetTotalMinor 是草稿净额：费用之和加借项减贷项，再减赔给客户的。
func (draft StatementDraft) NetTotalMinor() int64 {
	total := int64(0)
	for _, charge := range draft.charges {
		_, amount := charge.SettlementAmount()
		total += amount
	}
	for _, adjustment := range draft.adjustments {
		_, amount := adjustment.SettlementAmount()
		if adjustment.Direction() == AdjustmentDebit {
			total += amount
		} else {
			total -= amount
		}
	}
	for _, line := range draft.compensations {
		total -= line.EntryMinor
	}
	return total
}

// Recut 以新范围重算草稿（发布前收到新确认费用，AT-SA-063）：换版本、原草稿不动。
func (draft StatementDraft) Recut(
	charges []CustomerCharge,
	adjustments []ChargeAdjustment,
	version StatementDraftVersion,
	cutOffAt time.Time,
) (StatementDraft, error) {
	if !version.valid() || version == draft.version {
		return StatementDraft{}, ErrInvalidStatementDraft
	}
	return CutStatementDraft(StatementDraftSpec{
		Account:             draft.account,
		Period:              draft.period,
		Version:             version,
		Currency:            draft.currency,
		CutOffAt:            cutOffAt,
		LastAttributionDate: draft.lastAttributionDate,
		Charges:             charges,
		Adjustments:         adjustments,
	})
}

// StatementLine 是对账单内一条费用金额快照。
type StatementLine struct {
	Charge      CustomerChargeID
	AmountMinor int64
}

// StatementAdjustmentLine 是对账单内一条既有调整金额快照。
type StatementAdjustmentLine struct {
	Adjustment  ChargeAdjustmentID
	Charge      CustomerChargeID
	Direction   AdjustmentDirection
	AmountMinor int64
	// OriginalStatement 只在这笔调整挂的费用不在本单上时有：那笔费用所在的原账单。费用出账之后才形成的调整由后面的
	// 对账单带上金额，这一格让快照自己说得出这一行从哪张单来；读回时凭它分得开「带过来的」与「挂错了费用的」。
	OriginalStatement StatementNumber
}

// StatementCompensationLine 是对账单内一条赔付：哪一次核定、为哪件包裹、给客户多少。EntryMinor 为正是赔给客户，抵减这张单的
// 总额；为负是改定之后从客户收回，加在总额上。
type StatementCompensationLine struct {
	Compensation ClaimCompensationID
	Parcel       ParcelReference
	EntryMinor   int64
}

// PublishedStatement 是固定单号、费用范围和金额的不可覆盖快照（UC-SA-003「已发布
// 对账单」）。类型上没有任何增删行或改额的方法——发布后到达的费用与调整只能经
// SubsequentInclusion 进入**后续**账期；整单确实无效时作废留痕，替代单用新身份
// （AT-SA-069），这里没有替代方法。
type PublishedStatement struct {
	number      StatementNumber
	account     SettlementAccountID
	period      BillingPeriodReference
	currency    CurrencyCode
	lines       []StatementLine
	adjustments []StatementAdjustmentLine
	// compensations 随单作废：带它的单作废之后，这几次赔付回到没上单，由后面的单再带。
	compensations []StatementCompensationLine
	totalMinor    int64
	publishedAt   time.Time
	voidBasis     StatementVoidBasisReference
	voidedAt      time.Time
}

// CheckPublication 判这份草稿能不能按声明总额在 publishedAt 发布，不要单号：单号在发布事务里取，而取号只放在
// 确定要落单的那一步（ADR-0355 决定三）——勾稽不平答业务答案、不落单，那一路不得先取号留下空号。
func (draft StatementDraft) CheckPublication(declaredTotalMinor int64, publishedAt time.Time) error {
	if !draft.account.valid() || publishedAt.IsZero() || publishedAt.Before(draft.cutOffAt) {
		return ErrInvalidStatement
	}
	if declaredTotalMinor != draft.NetTotalMinor() {
		return ErrStatementImbalance
	}
	return nil
}

// PublishStatement 从草稿发布快照。声明总额必须与行勾稽——不一致即阻断，不修正为
// 「约等于」（AT-SA-065）。
func PublishStatement(
	draft StatementDraft,
	number StatementNumber,
	declaredTotalMinor int64,
	publishedAt time.Time,
) (PublishedStatement, error) {
	if !number.valid() {
		return PublishedStatement{}, ErrInvalidStatement
	}
	if err := draft.CheckPublication(declaredTotalMinor, publishedAt); err != nil {
		return PublishedStatement{}, err
	}
	statement := PublishedStatement{
		number:      number,
		account:     draft.account,
		period:      draft.period,
		currency:    draft.currency,
		totalMinor:  declaredTotalMinor,
		publishedAt: publishedAt.UTC(),
	}
	for _, charge := range draft.charges {
		_, amount := charge.SettlementAmount()
		statement.lines = append(statement.lines, StatementLine{Charge: charge.ID(), AmountMinor: amount})
	}
	for _, adjustment := range draft.adjustments {
		_, amount := adjustment.SettlementAmount()
		statement.adjustments = append(statement.adjustments, StatementAdjustmentLine{
			Adjustment:        adjustment.ID(),
			Charge:            adjustment.Charge(),
			Direction:         adjustment.Direction(),
			AmountMinor:       amount,
			OriginalStatement: draft.originalStatements[adjustment.Charge()],
		})
	}
	statement.compensations = append([]StatementCompensationLine(nil), draft.compensations...)
	return statement, nil
}

func (statement PublishedStatement) Number() StatementNumber {
	return statement.number
}

func (statement PublishedStatement) Account() SettlementAccountID {
	return statement.account
}

func (statement PublishedStatement) Period() BillingPeriodReference {
	return statement.period
}

func (statement PublishedStatement) Currency() CurrencyCode {
	return statement.currency
}

func (statement PublishedStatement) Lines() []StatementLine {
	return append([]StatementLine(nil), statement.lines...)
}

func (statement PublishedStatement) AdjustmentLines() []StatementAdjustmentLine {
	return append([]StatementAdjustmentLine(nil), statement.adjustments...)
}

func (statement PublishedStatement) CompensationLines() []StatementCompensationLine {
	return append([]StatementCompensationLine(nil), statement.compensations...)
}

func (statement PublishedStatement) LineFor(charge CustomerChargeID) (StatementLine, bool) {
	for _, line := range statement.lines {
		if line.Charge == charge {
			return line, true
		}
	}
	return StatementLine{}, false
}

func (statement PublishedStatement) TotalMinor() int64 {
	return statement.totalMinor
}

func (statement PublishedStatement) PublishedAt() time.Time {
	return statement.publishedAt
}

// Voided 报告整单作废依据与时刻（若已作废）。作废留痕不删内容：行与总额仍可读，
// 历史派生不断。
func (statement PublishedStatement) Voided() (StatementVoidBasisReference, time.Time, bool) {
	if statement.voidedAt.IsZero() {
		return StatementVoidBasisReference{}, time.Time{}, false
	}
	return statement.voidBasis, statement.voidedAt, true
}

// Void 依据作废整单（AT-SA-069）：原单保留、依据必备、只作废一次；替代单用新身份，
// 本类型上没有替代方法。
func (statement PublishedStatement) Void(
	basis StatementVoidBasisReference,
	voidedAt time.Time,
) (PublishedStatement, error) {
	if !basis.valid() || voidedAt.IsZero() || voidedAt.Before(statement.publishedAt) {
		return PublishedStatement{}, ErrInvalidStatement
	}
	if _, _, voided := statement.Voided(); voided {
		return PublishedStatement{}, ErrStatementVoided
	}
	voided := statement
	voided.lines = append([]StatementLine(nil), statement.lines...)
	voided.adjustments = append([]StatementAdjustmentLine(nil), statement.adjustments...)
	voided.compensations = append([]StatementCompensationLine(nil), statement.compensations...)
	voided.voidBasis = basis
	voided.voidedAt = voidedAt.UTC()
	return voided, nil
}

// InclusionReference 指名一条后续账期纳入关系。
type InclusionReference struct{ requiredValue }

func NewInclusionReference(value string) (InclusionReference, error) {
	required, err := newRequiredValue("inclusion reference", value)
	return InclusionReference{required}, err
}

// InclusionKind 是后续账期纳入的封闭二来源：既有调整或迟到的已确认费用。
type InclusionKind uint8

const (
	InclusionKindInvalid InclusionKind = iota
	IncludedAdjustment
	IncludedLateCharge
)

func (kind InclusionKind) valid() bool {
	return kind == IncludedAdjustment || kind == IncludedLateCharge
}

func (kind InclusionKind) String() string {
	switch kind {
	case IncludedAdjustment:
		return "ADJUSTMENT"
	case IncludedLateCharge:
		return "LATE_CHARGE"
	default:
		return ""
	}
}

// SubsequentInclusion 是发布后到达的既有调整或新确认费用与后续账期的纳入关系
// （UC-SA-003「后续账期纳入」）。它只持身份引用——类型上没有任何金额字段，金额永远
// 在唯一创建用例形成的费用/调整本体上，本用例不创建也不复述金额（AT-SA-076/077）。
type SubsequentInclusion struct {
	inclusion        InclusionReference
	kind             InclusionKind
	statement        StatementNumber
	originalPeriod   BillingPeriodReference
	subsequentPeriod BillingPeriodReference
	charge           CustomerChargeID
	adjustment       ChargeAdjustmentID
	includedAt       time.Time
}

// IncludeAdjustmentInSubsequentPeriod 把既有调整纳入后续账期并关联原账单（AT-SA-055
// 后半/AT-SA-076）。调整必须挂在原账单内的费用上；纳入原周期就是回填已发布快照，
// 构造期拒绝。
func IncludeAdjustmentInSubsequentPeriod(
	statement PublishedStatement,
	adjustment ChargeAdjustment,
	inclusion InclusionReference,
	subsequentPeriod BillingPeriodReference,
	includedAt time.Time,
) (SubsequentInclusion, error) {
	if !statement.number.valid() || !inclusion.valid() || !subsequentPeriod.valid() ||
		!adjustment.ID().valid() || includedAt.IsZero() {
		return SubsequentInclusion{}, ErrInvalidInclusion
	}
	if _, found := statement.LineFor(adjustment.Charge()); !found {
		return SubsequentInclusion{}, ErrInvalidInclusion
	}
	if subsequentPeriod == statement.period {
		return SubsequentInclusion{}, ErrInclusionBackfillsPeriod
	}
	return SubsequentInclusion{
		inclusion:        inclusion,
		kind:             IncludedAdjustment,
		statement:        statement.number,
		originalPeriod:   statement.period,
		subsequentPeriod: subsequentPeriod,
		charge:           adjustment.Charge(),
		adjustment:       adjustment.ID(),
		includedAt:       includedAt.UTC(),
	}, nil
}

// IncludeLateChargeInSubsequentPeriod 把发布后才确认的费用纳入后续账期并关联原周期
// （AT-SA-064）。费用必须已确认——迟到不豁免确认条件；原单不动。
func IncludeLateChargeInSubsequentPeriod(
	statement PublishedStatement,
	charge CustomerCharge,
	inclusion InclusionReference,
	subsequentPeriod BillingPeriodReference,
	includedAt time.Time,
) (SubsequentInclusion, error) {
	if !statement.number.valid() || !inclusion.valid() || !subsequentPeriod.valid() ||
		!charge.ID().valid() || includedAt.IsZero() {
		return SubsequentInclusion{}, ErrInvalidInclusion
	}
	if charge.Stage() != ChargeConfirmed {
		return SubsequentInclusion{}, ErrChargeNotConfirmed
	}
	if facts, _ := charge.ConfirmedFacts(); facts.SettlementAccount != statement.account {
		return SubsequentInclusion{}, ErrChargeAccountMismatch
	}
	if subsequentPeriod == statement.period {
		return SubsequentInclusion{}, ErrInclusionBackfillsPeriod
	}
	return SubsequentInclusion{
		inclusion:        inclusion,
		kind:             IncludedLateCharge,
		statement:        statement.number,
		originalPeriod:   statement.period,
		subsequentPeriod: subsequentPeriod,
		charge:           charge.ID(),
		includedAt:       includedAt.UTC(),
	}, nil
}

func (inclusion SubsequentInclusion) Inclusion() InclusionReference {
	return inclusion.inclusion
}

func (inclusion SubsequentInclusion) Kind() InclusionKind {
	return inclusion.kind
}

func (inclusion SubsequentInclusion) Statement() StatementNumber {
	return inclusion.statement
}

func (inclusion SubsequentInclusion) OriginalPeriod() BillingPeriodReference {
	return inclusion.originalPeriod
}

func (inclusion SubsequentInclusion) SubsequentPeriod() BillingPeriodReference {
	return inclusion.subsequentPeriod
}

func (inclusion SubsequentInclusion) Charge() CustomerChargeID {
	return inclusion.charge
}

// Adjustment 只在纳入既有调整时给出。
func (inclusion SubsequentInclusion) Adjustment() (ChargeAdjustmentID, bool) {
	if !inclusion.adjustment.valid() {
		return ChargeAdjustmentID{}, false
	}
	return inclusion.adjustment, true
}

func (inclusion SubsequentInclusion) IncludedAt() time.Time {
	return inclusion.includedAt
}

// DisputeID 是费用争议的标识。
type DisputeID struct{ requiredValue }

func NewDisputeID(value string) (DisputeID, error) {
	required, err := newRequiredValue("dispute ID", value)
	return DisputeID{required}, err
}

// DisputeBasisReference 指名争议的理由/证据，或处理决定的依据。
type DisputeBasisReference struct{ requiredValue }

func NewDisputeBasisReference(value string) (DisputeBasisReference, error) {
	required, err := newRequiredValue("dispute basis reference", value)
	return DisputeBasisReference{required}, err
}

// DisputeResolutionKind 是争议处理的封闭四走向。接受与部分接受只产生「请求金额所有者
// 复核」的依据——相应唯一创建用例返回有效调整前，本用例不生成贷项或借项。
type DisputeResolutionKind uint8

const (
	DisputeResolutionKindInvalid DisputeResolutionKind = iota
	DisputeAccepted
	DisputePartiallyAccepted
	DisputeRejected
	DisputePendingReview
)

// DisputeResolutionKindFromName 按字面取值认处理走向，给运营决定口的载荷用。
func DisputeResolutionKindFromName(name string) (DisputeResolutionKind, error) {
	for kind := DisputeAccepted; kind <= DisputePendingReview; kind++ {
		if kind.String() == name {
			return kind, nil
		}
	}
	return DisputeResolutionKindInvalid, fmt.Errorf("%w: dispute resolution %q", ErrBlankValue, name)
}

func (kind DisputeResolutionKind) valid() bool {
	return slices.Contains(DisputeResolutionKinds(), kind)
}

// DisputeResolutionKinds 交出四走向的全集。valid 与读写两面按 Final 挑格都从这里取，不按常量的次序数区间。
func DisputeResolutionKinds() []DisputeResolutionKind {
	return []DisputeResolutionKind{DisputeAccepted, DisputePartiallyAccepted, DisputeRejected, DisputePendingReview}
}

// Final 答这一走向是不是终局：接受、部分接受、拒绝是终局，不可再改；待复核不是，可再处理。没有终局结果的争议
// 还在等人核实或处置。
func (kind DisputeResolutionKind) Final() bool {
	return kind == DisputeAccepted || kind == DisputePartiallyAccepted || kind == DisputeRejected
}

func (kind DisputeResolutionKind) String() string {
	switch kind {
	case DisputeAccepted:
		return "ACCEPTED"
	case DisputePartiallyAccepted:
		return "PARTIALLY_ACCEPTED"
	case DisputeRejected:
		return "REJECTED"
	case DisputePendingReview:
		return "PENDING_REVIEW"
	default:
		return ""
	}
}

// StatementDispute 是针对已发布对账单内明确金额范围的独立异议对象（UC-SA-003
// 「费用争议」）。它只持有对账单与费用的引用——原费用和原对账单保持不变，争议锁定
// 的只是争议金额，未争议范围继续处理（AT-SA-070）。
type StatementDispute struct {
	dispute       DisputeID
	statement     StatementNumber
	charge        CustomerChargeID
	disputedMinor int64
	reason        DisputeBasisReference
	openedAt      time.Time
	resolution    DisputeResolutionKind
	resolutionRef DisputeBasisReference
	resolvedAt    time.Time
}

// OpenStatementDispute 开立争议。费用范围必须指明且在单内（整单笼统异议要求补充
// 明确范围，AT-SA-071）；争议金额不得超过该行金额。registeredAt 是这一次登记落下的时刻（编排取服务端此刻）。
func OpenStatementDispute(
	statement PublishedStatement,
	charge CustomerChargeID,
	disputedMinor int64,
	reason DisputeBasisReference,
	dispute DisputeID,
	openedAt time.Time,
	registeredAt time.Time,
) (StatementDispute, error) {
	if !statement.number.valid() || !dispute.valid() || !reason.valid() || openedAt.IsZero() || registeredAt.IsZero() {
		return StatementDispute{}, ErrInvalidDispute
	}
	// 客户提出在先、登记在后：提出时刻晚于登记时刻，说的是一件还没发生的事。不留时钟容差，同本仓别的操作者陈述的业务时刻
	// （如参与方关系的结束时刻不得晚于登记时刻）一个口径（ADR-0354 决定一）。
	if openedAt.After(registeredAt) {
		return StatementDispute{}, ErrInvalidDispute
	}
	// 争议针对的是已经发给客户的那张单：提出时刻早于发布，说的就不是这张单。
	if openedAt.Before(statement.PublishedAt()) {
		return StatementDispute{}, ErrInvalidDispute
	}
	// 按提出时刻比作废时刻：作废之前提出、作废之后才登记的，说的是当时有效的那张单，照收（ADR-0354 决定三）。
	if _, voidedAt, voided := statement.Voided(); voided && openedAt.After(voidedAt) {
		return StatementDispute{}, ErrDisputeOnVoidedStatement
	}
	line, found := statement.LineFor(charge)
	if !found {
		return StatementDispute{}, ErrInvalidDispute
	}
	if disputedMinor <= 0 || disputedMinor > line.AmountMinor {
		return StatementDispute{}, ErrInvalidDispute
	}
	return StatementDispute{
		dispute:       dispute,
		statement:     statement.number,
		charge:        charge,
		disputedMinor: disputedMinor,
		reason:        reason,
		openedAt:      openedAt.UTC(),
	}, nil
}

func (dispute StatementDispute) Dispute() DisputeID {
	return dispute.dispute
}

func (dispute StatementDispute) Statement() StatementNumber {
	return dispute.statement
}

func (dispute StatementDispute) Charge() CustomerChargeID {
	return dispute.charge
}

func (dispute StatementDispute) DisputedMinor() int64 {
	return dispute.disputedMinor
}

func (dispute StatementDispute) Reason() DisputeBasisReference {
	return dispute.reason
}

func (dispute StatementDispute) OpenedAt() time.Time {
	return dispute.openedAt
}

// Resolution 报告处理三件（走向、依据、时刻），未处理时不给出。
func (dispute StatementDispute) Resolution() (DisputeResolutionKind, DisputeBasisReference, time.Time, bool) {
	if dispute.resolvedAt.IsZero() {
		return DisputeResolutionKindInvalid, DisputeBasisReference{}, time.Time{}, false
	}
	return dispute.resolution, dispute.resolutionRef, dispute.resolvedAt, true
}

// Resolve 形成争议处理结果：接受、部分接受、拒绝或待复核，依据必备。待复核可再处理；
// 终局三格不可再改——原费用与原对账单自始至终不被本方法触碰，接受产生的只是复核
// 请求依据，调整由金额所有者另行形成（AT-SA-072/073）。
func (dispute StatementDispute) Resolve(
	kind DisputeResolutionKind,
	basis DisputeBasisReference,
	resolvedAt time.Time,
) (StatementDispute, error) {
	if !kind.valid() || !basis.valid() || resolvedAt.IsZero() || resolvedAt.Before(dispute.openedAt) {
		return StatementDispute{}, ErrInvalidDispute
	}
	if kind, _, _, resolved := dispute.Resolution(); resolved && kind.Final() {
		return StatementDispute{}, ErrDisputeResolved
	}
	resolved := dispute
	resolved.resolution = kind
	resolved.resolutionRef = basis
	resolved.resolvedAt = resolvedAt.UTC()
	return resolved, nil
}
