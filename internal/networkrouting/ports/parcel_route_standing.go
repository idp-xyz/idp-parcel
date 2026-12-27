package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// ParcelRouteStanding 是一件包裹的路线此刻落在哪一格。它由判断库、复核册、决定册与计划适用性联查得出，只是此刻的大概：
// 裁决与改路成不成立仍由各决定口在判断键锁里判。六格互斥，先看有没有等人决定的，再看手上有没有可走的计划。
type ParcelRouteStanding string

const (
	// ParcelRouteChoicePending：几条候选成本并列，等人裁走哪条，至今没有首个计划。
	ParcelRouteChoicePending ParcelRouteStanding = "CHOICE_PENDING"
	// ParcelRouteNotFormed：并列之外停住，至今没定出路线。
	ParcelRouteNotFormed ParcelRouteStanding = "NOT_FORMED"
	// ParcelRouteReroutePending：有一份没过时、还没决定的改路建议。原来的计划多半已失效，读面照样带着它。
	ParcelRouteReroutePending ParcelRouteStanding = "REROUTE_PENDING"
	// ParcelRouteNoCurrentRoute：判过了，现在没有可走的计划，也没有等人决定的建议。
	ParcelRouteNoCurrentRoute ParcelRouteStanding = "NO_CURRENT_ROUTE"
	// ParcelRoutePlanInForce：有当前有效计划。
	ParcelRoutePlanInForce ParcelRouteStanding = "PLAN_IN_FORCE"
	// ParcelRouteConcluded：不用再替它安排路线——计划已结束，或者这件包裹的本次服务已经了结（Ended 在场）。
	ParcelRouteConcluded ParcelRouteStanding = "CONCLUDED"
)

// ParcelRoutePlanSource 说一份计划是哪一步形成的。
type ParcelRoutePlanSource string

const (
	ParcelRoutePlanFromInitialRoute  ParcelRoutePlanSource = "INITIAL_ROUTE"
	ParcelRoutePlanFromReassessment  ParcelRoutePlanSource = "REASSESSMENT"
	ParcelRoutePlanFromRerouteChoice ParcelRoutePlanSource = "AUTHORIZED_REROUTE"
)

// ParcelRouteStandingPages 是「每件包裹现在走哪条路」（GET /route-parcel-standings）的声明。
//
// 缺省序是头一次判的时刻倒序：定出路线的取判断落册的时刻，没定出的取最近一次停住的时刻。行标识是判断键去掉租户后余下的各段。
// standing、recheckOpen 与两维原因答分面：notFormedReason 只在没定出的件上有值，recheckReason 取最近一次没判成、还没补上的那次复核。
// parcel、shipment、customer 点名标识，可以给几个，是原词相等不是 q 的包含——页面把运单号先认成包裹再来问。
var ParcelRouteStandingPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "route-parcel-standings",
	Sorts: []cataloguepage.SortDimension{
		{Name: "judgedAt", Kind: cataloguepage.Instant},
		{Name: "waitingSince", Kind: cataloguepage.Instant},
	},
	DefaultSort: cataloguepage.Sort{Field: "judgedAt", Descending: true},
	Identity:    judgmentKeyIdentity,
	Filters: []cataloguepage.FilterDimension{
		{Name: "standing", Facet: true, Vocabulary: []string{
			string(ParcelRouteChoicePending), string(ParcelRouteNotFormed), string(ParcelRouteReroutePending),
			string(ParcelRouteNoCurrentRoute), string(ParcelRoutePlanInForce), string(ParcelRouteConcluded),
		}},
		{Name: "notFormedReason", Facet: true, Vocabulary: notFormedListedReasons()},
		{Name: "recheckOpen", Facet: true, Vocabulary: cataloguepage.BooleanVocabulary()},
		{Name: "recheckReason", Facet: true, Vocabulary: notJudgedReasons()},
		{Name: "parcel"},
		{Name: "shipment"},
		{Name: "customer"},
	},
})

// ParcelRouteStandingRow 是一件包裹在一版受理基线、一个服务目的下的路线现状。
type ParcelRouteStandingRow struct {
	CustomerAccountID  string
	ShipmentRequestID  string
	AcceptanceBaseline string
	DeclaredParcelID   string
	ServicePurpose     string
	// ServiceProduct 是判断当时委托申报的服务产品，委托没带即空。
	ServiceProduct string
	Standing       ParcelRouteStanding
	JudgedAt       time.Time
	// WaitingSince 是这件包裹从何时起没有路：原来那份计划走不了的那一刻，一份都没走过的取停住的时刻。有路在走的没有意义，照列
	// 停住的时刻，好让整册都能按它排。
	WaitingSince time.Time

	// Candidates 是最近一次选线比了哪几条、没选的各为什么不行：有计划的取那份计划的，一份都没形成过的取停住那一刻的。结局是当时的
	// 评估，不是此刻的；没评估到候选就停住的是空。
	Candidates []RerouteSuggestionCandidateRow
	// Ended 是托运答的本次服务已经了结：办完或取消。了结排在其余各格前面，终局失效后回到原来那一格。
	Ended *ParcelServiceEndedPart
	// NotFormed 只在 ChoicePending 与 NotFormed 两格在场。
	NotFormed *ParcelRouteNotFormedPart
	// Plan 是当前有效的那份计划；没有当前有效的，是最近形成过的那一份，Applicability 说它为什么不再走。一份都没形成过即 nil。
	Plan *ParcelRoutePlanRow
	// Recheck 是最近一次没判成、之后也没有补上的复核；没有即 nil，服务了结的不再提。原来的计划不因它变。
	Recheck *ParcelRouteRecheckRow
	// Review 是最近一次判成的复核比出来有没有别的路，只在 NoCurrentRoute 一格在场；还没复核过即 nil。
	Review *ParcelRouteReviewRow
}

// ParcelServiceEndedPart 的 By 照托运发布的原词：FINAL 有当前终局，CANCELLED 取消了。
type ParcelServiceEndedPart struct {
	By string
	At time.Time
}

// ParcelRouteNotFormedPart 说一件包裹停在哪一格。各格与「没定出路线」「并列」两册同一份登记。
type ParcelRouteNotFormedPart struct {
	Reason string
	// TiedCandidates 只在并列时在场，PendingCosts 只在候选成本待判断时在场，Gaps 只在候选证据不全时在场。
	TiedCandidates []string
	PendingCosts   []CandidateLegCostPendingRow
	Gaps           []InitialRouteEvidenceGapRow
}

// ParcelRoutePlanRow 是一份计划连同它此刻的适用性。Applicability 是 domain.PlanApplicabilityState 的原词；没有离场登记的计划
// 就是当前有效的，读面照此答。
type ParcelRoutePlanRow struct {
	Version       string
	Source        ParcelRoutePlanSource
	SelectedLine  string
	Strategy      string
	EffectiveFrom time.Time
	Legs          []RoutePlanLegCatalogueRow

	// Rerouted 说这份之前还走过别的计划。复核头一次给无路可走的件定出来的那一份不算改路，Source 分不出这两种。
	Rerouted bool

	Applicability string
	LeftAt        time.Time
	LeftBasis     string
}

// ParcelRouteReviewRow 的 CandidateState 是 CandidateReviewState 的原词：没有合格的，还是比不出唯一一条。
type ParcelRouteReviewRow struct {
	CandidateState string
	ReviewedAt     time.Time
}

type ParcelRouteRecheckRow struct {
	Reason            string
	TriggerOccurredAt time.Time
	SettledAt         time.Time
}

// ParcelRouteStandingRead 是「每件包裹现在走哪条路」的列表读端口。租户在签名上；limit 非正拒；空册如实答空页。查询对象由
// ParcelRouteStandingPages 解出。计划照判断口的装载纪律整份重建后转写（ADR-0217），不从 jsonb 里抠字段。
type ParcelRouteStandingRead interface {
	ListParcelRouteStandings(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ParcelRouteStandingRow], error)
}
