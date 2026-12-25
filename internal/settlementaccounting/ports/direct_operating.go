package ports

import (
	"context"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// 服务形态的线上词与 party-commercial 的 LabelChannelServiceForm / NetworkServiceForm 相同。
// 结算的领域与应用不 import 那个领域包，只认这两个字面；适配器把形态册上的词原样交回来。
const (
	ServiceFormLabelChannel   = "LABEL_CHANNEL_SERVICE"
	ServiceFormNetworkService = "NETWORK_SERVICE"
)

// OperatingConversionStore 是经营核算换算册：一户一种本位币，每一种外币一条汇率参考序列。一行都没有即没登记。
type OperatingConversionStore interface {
	ListOperatingConversions(ctx context.Context, tenant domain.TenantID) ([]domain.OperatingConversion, error)
	SaveOperatingConversion(
		ctx context.Context,
		tenant domain.TenantID,
		conversion domain.OperatingConversion,
		at time.Time,
	) (CatalogueRegistrationEffect, error)
}

// OperatingRate 是一条汇率序列在某一时刻的在用取值：1 单位外币折多少本位币（十进制文本），连同所取的序列版本。
type OperatingRate struct {
	Series        string
	SeriesVersion string
	Rate          string
}

// OperatingRateView 按时刻取汇率，并答币种的最小单位位数。序列没有在用版本、在用版本在那一刻没有期次，都答没找到，不编数。
type OperatingRateView interface {
	RateAt(ctx context.Context, tenant domain.TenantID, series string, at time.Time) (OperatingRate, bool, error)
	MinorScale(currency string) (int, bool)
}

// OperatingBasisAdoptionStore 是一户一行的口径采用册。没找到就是没登记，不是两个布尔都为假。
type OperatingBasisAdoptionStore interface {
	FindOperatingBasisAdoption(ctx context.Context, tenant domain.TenantID) (domain.OperatingBasisAdoption, bool, error)
	SaveOperatingBasisAdoption(
		ctx context.Context,
		tenant domain.TenantID,
		adoption domain.OperatingBasisAdoption,
		at time.Time,
	) (CatalogueRegistrationEffect, error)
}

// DirectAmount 是一笔能进入成对的当前有效金额。它不带账期：按件的直接成本不看一笔钱落在哪一期账单上。
// At 是按本位币换算时取汇率的时刻：预估口径取业务发生的时刻（费用所依事实发生、那一段发生），已确认口径取认下的时刻
// （费用确认、应付审核通过、贷项开出）。
type DirectAmount struct {
	Source      string
	Currency    string
	AmountMinor int64
	At          time.Time
	// Conversion 只在派生编排把它折成本位币之后才有；读事实的适配器不填。
	Conversion *domain.ComponentConversion
	// Allocation 只在这一笔是从共享金额分到这一件的份额时才有；读事实的适配器不填。
	Allocation *domain.ComponentAllocation
}

// SharedSide 说一笔共享金额在哪一侧、属哪一种口径的料。
type SharedSide string

const (
	SharedEstimate     SharedSide = "ESTIMATE"
	SharedExpectedCost SharedSide = "EXPECTED_COST"
	SharedReceivable   SharedSide = "RECEIVABLE"
	SharedPayable      SharedSide = "PAYABLE"
	SharedCredit       SharedSide = "CREDIT"
)

const sharedAllocationPrefix = "SHARED/"

// SharedAllocationID 是照直接毛利的规则分摊一笔共享金额时的分摊标识：同一笔金额在哪一侧各分一次，各有各的标识。
func SharedAllocationID(side SharedSide, source string) string {
	return sharedAllocationPrefix + string(side) + "/" + source
}

// SharedSideOf 从分摊标识认出它分的是哪一侧的金额；不是照直接毛利的规则分的答空。
func SharedSideOf(allocation string) SharedSide {
	rest, shared := strings.CutPrefix(allocation, sharedAllocationPrefix)
	side, _, whole := strings.Cut(rest, "/")
	if !shared || !whole {
		return ""
	}
	return SharedSide(side)
}

// SharedAmount 是一笔指到不止这一件的金额：发生项按它发生那一刻展开集运单元之后落到多件包裹的预期成本与它的应付、贷项，
// 或按票（委托）计的客户费用。Members 是它落到的全部包裹（升序，含这一件）；UnresolvedMembers 表示展开时有实物认不出是哪件
// 包裹，份额分不准。FeeItem 是本公司费用项目，分摊规则按它找。
type SharedAmount struct {
	Side              SharedSide
	Source            string
	Currency          string
	AmountMinor       int64
	At                time.Time
	FeeItem           string
	Members           []string
	UnresolvedMembers bool
}

// AllocationWeight 是一件包裹按重分摊时的权重：客户计费评价上的计价重量，十进制文本与单位。
type AllocationWeight struct {
	Value string
	Unit  string
}

// ParcelWeightView 按包裹取按重分摊用的计价重量：预估口径读当前预估费用、已确认口径读已确认费用所依的评价。一件包裹的几笔
// 费用重量不一致、或读不到，这一件不在答复里。
type ParcelWeightView interface {
	PricedWeights(ctx context.Context, tenant domain.TenantID, parcels []string, confirmed bool) (map[string]AllocationWeight, error)
}

// SharedAllocationRule 是一个本公司费用项目上的共享金额怎么分：登记的分摊规则版本与它选用的分法。
type SharedAllocationRule struct {
	Rule domain.AllocationRuleVersionReference
	Form domain.AllocationForm
}

// SharedAllocationRuleView 按费用项目找分摊规则：费用项目没登规则、或规则版本没登分法，都答没找到（未配置），不用均摊顶上。
type SharedAllocationRuleView interface {
	SharedAllocationRule(ctx context.Context, tenant domain.TenantID, feeItem string) (SharedAllocationRule, bool, error)
}

// AllocationFeeItemRuleStore 是「费用项目用哪一版分摊规则」那本册：一户一个费用项目一行，同一格登不同版本算冲突。
type AllocationFeeItemRuleStore interface {
	SaveAllocationFeeItemRule(
		ctx context.Context,
		tenant domain.TenantID,
		feeItem string,
		rule domain.AllocationRuleVersionReference,
		at time.Time,
	) (CatalogueRegistrationEffect, error)
}

// UnitParcelsView 问一件对象在某一刻是不是集运单元；是的话，那一刻里面（逐层展开套着的袋）装着哪几件包裹。有实物认不出
// 是哪件包裹时 unresolved 为真，认得出的照样交回。
type UnitParcelsView interface {
	ParcelsInUnitAt(ctx context.Context, tenant domain.TenantID, object string, at time.Time) (unit bool, parcels []string, unresolved bool, err error)
}

// ParcelDirectFacts 是一件包裹此刻能用来选料的事实，读口不在这里重算毛利。
// ServiceForm 空即形态不可观察。Finalized 表示小包托运给它的当前终局已终局。各册的直接金额只指到这一件；Shared 是指到不止
// 这一件、要分摊才归得到它的那几笔。
// UnformedSupplierCosts 是载有它、已发起采购评价（或评价发起停着）却还没有当前预期成本的那几版有效发生项（停着、还在算）；
// UnauditedSupplierCost 表示载有它的某一版有效发生项有当前预期成本、却还没有一笔审核应付。
type ParcelDirectFacts struct {
	ServiceForm           string
	Finalized             bool
	UnformedSupplierCosts []UnformedOccurrence
	UnauditedSupplierCost bool
	// UnsettledCustomsCharges 是载着它、已经全部放行、报关费却还说不清的申报单元：不点名出来，报关费就静默当零。
	UnsettledCustomsCharges []UnsettledCustomsCharge
	Estimates               []DirectAmount
	ExpectedCosts           []DirectAmount
	Receivables             []DirectAmount
	Payables                []DirectAmount
	Credits                 []DirectAmount
	Shared                  []SharedAmount
}

// ParcelDirectFactsView 按包裹读直接成本选料要用的当前事实，并按费用、发生项、应付把触达的包裹找回来。
type ParcelDirectFactsView interface {
	LoadParcelDirectFacts(ctx context.Context, tenant domain.TenantID, parcel domain.ParcelReference) (ParcelDirectFacts, error)
	ParcelsOfCharge(ctx context.Context, tenant domain.TenantID, charge domain.CustomerChargeID) ([]domain.ParcelReference, error)
	ParcelsOfOccurrence(
		ctx context.Context,
		tenant domain.TenantID,
		occurrence domain.ChargeOccurrenceID,
		version domain.OccurrenceVersion,
	) ([]domain.ParcelReference, error)
	ParcelsOfPayable(ctx context.Context, tenant domain.TenantID, payable domain.PayableID) ([]domain.ParcelReference, error)
	// CustomerAmounts 只取直接记在这一件上的客户费用（不含按票分来的），按收入分摊时作权重。
	CustomerAmounts(ctx context.Context, tenant domain.TenantID, parcel domain.ParcelReference, confirmed bool) ([]DirectAmount, error)
}

// ParcelSegment 是一件网络服务包裹走过的一个实际履约段（经集运单元走的也算）在采购成本上走到哪一步。Commissioned、SelfPerformed 与
// Closed 是段上的：采用了委托没有、声明了本公司自营没有（自营的段没有供应商成本，直接毛利本就不含它）、关段了没有。
//
// 其余四格是这一件的，每一格为真都说缺一样：NotLeft 还没离段；CostUnformed 离了段，发生项在未形成册上还挂着；CostPending 离了段，运费
// 还没算出来；CostNotAsked 离了段，系统不会自己去算它的运费。哪一种怎么补见 application 的 segmentReason。
type ParcelSegment struct {
	Segment       string
	Commissioned  bool
	SelfPerformed bool
	Closed        bool
	NotLeft       bool
	CostUnformed  bool
	CostPending   bool
	CostNotAsked  bool
}

// ParcelSegmentsView 按包裹读它走过的各段（集运单元按进段那一刻装着哪几件展开），并按段把走过它的包裹找回来。
type ParcelSegmentsView interface {
	SegmentsOfParcel(ctx context.Context, tenant domain.TenantID, parcel domain.ParcelReference) ([]ParcelSegment, error)
	ParcelsOfSegment(ctx context.Context, tenant domain.TenantID, segment string) ([]domain.ParcelReference, error)
}

// UnformedOccurrence 是一版预期成本还没形成的发生项。Segment 是它所计的那一段：只有实际履约发生项按段计（范围就是段），
// 订舱、取消、失败尝试的发生项没有段，留空。Declaration 是报关收费发生项所计的申报单元，别的发生项留空。
type UnformedOccurrence struct {
	Occurrence  string
	Version     string
	Segment     string
	Declaration string
}

// UnsettledCustomsCharge 是一个已放行、报关费还说不清的申报单元。HandlerStated 为假即还没写由谁报关；为真即写了委托哪家，但放行
// 那一刻那家的协议算不出报关怎么收费。两种续办不同，所以分开。
type UnsettledCustomsCharge struct {
	Declaration   string
	HandlerStated bool
}

// SegmentGap 是答成本不全时点名的一段（或一项发生项）与它缺的那一样；原因词是 application.DirectOperatingReason 里段的那几个，
// 或预期成本还没形成（SUPPLIER_COST_UNFORMED）——那时 Occurrence 点名哪一项发生项，Segment 是它所计的段，没有段留空。
// 缺在报关费上时 Declaration 点名申报单元：报关收费发生项的预期成本没形成，或那一批的报关费还说不清。
type SegmentGap struct {
	Segment     string
	Reason      string
	Occurrence  string
	Declaration string
}

// DirectOperatingDispositionRecord 是一件包裹在某个已采用口径下答不出毛利的当前答案。
// 它不是经营结果快照：读口靠它把「判不出 / 成本不全 / 待判断」和「还没有结果」分开。Segments 只在缺的是某几段时才有。
type DirectOperatingDispositionRecord struct {
	Scope       string
	Basis       string
	Disposition string
	Reason      string
	Segments    []SegmentGap
	RecordedAt  time.Time
}

// DirectOperatingDispositionStore 记下答不出毛利的当前答案。Save 会撤下同一范围同一口径上
// 已经写下的经营结果，避免一份只减了部分成本、或只剩客户侧的旧快照继续被读成完整毛利。
// Clear 只撤答案，不碰刚刚派生的快照。Forget 在两侧都没有时把答案和快照都拿掉。
type DirectOperatingDispositionStore interface {
	SaveDirectOperatingDisposition(
		ctx context.Context,
		tenant domain.TenantID,
		scope string,
		basis domain.OperatingBasis,
		disposition string,
		reason string,
		segments []SegmentGap,
		at time.Time,
	) error
	ClearDirectOperatingDisposition(ctx context.Context, tenant domain.TenantID, scope string, basis domain.OperatingBasis) error
	ForgetDirectOperatingAnswer(ctx context.Context, tenant domain.TenantID, scope string, basis domain.OperatingBasis) error
}

// OperatingBasisAdoptionAnswer 是读口对「这户采用了没有」的答案。Configured 为假即册上没有这行。
type OperatingBasisAdoptionAnswer struct {
	Configured bool
	Estimated  bool
	Confirmed  bool
}

// Bases 交回采用的各口径。
func (answer OperatingBasisAdoptionAnswer) Bases() []string {
	bases := []string{}
	if answer.Estimated {
		bases = append(bases, "ESTIMATED")
	}
	if answer.Confirmed {
		bases = append(bases, "CONFIRMED")
	}
	return bases
}
