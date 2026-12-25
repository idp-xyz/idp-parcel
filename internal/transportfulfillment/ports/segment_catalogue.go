package ports

import (
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// 本文件是实际履约段这一组查阅册的声明：段、履约参与、实际承运商判断各版本、段采用委托各代。四册都挂在
// GET /transport-fulfillment-records 的 registry 选择器下，与其余各册同一套翻页、排序与筛选（ADR-0144）。
//
// 四册都只读、照实转写。段本身由控制事实成立，查阅面上没有「建段」「挪进段」这类入口——CONTEXT「段与参与」只认场外揽收、
// 实际承运商首次有效收寄与已交接三种控制事实。几个派生词（段的状况、参与的状况、承运商判断与采用的状况）在读面 SQL 里
// 按写侧同一个谓词算出，页面原样显示、不自己再推：自己推就是同一条规则的第二个口径。

// SegmentFilter 与 ObjectFilter 是这一组册子里无词表的两维：按段、按对象点名。值是原样的标识，维内为或。
const (
	SegmentFilter = "segment"
	ObjectFilter  = "object"
)

// 段的状况词。CLOSED 是已关段，运营逐段关的与按自动关段规则关的同是这一格；其余两格看段内此刻有没有在场的参与——在场的定义只在 postgres 读面
// activeParticipationPredicate 一处，与写侧结束参与、找在场段用的是同一句。AWAITING_CLOSURE 即领域关段的前置条件
// 「全部参与已结束」已经成立，页面据它摆关段动作，不另算一遍。
const (
	SegmentStandingInControl       = "IN_CONTROL"
	SegmentStandingAwaitingClosure = "AWAITING_CLOSURE"
	SegmentStandingClosed          = "CLOSED"
)

// SegmentServiceActionUndeclared 是段服务动作未声明那一格的词。领域里未声明是零值、没有词（ADR-0114 决定一「未声明也是一种
// 答案」），筛选维要能点它，所以读面把 NULL 导出成这个词；声明过的三格词取自领域 SegmentServiceAction。
const SegmentServiceActionUndeclared = "UNDECLARED"

// 实际承运商判断的状况词：段上当前一版是已识别还是待确认；NOT_FORMED 是这一段还没有任何判断版本（判断由段成立之后的编排补出，
// 中间那一刻读得到没有判断的段）。
const (
	CarrierStandingIdentified = "IDENTIFIED"
	CarrierStandingPending    = "PENDING"
	CarrierStandingNotFormed  = "NOT_FORMED"
)

// 段采用委托的状况词：最新一代采用没有被解除即 ADOPTED；最新一代自营声明没有被解除即 SELF_PERFORMED（两者互斥）；其余——从没
// 采用也没声明过、或最新一代都已解除——是 NOT_ADOPTED。没采用的段不自动形成实际履约发生项（CONTEXT「收费发生项」），这一维就是给
// 结算看「哪些段还没人认领成本」用的：自营的段有了说法（没有供应商成本），所以不落在 NOT_ADOPTED 里，上线向导按它点名的段才是
// 真缺的。
const (
	AdoptionStandingAdopted       = "ADOPTED"
	AdoptionStandingSelfPerformed = "SELF_PERFORMED"
	AdoptionStandingNotAdopted    = "NOT_ADOPTED"
)

// 段上有没有记着一次有效的离场。自动关段从最晚那次离场起算满时长，NONE 的待关段（货全部被改判失效）系统算不出几时关，只能由人关。
const (
	SegmentDepartureRecorded = "RECORDED"
	SegmentDepartureNone     = "NONE"
)

// 段上还有没有算数的货。货全部被改判失效的段没有承运过谁，不等人定是谁来运的。
const (
	SegmentGoodsPresent = "PRESENT"
	SegmentGoodsNone    = "NONE"
)

// 参与的状况词。IN_CONTROL 与段状况里的在场同一个谓词；SUPERSEDED 是被来源更正替代的旧版（ADR-0112，原行一字不动、按回指
// 派生）；VOIDED 是失效版本；ENDED 是以有效交付、下一次交接或明确终止离场。
const (
	ParticipationStateInControl  = "IN_CONTROL"
	ParticipationStateEnded      = "ENDED"
	ParticipationStateVoided     = "VOIDED"
	ParticipationStateSuperseded = "SUPERSEDED"
)

// ActualFulfillmentSegmentPages 是实际履约段册（registry=actual-fulfillment-segment）的声明。
//
// 一段一行，行标识是段号。缺省序是成立时刻倒序：成立时刻取段内最早的入场时刻，段行上的登记时刻是提交簿记。段状况放出作分面，
// 页面标题上的各状况件数就是它；服务动作、承运商判断、采用与离场四维各有封闭词表。segment 维按段号点名，单据页拿它读一段的头；object 维
// 按货点名，一段载过所给的任一件就算。
var ActualFulfillmentSegmentPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "transport-fulfillment-records/actual-fulfillment-segment",
	Sorts: []cataloguepage.SortDimension{
		{Name: "establishedAt", Kind: cataloguepage.Instant},
		{Name: "segment", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "establishedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{
			Name:       "standing",
			Vocabulary: []string{SegmentStandingInControl, SegmentStandingAwaitingClosure, SegmentStandingClosed},
			Facet:      true,
		},
		{Name: "serviceAction", Vocabulary: append(cataloguepage.Words[domain.SegmentServiceAction](), SegmentServiceActionUndeclared)},
		{Name: "carrierStanding", Vocabulary: []string{CarrierStandingIdentified, CarrierStandingPending, CarrierStandingNotFormed}},
		{Name: "adoptionStanding", Vocabulary: []string{AdoptionStandingAdopted, AdoptionStandingSelfPerformed, AdoptionStandingNotAdopted}},
		{Name: "departure", Vocabulary: []string{SegmentDepartureRecorded, SegmentDepartureNone}},
		{Name: "goods", Vocabulary: []string{SegmentGoodsPresent, SegmentGoodsNone}},
		{Name: SegmentFilter},
		{Name: ObjectFilter},
	},
	Selectors: []string{RecordsRegistrySelector},
})

// FulfillmentParticipationPages 是履约参与册（registry=fulfillment-participation）的声明。
//
// 一行一版本：来源更正长出的替代版本与被替代的旧版各占一行，链在册面上完整可见。行标识是（段，对象，入场依据）——同一对象在
// 同一段里的几版只差入场依据。缺省序是入场时刻正序：按对象读时就是这件东西一路走过的先后。segment 与 object 两维按标识点名，
// 单据页按段读、运单旅程按对象读。
var FulfillmentParticipationPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "transport-fulfillment-records/fulfillment-participation",
	Sorts: []cataloguepage.SortDimension{
		{Name: "enteredAt", Kind: cataloguepage.Instant},
		{Name: "object", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "enteredAt"},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text, cataloguepage.Text, cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{
			Name: "state",
			Vocabulary: []string{
				ParticipationStateInControl, ParticipationStateEnded, ParticipationStateVoided, ParticipationStateSuperseded,
			},
		},
		{Name: SegmentFilter},
		{Name: ObjectFilter},
	},
	Selectors: []string{RecordsRegistrySelector},
})

// ActualCarrierJudgmentPages 是实际承运商判断册（registry=actual-carrier-judgment）的声明。
//
// 一行一版本，版本只追加（CONTEXT「实际承运商」），行标识是（段，版本序号）。缺省序是形成时刻倒序：按段读时最新一版在前。
var ActualCarrierJudgmentPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "transport-fulfillment-records/actual-carrier-judgment",
	Sorts: []cataloguepage.SortDimension{
		{Name: "formedAt", Kind: cataloguepage.Instant},
		{Name: "segment", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "formedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text, cataloguepage.Integer},
	Filters: []cataloguepage.FilterDimension{
		{Name: SegmentFilter},
	},
	Selectors: []string{RecordsRegistrySelector},
})

// SegmentCommissionAdoptionPages 是段采用委托册（registry=segment-commission-adoption）的声明。
//
// 一行一代，解除挂在被解除的那一代上，行标识是（段，代）。缺省序是登记时刻倒序：按段读时最新一代在前。
var SegmentCommissionAdoptionPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "transport-fulfillment-records/segment-commission-adoption",
	Sorts: []cataloguepage.SortDimension{
		{Name: "recordedAt", Kind: cataloguepage.Instant},
		{Name: "segment", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "recordedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text, cataloguepage.Integer},
	Filters: []cataloguepage.FilterDimension{
		{Name: SegmentFilter},
	},
	Selectors: []string{RecordsRegistrySelector},
})

// ActualFulfillmentSegmentCatalogueRow 是段册上的一行。Standing、ServiceAction 是上面的状况词与服务动作词。EstablishedAt 是
// 段内全部版本里最早的入场，与写侧 segmentEstablishedAt、承运商判断第一版的业务时刻同一：成立是发生过的事，已成立的段不取消，
// 后来把那次进段更正掉或改判失效都不改它（委托采用取的开始另按 FirstEffectiveParticipation，不是这一格）。ObjectCount 只数
// 有效参与（链尾且未失效，与 FirstEffectiveParticipation 跳过的两种同一）上的对象，同一对象几版只算一件，改判失效的货不算——
// 它没走过这一段；段上的货全部失效时为 0。InControl 数此刻在场的参与。按货检索覆盖全部版本：进过又被改判失效的段查得到，
// 单据页上标着失效。
type ActualFulfillmentSegmentCatalogueRow struct {
	Segment       string
	ServiceAction string
	Standing      string
	// CarrierStanding 与 AdoptionStanding 是承运商与采用的状况（CarrierStanding*、AdoptionStanding*），与同名筛选维同一个派生；
	// 调用方照它说话，不拿 Carrier、Adoption 两格自己再推一遍。
	CarrierStanding  string
	AdoptionStanding string
	EstablishedAt    time.Time
	ObjectCount      int64
	InControl        int64
	// AwaitingClosureSince 是待关段从何时起在等人关：有效参与里最晚的一次离场。只在待关段时给出；段上没有一次有效的离场
	// （货全部被改判失效）时为 nil。
	AwaitingClosureSince *time.Time
	// ClosedAt 只在已关段时给出；ClosedBy 是作出关段决定的操作者，可缺（ADR-0303）。ClosedByRule 是系统按第几版自动关段规则关的，
	// 0 即不是；两样不会同在。
	ClosedAt     *time.Time
	ClosedBy     string
	ClosedByRule int
	RecordedAt   time.Time
	// HandedTo 是把货交进这一段的最近一次交接的接收方，照交接单原样；没有交接单声明进这一段的为空。它是单子上写的，不是实际
	// 承运商判断。
	HandedTo string
	// Carrier 是当前一版承运商判断；nil 即还没有判断。
	Carrier *SegmentCarrierHead
	// Adoption 是最新一代采用（解除了的也在，Withdrawn 为真）；nil 即从没采用过。
	Adoption *SegmentAdoptionHead
	// SelfPerformance 是最新一代自营声明（解除了的也在，Withdrawn 为真）；nil 即从没声明过。页面据它的代次解除、或接着再声明。
	SelfPerformance *SegmentSelfPerformanceHead
}

// SegmentSelfPerformanceHead 是段上最新一代自营声明：依据、声明人与登记时刻原样转写。
type SegmentSelfPerformanceHead struct {
	Generation int
	Basis      string
	DeclaredBy string
	RecordedAt time.Time
	Withdrawn  bool
}

// SegmentCarrierHead 是段上当前一版承运商判断：已识别带主体种类与主体，待确认带原因，两者互斥（库约束）。
type SegmentCarrierHead struct {
	Version       int
	SubjectKind   string
	Subject       string
	PendingReason string
	BusinessTime  time.Time
}

// SegmentAdoptionHead 是段上最新一代采用。CommissionDocumentNumber 是那份委托的单据号格（ADR-0355 决定十一），列册时只对
// 本页这几行现读；nil 即没读到。
type SegmentAdoptionHead struct {
	Generation               int
	Commission               string
	Provider                 string
	StartedAt                time.Time
	Withdrawn                bool
	CommissionDocumentNumber *domain.DocumentNumbering
}

// FulfillmentParticipationCatalogueRow 是参与册上的一版。Planned 是登记方声明的计划段引用，空即没指；Supersedes 是这一版
// 替代的那一版的入场依据，空即链首。State 是参与的状况词；ServiceAction 与 SegmentClosed 取自所在的段，运单旅程据它们分出
// 揽收、干线、派送而不必再读一次段册。
type FulfillmentParticipationCatalogueRow struct {
	Segment       string
	Object        string
	EntryKind     string
	EntryBasis    string
	EnteredAt     time.Time
	Planned       string
	EndKind       string
	EndBasis      string
	EndedAt       *time.Time
	TerminatedBy  string
	Supersedes    string
	State         string
	ServiceAction string
	SegmentClosed bool
	RecordedAt    time.Time
}

// ActualCarrierJudgmentVersionRow 是判断册上的一版：已识别带主体种类与主体，待确认带原因。
type ActualCarrierJudgmentVersionRow struct {
	Segment       string
	Version       int
	SubjectKind   string
	Subject       string
	PendingReason string
	BusinessTime  time.Time
	FormedAt      time.Time
	RecordedAt    time.Time
}

// SegmentCommissionAdoptionCatalogueRow 是采用册上的一代。Withdrawal 只在这一代已被解除时给出。
type SegmentCommissionAdoptionCatalogueRow struct {
	Segment                  string
	Generation               int
	Commission               string
	Provider                 string
	StartBasis               string
	StartedAt                time.Time
	AdoptedBy                string
	RecordedAt               time.Time
	CommissionDocumentNumber *domain.DocumentNumbering
	Withdrawal               *SegmentAdoptionWithdrawalRow
}

// SegmentAdoptionWithdrawalRow 是一次解除：谁解除的，委托的开始因此怎么变（撤回、重新派生或不变）以及变前变后的依据与时刻。
// StartAfterBasis 与 StartAfterAt 在撤回时缺席。
type SegmentAdoptionWithdrawalRow struct {
	WithdrawnBy      string
	StartChange      string
	StartBeforeBasis string
	StartBeforeAt    time.Time
	StartAfterBasis  string
	StartAfterAt     *time.Time
	RecordedAt       time.Time
}
