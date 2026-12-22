package domain

import (
	"errors"
	"fmt"
	"time"
)

var (
	ErrInvalidCustomerCharge = errors.New("settlement accounting: invalid customer charge")
	ErrChargeAlreadyFinal    = errors.New("settlement accounting: the charge is already confirmed")
	ErrInvalidAdjustment     = errors.New("settlement accounting: invalid charge adjustment")
	// ErrAttributionDateAlreadyFormed：归属日已经形成，不再钉第二次。
	ErrAttributionDateAlreadyFormed = errors.New("settlement accounting: the charge already has its attribution date")
)

// ChargeStage 是普通客户费用的三段封闭演进（UC-SA-002：费用可以经历预估、暂估和
// 确认）。预估与暂估不当作客户运营应收、最终应收应付或会计收入——那些结论在别的
// 对象上，这个枚举只说费用走到哪一段。
type ChargeStage uint8

const (
	ChargeStageInvalid ChargeStage = iota
	ChargeEstimated
	ChargeProvisional
	ChargeConfirmed
)

func (stage ChargeStage) String() string {
	switch stage {
	case ChargeEstimated:
		return "ESTIMATED"
	case ChargeProvisional:
		return "PROVISIONAL"
	case ChargeConfirmed:
		return "CONFIRMED"
	default:
		return ""
	}
}

// CustomerChargeID 是客户费用的标识。
type CustomerChargeID struct{ requiredValue }

func NewCustomerChargeID(value string) (CustomerChargeID, error) {
	required, err := newRequiredValue("customer charge ID", value)
	return CustomerChargeID{required}, err
}

// SellEvaluationReference 指名 parcel-pricing 的 SELL 方向 PricingEvaluation。
type SellEvaluationReference struct{ requiredValue }

func NewSellEvaluationReference(value string) (SellEvaluationReference, error) {
	required, err := newRequiredValue("sell evaluation reference", value)
	return SellEvaluationReference{required}, err
}

// ConfirmationBasisReference 指名费用类型的确认条件成立依据。
type ConfirmationBasisReference struct{ requiredValue }

func NewConfirmationBasisReference(value string) (ConfirmationBasisReference, error) {
	required, err := newRequiredValue("confirmation basis reference", value)
	return ConfirmationBasisReference{required}, err
}

// ConfirmationBasisKind 是确认依据的种类。确认条件目录按费用项目点名要哪一种，到达的另一种不顶替它。
type ConfirmationBasisKind struct{ requiredValue }

func NewConfirmationBasisKind(value string) (ConfirmationBasisKind, error) {
	required, err := newRequiredValue("confirmation basis kind", value)
	return ConfirmationBasisKind{required}, err
}

// EffectiveDeliveryFinalizedBasis 是产品内置的那一种确认依据：小包托运把这件包裹采用为终局「有效交付」。用哪种依据确认
// 哪个费用项目仍由租户在确认条件目录上登（ADR-0336 决定二）。字面与包裹计费时点`有效交付已终局`同词，指的是同一件事。
func EffectiveDeliveryFinalizedBasis() ConfirmationBasisKind {
	return ConfirmationBasisKind{requiredValue{value: "EFFECTIVE_DELIVERY_FINALIZED"}}
}

// ErrUnknownConfirmationBasisKind 说明登记口收到产品不认得的依据种类。
var ErrUnknownConfirmationBasisKind = errors.New("settlement accounting: unknown confirmation basis kind")

// ConfirmationBasisKindFromName 只认产品内置的依据种类。没有任何一路会写下别的种类，登上去的条件就永远满足不了。
// WarehouseWorkOccurredBasis 是仓储费的内置确认依据：这一版仓储作业收费发生项已经形成。
func WarehouseWorkOccurredBasis() ConfirmationBasisKind {
	return ConfirmationBasisKind{requiredValue{value: "WAREHOUSE_WORK_OCCURRED"}}
}

func ConfirmationBasisKindFromName(name string) (ConfirmationBasisKind, error) {
	for _, kind := range []ConfirmationBasisKind{EffectiveDeliveryFinalizedBasis(), WarehouseWorkOccurredBasis()} {
		if name == kind.String() {
			return kind, nil
		}
	}
	return ConfirmationBasisKind{}, fmt.Errorf("%w: %q", ErrUnknownConfirmationBasisKind, name)
}

// SettlementCounterpartyReference 指名这笔钱与谁结算。
type SettlementCounterpartyReference struct{ requiredValue }

func NewSettlementCounterpartyReference(value string) (SettlementCounterpartyReference, error) {
	required, err := newRequiredValue("settlement counterparty reference", value)
	return SettlementCounterpartyReference{required}, err
}

// ContractBasisReference 指名这笔钱依据哪份合同或责任该收付。它与
// ConfirmationBasisReference 分两格而不合用：后者是确认依据（哪份依据让它可以确认），
// 两者不同物，合用会让其中一个永远说不出口（ADR-0087 决定一）。
type ContractBasisReference struct{ requiredValue }

func NewContractBasisReference(value string) (ContractBasisReference, error) {
	required, err := newRequiredValue("contract basis reference", value)
	return ContractBasisReference{required}, err
}

// ChargingScopeReference 指名费用的主要计费范围。CONTEXT 另有硬句「每条费用明细必须
// 且只能有一个主要计费范围」，故这一格是单值不是集合。
type ChargingScopeReference struct{ requiredValue }

func NewChargingScopeReference(value string) (ChargingScopeReference, error) {
	required, err := newRequiredValue("charging scope reference", value)
	return ChargingScopeReference{required}, err
}

// SourceFactReference 指名费用的来源事实。它与 SellEvaluationReference 分两格：评价是
// 依据，来源事实是评价的输入，合用会把两者之一说没（ADR-0087 决定一）。
type SourceFactReference struct{ requiredValue }

func NewSourceFactReference(value string) (SourceFactReference, error) {
	required, err := newRequiredValue("source fact reference", value)
	return SourceFactReference{required}, err
}

// ChargeDirection 是费用的收付方向：这笔钱是应收还是应付。**不复用 AdjustmentDirection
// 的借贷二值**——那是借贷方向，与收付不是一回事，共用一个词表会让册上分不出问的是哪个
// （ADR-0087 决定一）。
type ChargeDirection uint8

const (
	ChargeDirectionInvalid ChargeDirection = iota
	ChargeReceivable
	ChargePayable
)

func (direction ChargeDirection) valid() bool {
	return direction == ChargeReceivable || direction == ChargePayable
}

func (direction ChargeDirection) String() string {
	switch direction {
	case ChargeReceivable:
		return "RECEIVABLE"
	case ChargePayable:
		return "PAYABLE"
	default:
		return ""
	}
}

// ConfirmedChargeFacts 是 CONTEXT「每条确认费用必须固定……」那句点名的七项。结算币种
// 是那句里的第八项，已由三件组成列，不重复放这里。
//
// 七项打成一个类型而不是七个参数，为的是让「同在或同缺」在类型上就成立：确认费用带
// 全套，未确认费用一项不带。留任何一格可空，等于给事后推断留一条路，而 CONTEXT 那句
// 的后半截禁的正是「通过当前组织、当前客户属性或报表筛选临时推断」。
type ConfirmedChargeFacts struct {
	ResponsibleEntity    LegalEntityReference
	Counterparty         SettlementCounterpartyReference
	Direction            ChargeDirection
	SettlementAccount    SettlementAccountID
	ContractBasis        ContractBasisReference
	PrimaryChargingScope ChargingScopeReference
	SourceFact           SourceFactReference
}

func (facts ConfirmedChargeFacts) complete() bool {
	return facts.ResponsibleEntity.valid() &&
		facts.Counterparty.valid() &&
		facts.Direction.valid() &&
		facts.SettlementAccount.valid() &&
		facts.ContractBasis.valid() &&
		facts.PrimaryChargingScope.valid() &&
		facts.SourceFact.valid()
}

// CustomerChargeSpec 是形成一笔客户费用所需的全部输入。原币金额、合同结算币金额与
// 换算依据是从它引用的那一个 SELL 评价采用来的一组（CONTEXT：每条费用分别保存原币
// 金额、合同结算币金额及换算依据），不是可各自另取的三件。
type CustomerChargeSpec struct {
	ID                 CustomerChargeID
	FeeItem            FeeItemReference
	Evaluation         SellEvaluationReference
	OriginalCurrency   CurrencyCode
	OriginalMinor      int64
	SettlementCurrency CurrencyCode
	SettlementMinor    int64
	Conversion         ConversionStepReference
	Stage              ChargeStage
	FormedAt           time.Time
	// SourceOccurredAt 是费用来源事实的发生时点，归属日形态为来源发生时取它（ADR-0269 决定三）。形成门
	// 不强求：判不出归属日不挡费用本身，是否必带由各形成编排按它手上的来源事实定。
	SourceOccurredAt time.Time
}

// CustomerCharge 是普通客户费用：预估或暂估起步，确认条件满足后定格。费用只进不退
// ——确认后的金额变化由计价纠错或商业让利这两种调整表达（AT-SA-056：只接受这两种，
// 其他类型转交唯一创建用例），不改写费用本体。
type CustomerCharge struct {
	id                 CustomerChargeID
	feeItem            FeeItemReference
	evaluation         SellEvaluationReference
	originalCurrency   CurrencyCode
	originalMinor      int64
	settlementCurrency CurrencyCode
	settlementMinor    int64
	conversion         ConversionStepReference
	stage              ChargeStage
	confirmation       ConfirmationBasisReference
	facts              ConfirmedChargeFacts
	formedAt           time.Time
	confirmedAt        time.Time
	sourceOccurredAt   time.Time
	attributionDate    AttributionDate
	attributed         bool
}

// FormCustomerCharge 形成一笔预估或暂估费用。直接以`已确认`起步不允许——确认条件
// 的满足是一次显式判断，不是初值。跨币种必备评价内换算步骤、同币种两额必须相等，
// 理由与供应商侧形成门一字不差：没有换算却造出第二个数，只可能是自行取汇率补算出来
// 的。客户费用受三件组约束由票 supplier-expected-cost-correction/04 裁定。评价合计为零
// 答 ErrZeroEvaluationTotal、不成行（ADR-0306 决定一）。
func FormCustomerCharge(spec CustomerChargeSpec) (CustomerCharge, error) {
	if !spec.ID.valid() ||
		!spec.FeeItem.valid() ||
		!spec.Evaluation.valid() ||
		!spec.OriginalCurrency.valid() ||
		spec.OriginalMinor < 0 ||
		!spec.SettlementCurrency.valid() ||
		spec.SettlementMinor < 0 ||
		spec.FormedAt.IsZero() {
		return CustomerCharge{}, ErrInvalidCustomerCharge
	}
	if spec.Stage != ChargeEstimated && spec.Stage != ChargeProvisional {
		return CustomerCharge{}, ErrInvalidCustomerCharge
	}
	if spec.OriginalCurrency != spec.SettlementCurrency && !spec.Conversion.valid() {
		return CustomerCharge{}, ErrConversionStepMissing
	}
	if spec.OriginalCurrency == spec.SettlementCurrency &&
		spec.OriginalMinor != spec.SettlementMinor {
		// 同币种两个金额不一致：没有换算却造出了第二个数。
		return CustomerCharge{}, ErrInvalidCustomerCharge
	}
	if err := zeroTotalGate(spec.OriginalMinor, spec.SettlementMinor, ErrInvalidCustomerCharge); err != nil {
		return CustomerCharge{}, err
	}
	return CustomerCharge{
		id:                 spec.ID,
		feeItem:            spec.FeeItem,
		evaluation:         spec.Evaluation,
		originalCurrency:   spec.OriginalCurrency,
		originalMinor:      spec.OriginalMinor,
		settlementCurrency: spec.SettlementCurrency,
		settlementMinor:    spec.SettlementMinor,
		conversion:         spec.Conversion,
		stage:              spec.Stage,
		formedAt:           spec.FormedAt.UTC(),
		sourceOccurredAt:   utcOrZero(spec.SourceOccurredAt),
	}, nil
}

func utcOrZero(at time.Time) time.Time {
	if at.IsZero() {
		return time.Time{}
	}
	return at.UTC()
}

func (charge CustomerCharge) ID() CustomerChargeID {
	return charge.id
}

func (charge CustomerCharge) FeeItem() FeeItemReference {
	return charge.feeItem
}

func (charge CustomerCharge) Evaluation() SellEvaluationReference {
	return charge.evaluation
}

func (charge CustomerCharge) OriginalAmount() (CurrencyCode, int64) {
	return charge.originalCurrency, charge.originalMinor
}

// SettlementAmount 是合同结算币的一对：对账单与应收派生用的是它。
func (charge CustomerCharge) SettlementAmount() (CurrencyCode, int64) {
	return charge.settlementCurrency, charge.settlementMinor
}

// Conversion 只在跨币种时给出：换算已由 parcel-pricing 在评价内完成，这里保存的是
// 换算依据，本上下文不重算也不改用其他汇率。
func (charge CustomerCharge) Conversion() (ConversionStepReference, bool) {
	return charge.conversion, charge.conversion.valid()
}

func (charge CustomerCharge) Stage() ChargeStage {
	return charge.stage
}

func (charge CustomerCharge) FormedAt() time.Time {
	return charge.formedAt
}

// Confirmation 只在已确认费用上给出。
func (charge CustomerCharge) Confirmation() (ConfirmationBasisReference, bool) {
	return charge.confirmation, charge.stage == ChargeConfirmed
}

// ConfirmedAt 只在已确认费用上给出。
func (charge CustomerCharge) ConfirmedAt() (time.Time, bool) {
	return charge.confirmedAt, charge.stage == ChargeConfirmed
}

// ConfirmedFacts 只在已确认费用上给出。
func (charge CustomerCharge) ConfirmedFacts() (ConfirmedChargeFacts, bool) {
	return charge.facts, charge.stage == ChargeConfirmed
}

// SourceOccurredAt 是来源事实的发生时点；形成时没带上就没有。
func (charge CustomerCharge) SourceOccurredAt() (time.Time, bool) {
	return charge.sourceOccurredAt, !charge.sourceOccurredAt.IsZero()
}

// AttributionDate 只在已形成归属日的已确认费用上给出。
func (charge CustomerCharge) AttributionDate() (AttributionDate, bool) {
	return charge.attributionDate, charge.attributed
}

// WithAttributionDate 给已确认费用钉上归属日。只钉一次：归属日一经形成不变，对账安排换版也不回改它
// （ADR-0269 决定一、决定三）；第二次钉同一天也拒，免得调用方把「已形成」读成「刚判出」。
func (charge CustomerCharge) WithAttributionDate(date AttributionDate) (CustomerCharge, error) {
	if charge.stage != ChargeConfirmed || !date.Valid() {
		return CustomerCharge{}, ErrInvalidCustomerCharge
	}
	if charge.attributed {
		return CustomerCharge{}, ErrAttributionDateAlreadyFormed
	}
	attributed := charge
	attributed.attributionDate = date
	attributed.attributed = true
	return attributed, nil
}

// Confirm 在确认条件满足时定格费用（UC-SA-002 结果契约「费用已确认」）。确认依据
// 必备——没有依据的确认与预估阶段的静默转正分不开；已确认不再确认第二次；确认不
// 改金额，金额变化走调整。
//
// 七项事实与确认同一步钉上，缺一项即不成立：CONTEXT 要求确认费用「固定」它们，而分
// 两步（先确认、后补事实）会开出一个七项为空的已确认态，那正是要禁的（ADR-0087 决定一）。
func (charge CustomerCharge) Confirm(
	facts ConfirmedChargeFacts,
	basis ConfirmationBasisReference,
	at time.Time,
) (CustomerCharge, error) {
	if charge.stage == ChargeConfirmed {
		return CustomerCharge{}, ErrChargeAlreadyFinal
	}
	if !facts.complete() || !basis.valid() || at.IsZero() || at.Before(charge.formedAt) {
		return CustomerCharge{}, ErrInvalidCustomerCharge
	}
	confirmed := charge
	confirmed.stage = ChargeConfirmed
	confirmed.confirmation = basis
	confirmed.facts = facts
	confirmed.confirmedAt = at.UTC()
	return confirmed, nil
}

// AdjustmentKind 是普通客户费用调整的封闭集合（UC-SA-002 硬句：本用例只对普通费用
// 形成计价纠错、商业让利与按终局计收三种调整，末一种只由系统按登记的比例记；赔付、索赔退款、追偿与供应商贷项各归其唯一创建用例，
// 在这里没有格——AT-SA-056 的「拒绝无语义调整」靠这个封闭集合落地）。
type AdjustmentKind uint8

const (
	AdjustmentKindInvalid AdjustmentKind = iota
	PricingCorrection
	CommercialConcession
	// FinalOutcomeRateAdjustment 把已确认费用调到它当前终局该收的那几成：退运、终止、丢失按租户登的比例，签收撤销退到零。
	FinalOutcomeRateAdjustment
)

func (kind AdjustmentKind) valid() bool {
	return kind == PricingCorrection || kind == CommercialConcession || kind == FinalOutcomeRateAdjustment
}

func (kind AdjustmentKind) String() string {
	switch kind {
	case PricingCorrection:
		return "PRICING_CORRECTION"
	case CommercialConcession:
		return "COMMERCIAL_CONCESSION"
	case FinalOutcomeRateAdjustment:
		return "FINAL_OUTCOME_RATE"
	default:
		return ""
	}
}

// AdjustmentDirection 是调整的借/贷方向。
type AdjustmentDirection uint8

const (
	AdjustmentDirectionInvalid AdjustmentDirection = iota
	AdjustmentDebit
	AdjustmentCredit
)

func (direction AdjustmentDirection) valid() bool {
	return direction == AdjustmentDebit || direction == AdjustmentCredit
}

func (direction AdjustmentDirection) String() string {
	switch direction {
	case AdjustmentDebit:
		return "DEBIT"
	case AdjustmentCredit:
		return "CREDIT"
	default:
		return ""
	}
}

// Signed 把一笔调整的金额折成对费用金额的增减：借项加、贷项减。
func (direction AdjustmentDirection) Signed(minor int64) int64 {
	if direction == AdjustmentCredit {
		return -minor
	}
	return minor
}

// CommercialAuthorizationReference 指名让利所依据的有效商业授权。纠错与让利的依据
// 分两格而不共用一格：两者语义不同（一个指评价、一个指授权），Kind 之外得有第二个
// 维分辨那个字符串指的是什么——与 CustomerCharge 把 evaluation 与 confirmation 分开
// 建同一条理由（票 supplier-expected-cost-correction/05 第三问裁定）。
type CommercialAuthorizationReference struct{ requiredValue }

func NewCommercialAuthorizationReference(value string) (CommercialAuthorizationReference, error) {
	required, err := newRequiredValue("commercial authorization reference", value)
	return CommercialAuthorizationReference{required}, err
}

// ChargeAdjustmentID 是调整的标识。
type ChargeAdjustmentID struct{ requiredValue }

func NewChargeAdjustmentID(value string) (ChargeAdjustmentID, error) {
	required, err := newRequiredValue("charge adjustment ID", value)
	return ChargeAdjustmentID{required}, err
}

// ChargeAdjustmentSpec 是形成一笔费用调整所需的全部输入。原币金额、结算币金额与
// 换算依据是同源一组（SA CONTEXT：费用调整同受三件组约束）：计价纠错类整组出自它
// 引用的那一个新 SELL 评价；商业让利类的金额与币种出自有效商业授权，授权以非结算币
// 表达让利时换算依据必须随授权内容一并给出——两类都不自行取汇率补算。
type ChargeAdjustmentSpec struct {
	ID                 ChargeAdjustmentID
	Charge             CustomerChargeID
	Kind               AdjustmentKind
	Direction          AdjustmentDirection
	Evaluation         SellEvaluationReference
	Authorization      CommercialAuthorizationReference
	FinalOutcome       FinalOutcomeStanding
	OriginalCurrency   CurrencyCode
	OriginalMinor      int64
	SettlementCurrency CurrencyCode
	SettlementMinor    int64
	Conversion         ConversionStepReference
	FormedAt           time.Time
}

// ChargeAdjustment 是对既有普通客户费用的追加调整：原费用不改写、已发布对账单不
// 改写——调整是新对象带方向，纳入后续账期由 UC-SA-003 处理（AT-SA-055）。金额与
// 费用本体同构地带三件组：同一条链上费用能表达的跨币种，它的调整必须也能表达，
// 否则纠错这一步自己破坏审计链（票 supplier-expected-cost-correction/05 第一问裁定）。
type ChargeAdjustment struct {
	id                 ChargeAdjustmentID
	charge             CustomerChargeID
	kind               AdjustmentKind
	direction          AdjustmentDirection
	evaluation         SellEvaluationReference
	authorization      CommercialAuthorizationReference
	finalOutcome       FinalOutcomeStanding
	originalCurrency   CurrencyCode
	originalMinor      int64
	settlementCurrency CurrencyCode
	settlementMinor    int64
	conversion         ConversionStepReference
	formedAt           time.Time
}

// FormChargeAdjustment 形成一笔调整。种类封闭、方向必备——「人工提交『冲销』
// 但未说明语义」在种类这一格就被拒（AT-SA-056）。依据按种类各占一格且有此无彼：
// 纠错必挂新评价、让利必挂商业授权，填错格与两格齐填同样拒收。跨币种必备换算依据、
// 同币种两额必须相等，两道门与 FormCustomerCharge 一字不差。
func FormChargeAdjustment(spec ChargeAdjustmentSpec) (ChargeAdjustment, error) {
	if !spec.ID.valid() ||
		!spec.Charge.valid() ||
		!spec.Kind.valid() ||
		!spec.Direction.valid() ||
		!spec.OriginalCurrency.valid() ||
		spec.OriginalMinor <= 0 ||
		!spec.SettlementCurrency.valid() ||
		spec.SettlementMinor <= 0 ||
		spec.FormedAt.IsZero() {
		return ChargeAdjustment{}, ErrInvalidAdjustment
	}
	switch spec.Kind {
	case PricingCorrection:
		if !spec.Evaluation.valid() || spec.Authorization.valid() || spec.FinalOutcome.Basis.valid() {
			return ChargeAdjustment{}, ErrInvalidAdjustment
		}
	case CommercialConcession:
		if !spec.Authorization.valid() || spec.Evaluation.valid() || spec.FinalOutcome.Basis.valid() {
			return ChargeAdjustment{}, ErrInvalidAdjustment
		}
	case FinalOutcomeRateAdjustment:
		if !spec.FinalOutcome.Basis.valid() || spec.FinalOutcome.RateBps < 0 || spec.Evaluation.valid() || spec.Authorization.valid() {
			return ChargeAdjustment{}, ErrInvalidAdjustment
		}
	}
	if spec.OriginalCurrency != spec.SettlementCurrency && !spec.Conversion.valid() {
		return ChargeAdjustment{}, ErrConversionStepMissing
	}
	if spec.OriginalCurrency == spec.SettlementCurrency &&
		spec.OriginalMinor != spec.SettlementMinor {
		// 同币种两个金额不一致：没有换算却造出了第二个数。
		return ChargeAdjustment{}, ErrInvalidAdjustment
	}
	return ChargeAdjustment{
		id:                 spec.ID,
		charge:             spec.Charge,
		kind:               spec.Kind,
		direction:          spec.Direction,
		evaluation:         spec.Evaluation,
		authorization:      spec.Authorization,
		finalOutcome:       spec.FinalOutcome,
		originalCurrency:   spec.OriginalCurrency,
		originalMinor:      spec.OriginalMinor,
		settlementCurrency: spec.SettlementCurrency,
		settlementMinor:    spec.SettlementMinor,
		conversion:         spec.Conversion,
		formedAt:           spec.FormedAt.UTC(),
	}, nil
}

func (adjustment ChargeAdjustment) ID() ChargeAdjustmentID {
	return adjustment.id
}

func (adjustment ChargeAdjustment) Charge() CustomerChargeID {
	return adjustment.charge
}

func (adjustment ChargeAdjustment) Kind() AdjustmentKind {
	return adjustment.kind
}

func (adjustment ChargeAdjustment) Direction() AdjustmentDirection {
	return adjustment.direction
}

// Evaluation 只在计价纠错类上给出：三件组从这一个评价采用。
func (adjustment ChargeAdjustment) Evaluation() (SellEvaluationReference, bool) {
	return adjustment.evaluation, adjustment.kind == PricingCorrection
}

// Authorization 只在商业让利类上给出。
func (adjustment ChargeAdjustment) Authorization() (CommercialAuthorizationReference, bool) {
	return adjustment.authorization, adjustment.kind == CommercialConcession
}

// FinalOutcome 只在按终局计收类上给出：据哪份终局、按几成。
func (adjustment ChargeAdjustment) FinalOutcome() (FinalOutcomeStanding, bool) {
	return adjustment.finalOutcome, adjustment.kind == FinalOutcomeRateAdjustment
}

func (adjustment ChargeAdjustment) OriginalAmount() (CurrencyCode, int64) {
	return adjustment.originalCurrency, adjustment.originalMinor
}

// SettlementAmount 是合同结算币的一对：对账单立单币核对与快照行用的是它。这个身份
// 原先只活在 CutStatementDraft 的比对里，现在类型自己说得出（票 05 第四问裁定）。
func (adjustment ChargeAdjustment) SettlementAmount() (CurrencyCode, int64) {
	return adjustment.settlementCurrency, adjustment.settlementMinor
}

// Conversion 只在跨币种时给出：纠错的换算在评价内完成、让利的随授权内容给出，本
// 上下文不重算也不改用其他汇率。
func (adjustment ChargeAdjustment) Conversion() (ConversionStepReference, bool) {
	return adjustment.conversion, adjustment.conversion.valid()
}

// FormedAt 是调整形成的时点。调整册按它排序——同一笔费用上的多次调整是追加序列，
// 顺序属调整本身，不由登记先后决定（ADR-0087 决定二）。
func (adjustment ChargeAdjustment) FormedAt() time.Time {
	return adjustment.formedAt
}
