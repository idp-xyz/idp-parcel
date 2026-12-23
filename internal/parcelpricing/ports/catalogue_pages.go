package ports

import (
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 本文件是本上下文各列表读口的查询声明（ADR-0144 决定三、四、七；票 catalogue-read-pagination-rollout/04）：可排维与筛选维按
// 答复体的 JSON 字段名点名，查询对象由端点按它解出，各维落到哪一列、q 覆盖哪几列在 postgres 读面里。缺省序保迁移前的次序
// （spec「缺省序保今天的次序」）；决胜键是行标识、与排序同向（决定三）。
//
// /pricing-pending-series-evaluations 不在这里：它答的是按序列种类分组的计数，不是一册行，组数以种类的封闭集为界。

// EvaluationPages 是评价登记册（GET /pricing-evaluations）的声明。
//
// 答复体没有 registeredAt 一格，recordedAt 是评价落册的时刻、与登记时间同义；缺省序取它倒序，与迁移前同一口径。可排维只放
// 这一维：评价标识是不透明串，按它换序没有操作意义。status、direction、open 与 subject 放出作筛选维（决定四），只有 subject 不是闭集。q 覆盖
// 评价标识、评价对象（包裹号）、价卡编号与两条摘要。
//
// 评价按请求计量，是本上下文行数最多的一册：total 给精确值以「按租户读、租户级规模」为前提（ADR-0144 越权风险点 3），哪天
// 超出，回那份 ADR 把它改成 null。
var EvaluationPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name:        "pricing-evaluations",
	Sorts:       []cataloguepage.SortDimension{{Name: "recordedAt", Kind: cataloguepage.Instant}},
	DefaultSort: cataloguepage.Sort{Field: "recordedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "status", Vocabulary: []string{
			string(domain.EvaluationCompleted),
			string(domain.EvaluationPending),
			string(domain.EvaluationConflict),
			string(domain.EvaluationFailed),
			string(domain.EvaluationUnratable),
		}},
		{Name: "direction", Vocabulary: []string{domain.PricingDirectionSell.String(), domain.PricingDirectionBuy.String(), domain.PricingDirectionInternal.String()}},
		// subject 点名评价对象的标识，可以给几个：一张运单几件货就给几个包裹号。它是原词相等，不是 q 的包含。
		{Name: "subject"},
		// open 为真是没算成、后来也没算成的那些，口径见 EvaluationCatalogueRow.LaterCompletion。
		{Name: "open", Vocabulary: []string{"true", "false"}},
	},
})

// PriceCardPages 是价卡目录（GET /pricing-price-cards）的声明，一版一行。
//
// 缺省序照决定三取 -registeredAt，与迁移前同一口径；行标识是（方案标识、方案版本）。planId 另放作可排维：价卡是按方案看版本
// 的册（ADR-0144 越权风险点 1），按它排，同一方案的各版挨在一起。direction 是闭集，放出作筛选维（决定四）；计算目的与
// 方向首发一一对应，不另开一维。q 覆盖 planId、planVersion 与 scope。
//
// retired 是状态维：册上的一版只有「已发布 → 已退役」一次状态迁移（CONTEXT 生命周期「定价方案与价表版本」），退役是退役册上
// 这一版那一行，读面在 SQL 里由本册导出；词即答复体里 retired 那个布尔的两种写法。截止不是状态迁移（同一条），不另成一维。
// 管理台价卡页的五态（admin-web 的 priceCardStatus）是页面拿此刻对适用期与收尾各格现算的读数，不是领域状态，本册不放它——
// 这一类的取舍在 ADR-0372。
var PriceCardPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "pricing-price-cards",
	Sorts: []cataloguepage.SortDimension{
		{Name: "registeredAt", Kind: cataloguepage.Instant},
		{Name: "planId", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "registeredAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text, cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "direction", Vocabulary: []string{
			domain.PricingDirectionBuy.String(),
			domain.PricingDirectionSell.String(),
			domain.PricingDirectionInternal.String(),
		}},
		{Name: "retired", Vocabulary: cataloguepage.BooleanVocabulary()},
		// 授权规则对象页按价卡记下的引用精确列出引用它的卡。两维都是开放标识，不设词表。
		{Name: "authorizationId"},
		{Name: "authorizationVersion"},
	},
})

// ReferenceSeriesPages 是参考序列登记册（GET /pricing-reference-series）的声明，一版一行。
//
// 缺省序照决定三取 -registeredAt，与迁移前同一口径；行标识是（序列标识、序列版本）。seriesId 另放作可排维，理由同价卡的
// planId。kind 是闭集，放出作筛选维（决定四）；seriesId 也放作筛选维、不设词表——管理台从覆盖摘要「只看这一条序列」是按
// 标识精确取，q 的包含匹配会把同前缀的兄弟序列一并带进来。q 覆盖 seriesId、sourceIdentifier 与 registrant。
//
// 复核事实不进任何一维：它们是按版本从复核册连过来的计数，page 与 total 数的是版本。
var ReferenceSeriesPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "pricing-reference-series",
	Sorts: []cataloguepage.SortDimension{
		{Name: "registeredAt", Kind: cataloguepage.Instant},
		{Name: "seriesId", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "registeredAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text, cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "kind", Vocabulary: referenceSeriesKinds},
		{Name: "seriesId"},
	},
})

// ReferenceSeriesCoveragePages 是参考序列覆盖（GET /pricing-reference-series-coverage）的声明，一条序列（标识 + 种类）一行。
//
// 这一行是一条序列各版的聚合，没有登记时间一格；缺省序取 seriesId 升序，与迁移前同一口径——覆盖页是按序列找行，不按登记
// 先后。这一行不是登记表的行，行标识因此不取版本表主键去掉租户那几段（spec「行标识取登记表主键去掉租户那几段」），取聚合的
// 分组键（序列标识、种类）：版本表没有约束把一条标识钉在一个种类上（ReferenceSeriesCoverageRow 头注），同一标识两个种类各是
// 一行。kind 放出作筛选维（决定四）；q 覆盖 seriesId。page 与 total 数的是序列，不是版本。
var ReferenceSeriesCoveragePages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name:        "pricing-reference-series-coverage",
	Sorts:       []cataloguepage.SortDimension{{Name: "seriesId", Kind: cataloguepage.Text}},
	DefaultSort: cataloguepage.Sort{Field: "seriesId"},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text, cataloguepage.Text},
	Filters:     []cataloguepage.FilterDimension{{Name: "kind", Vocabulary: referenceSeriesKinds}},
})

// PriceCardDraftPages 是价卡草稿查阅（GET /pricing-price-card-draft-views）的声明，一版一行。
//
// 草稿不是价卡版本、不进登记册，没有登记时间一格；submittedAt 是这一版最近一次录入的时刻，缺省序取它倒序，与迁移前同一口径。
// 行标识是（方案标识、方案版本），答复体里它们在 plan 对象下、不是顶层字段，所以不作可排维。status 是草稿状态的闭集，放出作
// 筛选维（决定四），词表取自领域 PriceCardDraftStatus；查询意图不归 Intake（决定六），同一维可重复给、维内为或。q 覆盖
// 方案标识、方案版本与源文件名。
//
// 草稿表就地更新：`已批准`之前再录会换掉 submittedAt，翻页期间被修订的那一版跳到已翻过的那头，与新录入的同一个去向。
var PriceCardDraftPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name:        "pricing-price-card-draft-views",
	Sorts:       []cataloguepage.SortDimension{{Name: "submittedAt", Kind: cataloguepage.Instant}},
	DefaultSort: cataloguepage.Sort{Field: "submittedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text, cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "status", Vocabulary: cataloguepage.Words[domain.PriceCardDraftStatus]()},
	},
})

// referenceSeriesKinds 是序列种类的闭集，序列册与覆盖册共用。
var referenceSeriesKinds = []string{
	domain.ReferenceSeriesFuelRate.String(),
	domain.ReferenceSeriesExchangeRate.String(),
	domain.ReferenceSeriesPublishedAmount.String(),
}

// WarehousePlanPages 是运营查阅仓储计费方案列表（GET /pricing-warehouse-plan-list）的声明。
// 方案主键是（方案标识、版本），缺省按生效时刻倒序排。
var WarehousePlanPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "pricing-warehouse-plan-list",
	Sorts: []cataloguepage.SortDimension{
		{Name: "effectiveFrom", Kind: cataloguepage.Instant},
		{Name: "id", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "effectiveFrom", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text, cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "scope"},
		{Name: "currency"},
	},
})

// WarehousePlanCatalogueRow 是仓储计费方案列表的一行。
type WarehousePlanCatalogueRow struct {
	ID            string
	Version       string
	Scope         string
	Currency      string
	DeclaredValue string
	EffectiveFrom time.Time
	GroupCount    int
	RuleCount     int
}
