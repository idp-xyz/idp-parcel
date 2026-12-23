package domain

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

var (
	ErrInvalidFundsFact = errors.New("settlement accounting: invalid external funds fact")
	// ErrFundsPayerAlreadyProvided：来源已经写明付款人，更正补不进另一个（见 ExternalFundsFact.SupplyPayer）。
	ErrFundsPayerAlreadyProvided = errors.New("settlement accounting: the funds fact already names its payer")
	// ErrUnfundableFact：付款失败事实不形成收款或核销（AT-SA-111）——它是引用，不是钱。
	ErrUnfundableFact      = errors.New("settlement accounting: the funds fact cannot fund a mapping")
	ErrInvalidFundsMapping = errors.New("settlement accounting: invalid funds mapping")
	// ErrFundsOffTarget：这一种收付款到不了这一类目标——付出去的钱核不成客户欠的账，收进来的钱核不成要付的账。它是映射
	// 不成立的一种，单列出来是因为恢复动作不同：多半是种类登错了，改的是那笔收付款而不是映射。
	ErrFundsOffTarget     = fmt.Errorf("%w: the funds fact kind does not reach this target", ErrInvalidFundsMapping)
	ErrInvalidApplication = errors.New("settlement accounting: invalid settlement application")
	// ErrApplicationImbalance：分配合计必须等于本次核销使用的真实付款金额并不超过事实
	// 金额——金额严格守恒（AT-SA-106），差一分都不是「约等于」。
	ErrApplicationImbalance = errors.New("settlement accounting: allocations do not conserve the applied amount")
	// ErrCrossCurrencyApplication：付款币种与目标币种不同且无有效换算时保持待判断，
	// 不使用当前汇率（AT-SA-110）。
	ErrCrossCurrencyApplication = errors.New("settlement accounting: cross-currency application needs a conversion basis")
	ErrApplicationReversed      = errors.New("settlement accounting: the application is already reversed")
	// ErrAllocationDirection：赔付或追偿认可上的借贷方向与这笔钱的来去不合。单立一条，登记的人才知道改的是方向而不是映射。
	ErrAllocationDirection = fmt.Errorf("%w: allocation direction", ErrInvalidApplication)
	// ErrRecoveryOffAgainstCustomer：一次核销里既付客户赔付、又从中扣供应商认的追偿款。两边是两个相对方，不能相抵。
	ErrRecoveryOffAgainstCustomer = errors.New("settlement accounting: a supplier recovery cannot reduce a customer compensation")
)

// FundsFactReference 指名一条银行/支付系统拥有的外部资金事实。本上下文只引用——
// 真实到账、支付清算和银行资金事实的所有权在外部（CONTEXT）。
type FundsFactReference struct{ requiredValue }

func NewFundsFactReference(value string) (FundsFactReference, error) {
	required, err := newRequiredValue("funds fact reference", value)
	return FundsFactReference{required}, err
}

// FundsSourceRegistrationReference 指名已登记的外部事实来源。来源未经登记的事实不
// 建立本地资金引用（AT-SA-102）。
type FundsSourceRegistrationReference struct{ requiredValue }

func NewFundsSourceRegistrationReference(value string) (FundsSourceRegistrationReference, error) {
	required, err := newRequiredValue("funds source registration reference", value)
	return FundsSourceRegistrationReference{required}, err
}

// FundsPayerReference 指名来源提供的付款人——银行、支付或财务系统在事实里带来的付款方引用。
// 它是外部事实自带的一维，本上下文只在采用时保留、不判断、不推导（CONTEXT「它不修改外部资金
// 事实」）；`customs-compliance` 的税费付款核对把付款人列为「来源提供或真实程序要求的」维度，
// 而事实进产品只有本上下文采用这一口（ADR-0137 决定四），来源给了本上下文不登，下游就永远拿
// 不到。来源未提供时事实照样采用，付款人在事实上显式缺席（`ExternalFundsFact.Payer` 第二值为
// false），不用空串顶替。**不要与「付款方身份」混名**：那是实际代垫成立判断的输入（CONTEXT
// 「实际代垫成立判断」词条），是本上下文自己的概念，不是外部事实带来的这一维。
type FundsPayerReference struct{ requiredValue }

func NewFundsPayerReference(value string) (FundsPayerReference, error) {
	required, err := newRequiredValue("funds payer reference", value)
	if err != nil {
		return FundsPayerReference{}, ErrInvalidFundsFact
	}
	return FundsPayerReference{required}, nil
}

// FundsFactVersion 是外部事实引用的版本：金额被更正时保留原版本，按新有效版本重算
// （AT-SA-114）。
type FundsFactVersion struct{ requiredValue }

func NewFundsFactVersion(value string) (FundsFactVersion, error) {
	required, err := newRequiredValue("funds fact version", value)
	return FundsFactVersion{required}, err
}

// FundsFactKind 是外部资金事实的封闭集：确认到账、付款失败、资金退回、已付出。通知不在
// 其中——运营方收到付款通知但财务未确认时保持待确认，不更新已入账（AT-SA-115）。
//
// 到账与已付出分开，因为钱的方向不同：付给供应商、赔给客户的钱若只能登成到账，它就能被映射到客户账户上、记成客户的
// 入账。取值的序号进采用的载荷摘要，新格只往后加。
type FundsFactKind uint8

const (
	FundsFactKindInvalid FundsFactKind = iota
	FundsReceiptConfirmed
	FundsPaymentFailed
	FundsReturned
	// FundsPaymentConfirmed 是运营企业付出去、来源已确认的一笔：付供应商、付客户赔付、付税费。
	FundsPaymentConfirmed
)

func (kind FundsFactKind) valid() bool {
	return kind >= FundsReceiptConfirmed && kind <= FundsPaymentConfirmed
}

func (kind FundsFactKind) String() string {
	switch kind {
	case FundsReceiptConfirmed:
		return "RECEIPT_CONFIRMED"
	case FundsPaymentFailed:
		return "PAYMENT_FAILED"
	case FundsReturned:
		return "FUNDS_RETURNED"
	case FundsPaymentConfirmed:
		return "PAYMENT_CONFIRMED"
	default:
		return ""
	}
}

// ExternalFundsFactSpec 是采用一条外部资金事实引用所需的全部输入。
type ExternalFundsFactSpec struct {
	Fact   FundsFactReference
	Source FundsSourceRegistrationReference
	// Payer 可缺席：来源没提供付款人时留零值，采用不因此被拒（见 FundsPayerReference）。
	Payer       FundsPayerReference
	Kind        FundsFactKind
	Currency    CurrencyCode
	AmountMinor int64
	Version     FundsFactVersion
	OccurredAt  time.Time
}

// ExternalFundsFact 是对外部真实收付事实的只读引用（AT-SA-101：采用只形成引用和
// 待匹配入口，不直接成为已核销）。类型上没有余额或已结清字段——引用变不成钱，核销
// 是另一个显式判断。
type ExternalFundsFact struct {
	fact        FundsFactReference
	source      FundsSourceRegistrationReference
	payer       FundsPayerReference
	kind        FundsFactKind
	currency    CurrencyCode
	amountMinor int64
	version     FundsFactVersion
	occurredAt  time.Time
	corrects    FundsFactVersion
	correctedAt time.Time
}

func AdoptExternalFundsFact(spec ExternalFundsFactSpec) (ExternalFundsFact, error) {
	if !spec.Fact.valid() ||
		!spec.Source.valid() ||
		!spec.Kind.valid() ||
		!spec.Currency.valid() ||
		spec.AmountMinor <= 0 ||
		!spec.Version.valid() ||
		spec.OccurredAt.IsZero() {
		return ExternalFundsFact{}, ErrInvalidFundsFact
	}
	return ExternalFundsFact{
		fact:        spec.Fact,
		source:      spec.Source,
		payer:       spec.Payer,
		kind:        spec.Kind,
		currency:    spec.Currency,
		amountMinor: spec.AmountMinor,
		version:     spec.Version,
		occurredAt:  spec.OccurredAt.UTC(),
	}, nil
}

func (fact ExternalFundsFact) Fact() FundsFactReference {
	return fact.fact
}

func (fact ExternalFundsFact) Source() FundsSourceRegistrationReference {
	return fact.source
}

// Payer 交回来源提供的付款人；第二值为 false 即来源未提供——是事实的一个诚实状态，不是缺件。
func (fact ExternalFundsFact) Payer() (FundsPayerReference, bool) {
	if !fact.payer.valid() {
		return FundsPayerReference{}, false
	}
	return fact.payer, true
}

func (fact ExternalFundsFact) Kind() FundsFactKind {
	return fact.kind
}

func (fact ExternalFundsFact) Amount() (CurrencyCode, int64) {
	return fact.currency, fact.amountMinor
}

func (fact ExternalFundsFact) Version() FundsFactVersion {
	return fact.version
}

func (fact ExternalFundsFact) OccurredAt() time.Time {
	return fact.occurredAt
}

// Corrects 交回本版本更正的前一版本（若本版本由更正产生）。
func (fact ExternalFundsFact) Corrects() (FundsFactVersion, bool) {
	if !fact.corrects.valid() {
		return FundsFactVersion{}, false
	}
	return fact.corrects, true
}

func (fact ExternalFundsFact) CorrectedAt() (time.Time, bool) {
	if fact.correctedAt.IsZero() {
		return time.Time{}, false
	}
	return fact.correctedAt, true
}

// CorrectAmount 依据外部更正形成新版本引用：保留原版本（值语义），新版本回指前身；
// 差额与核销的重算随新有效版本另行进行（AT-SA-114）。更正时刻不得早于业务发生时刻——
// 读回门（RehydrateExternalFundsFact）与库 CHECK 都这么要求，形成门放过去的版本会在
// 落库那一步才被拒，编排就只能答`未决`而不是`未受理`。
func (fact ExternalFundsFact) CorrectAmount(
	amountMinor int64,
	version FundsFactVersion,
	correctedAt time.Time,
) (ExternalFundsFact, error) {
	if !fact.version.valid() {
		return ExternalFundsFact{}, ErrInvalidFundsFact
	}
	if amountMinor <= 0 || !version.valid() || correctedAt.IsZero() || correctedAt.Before(fact.occurredAt) {
		return ExternalFundsFact{}, ErrInvalidFundsFact
	}
	if version == fact.version {
		return ExternalFundsFact{}, ErrInvalidFundsFact
	}
	corrected := fact
	corrected.amountMinor = amountMinor
	corrected.corrects = fact.version
	corrected.version = version
	corrected.correctedAt = correctedAt.UTC()
	return corrected, nil
}

// SupplyPayer 在更正出来的那一版上补来源原先没提供的付款人。来源已经写明付款人的不改：换了付款人是另一条资金事实，不是更正。
func (fact ExternalFundsFact) SupplyPayer(payer FundsPayerReference) (ExternalFundsFact, error) {
	if !fact.corrects.valid() || !payer.valid() {
		return ExternalFundsFact{}, ErrInvalidFundsFact
	}
	if fact.payer.valid() && fact.payer != payer {
		return ExternalFundsFact{}, ErrFundsPayerAlreadyProvided
	}
	fact.payer = payer
	return fact, nil
}

// SettlementTargetKind 是资金可映射目标的封闭集：客户对账单、供应商审核应付、供应商费用贷项、应收结算账户，
// 以及 UC-SA-007 形成的两种金额本体——客户赔付与追偿认可。费用本体不在其中。映射到金额本体、核销它，都只改
// 核销状态与未分配余额，不改被指向的金额：`AT-SA-116` 要的是「形成对应应付的付款映射和核销；不改写……赔付金额」，
// `AT-SA-121` 禁的是形成或修改金额，不是映射到它。账户这一格只指名结算账户身份；是不是应收方向由映射事务去
// 账户册上核对（ADR-0182 决定一）。
//
// 取值的序号进映射与核销的载荷摘要，新格只往后加。
type SettlementTargetKind uint8

const (
	SettlementTargetKindInvalid SettlementTargetKind = iota
	TargetStatement
	TargetPayable
	TargetCreditNote
	TargetAccount
	// TargetCustomerCompensation 指名一条客户方向索赔金额：赔付义务或索赔费用退款，两者都是运营企业对客户的
	// 应付、贷记或退款义务（UC-SA-005「将客户赔付的真实付款与运营企业对客户的应付/贷记/退款义务关联」）。
	TargetCustomerCompensation
	// TargetRecoveryAcknowledgement 指名一条追偿认可金额，不指名应追偿金额：追偿到账核销的是对方认可的那部分应收。
	// 对方没认可就付了款，这笔钱停在未分配，直到 UC-SA-007 凭 visibility-exception 判定有效的对方响应形成认可金额；
	// 本格不替它推定认可。
	TargetRecoveryAcknowledgement
	// TargetCollectedPrincipal 把一条确认到账的外部资金事实整条认作代收本金：这笔钱是运营企业替客户保管的商品交易资金，
	// 不是运营企业的收款，不进任何客户应收作用域的入账余额（CONTEXT「COD 代收本金不进」）。目标就是这条事实自己，
	// 不按金额分——一条银行回款要么整条是代收本金，要么整条不是；一条回款混着服务费与本金时，要先在来源侧拆成两条事实。
	// 它只回答「这条事实属于谁」，不是核销的对象：代收本金的去向在 collection-remittance 的分户账里，结算一侧没有可核销
	// 的应收应付（ApplySettlement 拒分配到它）。与别的目标互斥由映射编排在事实锁下判（MapExternalFundsHandler.Map）。
	TargetCollectedPrincipal
)

func (kind SettlementTargetKind) valid() bool {
	return kind >= TargetStatement && kind <= TargetCollectedPrincipal
}

// IsCollectedPrincipal 说这一格是把整条事实认作代收本金，不是任何一种结算目标。
func (kind SettlementTargetKind) IsCollectedPrincipal() bool {
	return kind == TargetCollectedPrincipal
}

// PointsAtClaimAmount 说这一格指向一条金额本体：一次赔付核定，或一条追偿认可。映射指名的那一条就是映射时那一版：赔付已映射
// 或核销过就不再被改定取代，改定另记差额；认可范围更正时另立一条认可。各有各的身份，不改已有映射，也不并进它的未核销。
func (kind SettlementTargetKind) PointsAtClaimAmount() bool {
	return kind == TargetCustomerCompensation || kind == TargetRecoveryAcknowledgement
}

// CapsApplications 说核销到这一格的合计有没有上限：两格索赔金额本体，与审核应付。应付的上限是审核通过的金额，超过就是多付。
func (kind SettlementTargetKind) CapsApplications() bool {
	return kind.PointsAtClaimAmount() || kind == TargetPayable
}

func (kind SettlementTargetKind) String() string {
	switch kind {
	case TargetStatement:
		return "STATEMENT"
	case TargetPayable:
		return "PAYABLE"
	case TargetCreditNote:
		return "CREDIT_NOTE"
	case TargetAccount:
		return "ACCOUNT"
	case TargetCustomerCompensation:
		return "CUSTOMER_COMPENSATION"
	case TargetRecoveryAcknowledgement:
		return "RECOVERY_ACKNOWLEDGEMENT"
	case TargetCollectedPrincipal:
		return "COLLECTED_PRINCIPAL"
	default:
		return ""
	}
}

// SettlementTargetReference 指名映射目标的身份（单号、应付、贷项）。
type SettlementTargetReference struct{ requiredValue }

func NewSettlementTargetReference(value string) (SettlementTargetReference, error) {
	required, err := newRequiredValue("settlement target reference", value)
	return SettlementTargetReference{required}, err
}

// MappingReference 指名一条运营映射。
type MappingReference struct{ requiredValue }

func NewMappingReference(value string) (MappingReference, error) {
	required, err := newRequiredValue("mapping reference", value)
	return MappingReference{required}, err
}

// MappingBasisReference 指名映射成立的显式依据：付款指示、唯一精确匹配证据或授权
// 人工决定。金额相同、同一客户或同一时间都不单独证明映射（UC-SA-005 匹配纪律）——
// 依据必填就是这句话的形状。
type MappingBasisReference struct{ requiredValue }

func NewMappingBasisReference(value string) (MappingBasisReference, error) {
	required, err := newRequiredValue("mapping basis reference", value)
	return MappingBasisReference{required}, err
}

// FundsMapping 是外部资金事实与结算目标之间的运营映射。映射不是核销：它回答「这笔
// 钱与哪个结算身份相关」，金额分配由核销另行显式判断。
type FundsMapping struct {
	mapping    MappingReference
	fact       FundsFactReference
	targetKind SettlementTargetKind
	target     SettlementTargetReference
	basis      MappingBasisReference
	mappedAt   time.Time
}

// MapFundsToTarget 建立映射。付款失败事实不形成收款或核销（AT-SA-111）；资金退回
// 可以映射（返款核销到贷项，AT-SA-170）。
func MapFundsToTarget(
	fact ExternalFundsFact,
	mapping MappingReference,
	targetKind SettlementTargetKind,
	target SettlementTargetReference,
	basis MappingBasisReference,
	mappedAt time.Time,
) (FundsMapping, error) {
	if !fact.fact.valid() || !mapping.valid() || !targetKind.valid() || !target.valid() || mappedAt.IsZero() {
		return FundsMapping{}, ErrInvalidFundsMapping
	}
	if fact.kind == FundsPaymentFailed {
		return FundsMapping{}, ErrUnfundableFact
	}
	if !fact.kind.Reaches(targetKind) {
		return FundsMapping{}, ErrFundsOffTarget
	}
	if !basis.valid() {
		return FundsMapping{}, ErrInvalidFundsMapping
	}
	if targetKind.IsCollectedPrincipal() && !wholeReceiptSetAsidePrincipal(fact, target) {
		return FundsMapping{}, ErrInvalidFundsMapping
	}
	return FundsMapping{
		mapping:    mapping,
		fact:       fact.fact,
		targetKind: targetKind,
		target:     target,
		basis:      basis,
		mappedAt:   mappedAt.UTC(),
	}, nil
}

func (mapping FundsMapping) Mapping() MappingReference {
	return mapping.mapping
}

func (mapping FundsMapping) Fact() FundsFactReference {
	return mapping.fact
}

func (mapping FundsMapping) TargetKind() SettlementTargetKind {
	return mapping.targetKind
}

func (mapping FundsMapping) Target() SettlementTargetReference {
	return mapping.target
}

func (mapping FundsMapping) Basis() MappingBasisReference {
	return mapping.basis
}

func (mapping FundsMapping) MappedAt() time.Time {
	return mapping.mappedAt
}

// wholeReceiptSetAsidePrincipal 守认作代收本金的形：确认到账的事实，目标就是它自己。资金退回是钱离开，认作代收本金
// 就把一笔退回记成又一笔本金；目标指向别处，则这条映射说的是另一条事实的事。
func wholeReceiptSetAsidePrincipal(fact ExternalFundsFact, target SettlementTargetReference) bool {
	return fact.kind == FundsReceiptConfirmed && target.String() == fact.fact.String()
}

// AllocationDirection 是核销分配的借贷方向：指向应付/对账单的正向消耗付款，指向贷项
// 的反向加回（AT-SA-167 的带方向分配）。
type AllocationDirection uint8

const (
	AllocationDirectionInvalid AllocationDirection = iota
	AllocationDebit
	AllocationCredit
)

func (direction AllocationDirection) valid() bool {
	return direction == AllocationDebit || direction == AllocationCredit
}

func (direction AllocationDirection) String() string {
	switch direction {
	case AllocationDebit:
		return "DEBIT"
	case AllocationCredit:
		return "CREDIT"
	default:
		return ""
	}
}

// SettlementAllocation 是核销内一条带方向的金额分配。每条分配必须指名它沿用的映射
// ——核销只沿既有映射走，不凭金额巧合直接分钱。
type SettlementAllocation struct {
	Mapping     MappingReference
	TargetKind  SettlementTargetKind
	Target      SettlementTargetReference
	Direction   AllocationDirection
	AmountMinor int64
}

// ApplicationReference 指名一次核销。
type ApplicationReference struct{ requiredValue }

func NewApplicationReference(value string) (ApplicationReference, error) {
	required, err := newRequiredValue("application reference", value)
	return ApplicationReference{required}, err
}

// ApplicationBasisReference 指名核销判断的依据（付款指示、唯一匹配证据、抵销依据或
// 授权决定），以及撤销时的撤销依据。
type ApplicationBasisReference struct{ requiredValue }

func NewApplicationBasisReference(value string) (ApplicationBasisReference, error) {
	required, err := newRequiredValue("application basis reference", value)
	return ApplicationBasisReference{required}, err
}

// SettlementApplication 是把一笔真实资金显式分配到结算目标的核销判断（UC-SA-005）。
// 核销不是自动推导：分配、方向与依据都在构造期给出并守恒校验；它不改写费用、审核
// 应付、贷项或原外部事实——类型上只有引用与分配金额。
type SettlementApplication struct {
	application   ApplicationReference
	fact          FundsFactReference
	currency      CurrencyCode
	factMinor     int64
	allocations   []SettlementAllocation
	appliedMinor  int64
	basis         ApplicationBasisReference
	appliedAt     time.Time
	reversalBasis ApplicationBasisReference
	reversedAt    time.Time
}

// ApplySettlement 形成核销。每条分配必须沿一条既有映射（映射在场、目标一致、同一
// 事实）；净分配（借减贷）必须为正、等于本次使用的付款金额且不超过事实金额——部分
// 核销留下剩余未结（AT-SA-107/108），超出事实金额的分配立不成（AT-SA-109 超额保持
// 未分配）；币种不一致停在待判断（AT-SA-110）。
func ApplySettlement(
	fact ExternalFundsFact,
	mappings []FundsMapping,
	allocations []SettlementAllocation,
	application ApplicationReference,
	basis ApplicationBasisReference,
	appliedAt time.Time,
) (SettlementApplication, error) {
	if !fact.fact.valid() || !application.valid() || !basis.valid() || appliedAt.IsZero() || len(allocations) == 0 {
		return SettlementApplication{}, ErrInvalidApplication
	}
	if fact.kind == FundsPaymentFailed {
		return SettlementApplication{}, ErrUnfundableFact
	}
	mappingsByRef := make(map[MappingReference]FundsMapping, len(mappings))
	for _, mapping := range mappings {
		if mapping.fact != fact.fact {
			return SettlementApplication{}, ErrInvalidApplication
		}
		mappingsByRef[mapping.mapping] = mapping
	}
	net := int64(0)
	for _, allocation := range allocations {
		if !allocation.Mapping.valid() || !allocation.TargetKind.valid() ||
			!allocation.Target.valid() || !allocation.Direction.valid() || allocation.AmountMinor <= 0 {
			return SettlementApplication{}, ErrInvalidApplication
		}
		mapping, backed := mappingsByRef[allocation.Mapping]
		if !backed || mapping.targetKind != allocation.TargetKind || mapping.target != allocation.Target {
			// 没有映射背书的分配就是凭巧合分钱——唯一可证明范围之外保持未分配
			// （AT-SA-168）。
			return SettlementApplication{}, ErrInvalidApplication
		}
		if !fact.kind.Reaches(allocation.TargetKind) {
			return SettlementApplication{}, ErrInvalidApplication
		}
		if !claimAllocationDirected(allocation) || !fact.kind.settlesRecoveryBy(allocation) {
			return SettlementApplication{}, ErrAllocationDirection
		}
		if allocation.TargetKind.IsCollectedPrincipal() {
			// 认作代收本金的事实没有可核销的结算目标：它是受托资金，不是运营企业的应收应付。
			return SettlementApplication{}, ErrInvalidApplication
		}
		if allocation.Direction == AllocationDebit {
			net += allocation.AmountMinor
		} else {
			net -= allocation.AmountMinor
		}
	}
	if net <= 0 || net > fact.amountMinor {
		return SettlementApplication{}, ErrApplicationImbalance
	}
	if recoveryDeductedFromCustomer(allocations) {
		return SettlementApplication{}, ErrRecoveryOffAgainstCustomer
	}
	return SettlementApplication{
		application:  application,
		fact:         fact.fact,
		currency:     fact.currency,
		factMinor:    fact.amountMinor,
		allocations:  append([]SettlementAllocation(nil), allocations...),
		appliedMinor: net,
		basis:        basis,
		appliedAt:    appliedAt.UTC(),
	}, nil
}

// claimAllocationDirected 守客户赔付只收借向：这笔钱付掉一条赔付。贷向是拿赔付去抵别的账，那一条路是把赔付记进客户对账单。追偿认可
// 两个方向都有，哪个方向由收付款的种类定（settlesRecoveryBy）。
func claimAllocationDirected(allocation SettlementAllocation) bool {
	return allocation.TargetKind != TargetCustomerCompensation || allocation.Direction == AllocationDebit
}

// settlesRecoveryBy 守追偿认可的两条结法：对方把钱汇来，记借方；从付给对方的款里扣下，与那几笔应付同在一次核销里，记贷方，凭什么扣
// 写在核销依据上。
func (kind FundsFactKind) settlesRecoveryBy(allocation SettlementAllocation) bool {
	if allocation.TargetKind != TargetRecoveryAcknowledgement {
		return true
	}
	if kind == FundsPaymentConfirmed {
		return allocation.Direction == AllocationCredit
	}
	return allocation.Direction == AllocationDebit
}

// recoveryDeductedFromCustomer 说一次核销是不是拿对方认的追偿款去少付客户的赔付。两边是两个相对方，不能相抵：供应商赔不赔、赔多少，
// 都不改变该给客户的数。
func recoveryDeductedFromCustomer(allocations []SettlementAllocation) bool {
	deducted, compensated := false, false
	for _, allocation := range allocations {
		deducted = deducted || allocation.TargetKind == TargetRecoveryAcknowledgement && allocation.Direction == AllocationCredit
		compensated = compensated || allocation.TargetKind == TargetCustomerCompensation
	}
	return deducted && compensated
}

// RecoveryDeductions 交回一次核销从付款里扣下的各条追偿认可，与被它们抵的那几笔应付。没有扣的，两样都空。
func (application SettlementApplication) RecoveryDeductions() (recoveries, payables []SettlementTargetReference) {
	for _, allocation := range application.allocations {
		switch {
		case allocation.TargetKind == TargetRecoveryAcknowledgement && allocation.Direction == AllocationCredit:
			recoveries = append(recoveries, allocation.Target)
		case allocation.TargetKind == TargetPayable:
			payables = append(payables, allocation.Target)
		}
	}
	if len(recoveries) == 0 {
		return nil, nil
	}
	return distinctTargets(recoveries), distinctTargets(payables)
}

// RecoveryTargets 交回一次核销碰到的各条追偿认可，按引用排好：锁按这个顺序取。
func (application SettlementApplication) RecoveryTargets() []SettlementTargetReference {
	var targets []SettlementTargetReference
	for _, allocation := range application.allocations {
		if allocation.TargetKind == TargetRecoveryAcknowledgement {
			targets = append(targets, allocation.Target)
		}
	}
	return distinctTargets(targets)
}

func distinctTargets(targets []SettlementTargetReference) []SettlementTargetReference {
	slices.SortFunc(targets, func(left, right SettlementTargetReference) int { return strings.Compare(left.String(), right.String()) })
	return slices.Compact(targets)
}

// Reaches 说这一种收付款能不能映射、核销到这一类目标，判的是钱的方向。
//
//   - 到账：客户付来的（对账单、结算账户、代收本金）、责任方赔来的（追偿认可）、供应商退现的费用贷项；
//   - 已付出：付供应商的（审核应付，净付款时连同费用贷项与从中扣下的追偿认可）、付客户的赔付。退客户余款不在这里，那是退回；
//   - 资金退回：一笔收付退了回去，落在原来那一侧的账上。认作代收本金会把一笔退回记成又一笔本金。不落到金额本体两格：赔付付款被退回、追偿到账被退回，走的是原核销的
//     撤销（AT-SA-112、AT-SA-155），把退回映射到那条赔付、认可上，就把一笔退回记成了又一笔付款或收款；
//   - 付款失败：没有钱动过，哪里都到不了（映射与核销另以 ErrUnfundableFact 先答）。
func (kind FundsFactKind) Reaches(target SettlementTargetKind) bool {
	switch kind {
	case FundsReceiptConfirmed:
		return target != TargetPayable && target != TargetCustomerCompensation
	case FundsPaymentConfirmed:
		return target == TargetPayable || target == TargetCreditNote || target.PointsAtClaimAmount()
	case FundsReturned:
		return !target.PointsAtClaimAmount() && !target.IsCollectedPrincipal()
	default:
		return false
	}
}

// ApplySettlementInCurrency 是跨币种入口的守门面：目标币种与事实币种不同且无换算
// 依据时保持待判断（AT-SA-110）。换算依据落地前只有同币种一条路。
func ApplySettlementInCurrency(
	fact ExternalFundsFact,
	targetCurrency CurrencyCode,
	mappings []FundsMapping,
	allocations []SettlementAllocation,
	application ApplicationReference,
	basis ApplicationBasisReference,
	appliedAt time.Time,
) (SettlementApplication, error) {
	if targetCurrency != fact.currency {
		return SettlementApplication{}, ErrCrossCurrencyApplication
	}
	return ApplySettlement(fact, mappings, allocations, application, basis, appliedAt)
}

func (application SettlementApplication) Application() ApplicationReference {
	return application.application
}

func (application SettlementApplication) Fact() FundsFactReference {
	return application.fact
}

func (application SettlementApplication) Allocations() []SettlementAllocation {
	return append([]SettlementAllocation(nil), application.allocations...)
}

// AdmitWithinFact 判这一笔落下之后，事实上未撤销核销的合计会不会超过事实金额（这一笔形成时那一版，即当前有效版本）。
// ApplySettlement 只看本笔；同一笔钱换个核销引用再交一次，单笔都守恒，合计却把一笔付款当两笔用（UC-SA-005 金额
// 守恒、AT-SA-109 超额保持未分配）。alreadyAppliedMinor 是这条事实上已有的、未撤销的核销合计。
func (application SettlementApplication) AdmitWithinFact(alreadyAppliedMinor int64) error {
	if alreadyAppliedMinor < 0 || alreadyAppliedMinor+application.appliedMinor > application.factMinor {
		return ErrApplicationImbalance
	}
	return nil
}

// AppliedMinor 是本次核销使用的净金额；RemainderMinor 是事实金额减去本次核销的部分，不含同一事实上别的核销——
// 事实的累计未分配由编排按该事实全部未撤销核销另算。部分到账/超额都以剩余表达，原事实与原费用不动（AT-SA-108/109）。
func (application SettlementApplication) AppliedMinor() int64 {
	return application.appliedMinor
}

func (application SettlementApplication) RemainderMinor() int64 {
	return application.factMinor - application.appliedMinor
}

func (application SettlementApplication) Currency() CurrencyCode {
	return application.currency
}

func (application SettlementApplication) Basis() ApplicationBasisReference {
	return application.basis
}

func (application SettlementApplication) AppliedAt() time.Time {
	return application.appliedAt
}

// Reversed 报告撤销依据与时刻（若已撤销）。
func (application SettlementApplication) Reversed() (ApplicationBasisReference, time.Time, bool) {
	if application.reversedAt.IsZero() {
		return ApplicationBasisReference{}, time.Time{}, false
	}
	return application.reversalBasis, application.reversedAt, true
}

// Reverse 追加核销撤销并恢复相应未结金额（AT-SA-112/113）：原收款引用与原分配不删
// （值语义，接收者不动），撤销一次、依据必备；退回或撤销的资金事实本身由外部拥有，
// 这里只登记核销关系的失效。
func (application SettlementApplication) Reverse(
	basis ApplicationBasisReference,
	reversedAt time.Time,
) (SettlementApplication, error) {
	if !basis.valid() || reversedAt.IsZero() || reversedAt.Before(application.appliedAt) {
		return SettlementApplication{}, ErrInvalidApplication
	}
	if _, _, reversed := application.Reversed(); reversed {
		return SettlementApplication{}, ErrApplicationReversed
	}
	reversed := application
	reversed.allocations = append([]SettlementAllocation(nil), application.allocations...)
	reversed.reversalBasis = basis
	reversed.reversedAt = reversedAt.UTC()
	return reversed, nil
}
