package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// RedrivenByRegistration 答一格未形成能不能被一次网络定义或计价参数登记推动：能的，那两种登记信封到了就按租户把停在这
// 一格的包裹再判一次。
//
// 除成本取数侧没接之外都算：网络目录、服务区域、排序形态与比较币种是网络定义；段依据、价卡、计价区与汇率参考序列是计价
// 参数；证据不全里服务区域那一半同是网络定义，关务目录那一半推不动但再判一次无害（判不成照旧改写那一行）。并列也算：线路登了
// 新版，记着的那几条旧版就不在候选里了，不再判一次授权角色谁也选不成；价格改了可能就分出了高低。还是并列的照旧等人裁。取数侧
// 没接等部署，登记推不动它。
func (reason InitialRouteNotFormedReason) RedrivenByRegistration() bool {
	switch reason {
	case NotFormedCostSourceNotConfigured, InitialRouteNotFormedReasonInvalid:
		return false
	default:
		return reason.String() != ""
	}
}

// InitialRouteNotFormedRedriveQueue 列出本租户停在登记推得动的那几格、至今没形成初始路由的包裹，按判断键序取 after 之后的
// 一页（after 为 nil 从头取）。按键往后翻而不是每页重读队首：再判之后仍停住的那一行键不变，留在已翻过的那一段。
type InitialRouteNotFormedRedriveQueue interface {
	ListRedrivableNotFormed(
		ctx context.Context,
		tenant domain.TenantID,
		after *domain.InitialRouteJudgmentKey,
		limit int,
	) ([]InitialRouteNotFormedRecord, error)
}

// InitialRouteNotFormedPages 是「没定出路线」读面（GET /route-initial-routes-not-formed）的声明。
//
// 只列至今没形成初始路由的包裹：判成了之后登记行照留作出处，但它已经不是「没定出路线」。并列不在这里，它有自己的读面与
// 决定口。缺省序与并列读面同一口径：settledAt 是最近一次停住的时刻。reason 放出作筛选维，词表是登记推得动与推不动的各格
// 去掉并列。
var InitialRouteNotFormedPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name:        "route-initial-routes-not-formed",
	Sorts:       []cataloguepage.SortDimension{{Name: "settledAt", Kind: cataloguepage.Instant}},
	DefaultSort: cataloguepage.Sort{Field: "settledAt", Descending: true},
	Identity:    judgmentKeyIdentity,
	Filters:     []cataloguepage.FilterDimension{{Name: "reason", Vocabulary: notFormedListedReasons()}},
})

func notFormedListedReasons() []string {
	var words []string
	for reason := NotFormedEvidenceNotConfigured; reason <= NotFormedCostSourceNotConfigured; reason++ {
		if reason != NotFormedCandidatesTied {
			words = append(words, reason.String())
		}
	}
	return words
}

// InitialRouteNotFormedCatalogueRow 是「没定出路线」读面的一行：哪一票哪一件、停在哪一格、头一处缺口在哪。
type InitialRouteNotFormedCatalogueRow struct {
	CustomerAccountID  string
	ShipmentRequestID  string
	AcceptanceBaseline string
	DeclaredParcelID   string
	ServicePurpose     string
	Reason             string
	// PendingCosts 只在候选成本待判断时在场，且只有 0040 之后停住的行才有。
	PendingCosts []CandidateLegCostPendingRow
	// Gaps 只在候选证据不全时在场。
	Gaps       []InitialRouteEvidenceGapRow
	AcceptedAt time.Time
	SettledAt  time.Time
}

// CandidateLegCostPendingRow 是 CandidateLegCostPending 的读面行，各格原样。
type CandidateLegCostPendingRow struct {
	Candidate string
	Ordinal   int
	Cause     string
	Plan      string
	Issues    []string
}

// InitialRouteEvidenceGapRow 是一条证据缺口的读面行：缺什么、影响哪几条候选、什么条件再判。
type InitialRouteEvidenceGapRow struct {
	Reference    string
	Scope        string
	Affected     []string
	Reassessment string
}

// InitialRouteNotFormedCatalogueRead 是「没定出路线」的列表读端口。租户在签名上；limit 非正拒；空册如实答空页。查询对象由
// InitialRouteNotFormedPages 解出。
type InitialRouteNotFormedCatalogueRead interface {
	ListInitialRoutesNotFormed(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[InitialRouteNotFormedCatalogueRow], error)
}
