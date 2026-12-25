package settlementhttp

import (
	"context"
	"net/http"
	"net/url"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// OperatingCatalogueReader 是本端点消费的读口：经营结果快照册与成本分摊册两本册子
// 的列表读面。
type OperatingCatalogueReader interface {
	ListOperatingParcels(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.OperatingParcelRow], error)
	ListCostAllocations(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.CostAllocationCatalogueRow], error)
	OperatingBasisAdoption(ctx context.Context, tenant domain.TenantID) (ports.OperatingBasisAdoptionAnswer, error)
	PendingDirectOperatingRederive(ctx context.Context, tenant domain.TenantID) (ports.DirectOperatingRederiveStanding, bool, error)
}

// 编译期锁缝：读口形状与端口保持一致——本端点不新造查询语义。
var _ OperatingCatalogueReader = ports.OperatingCatalogueRead(nil)

const (
	outcomeOperatingResultsListed     = "OPERATING_RESULTS_LISTED"
	outcomeOperatingBasisUnconfigured = "OPERATING_BASIS_UNCONFIGURED"
	outcomeCostAllocationsListed      = "COST_ALLOCATIONS_LISTED"
)

const (
	registryOperatingResult = "operating-result"
	registryCostAllocation  = "cost-allocation"
)

// NewQuerySettlementOperatingResultsEndpoint 交回经营核算页两本册子的 HTTP 入口
// （GET /settlement-operating-results，票 admin-skeleton-closure-batch/04）。
//
// 两册同属 UC-SA-006（分摊与指标由同一个用例形成、经同一个 OperatingIntent 交下游），
// 因此同页上列；分摊只改变经营归因、不转移原债权债务责任，故它不出现在费用页。
//
// **本端点不下推口径参数，也不代算任何指标**：毛利只能派生不能直接修改，派生它的门
// 在写口（重建时复验组成与毛利是否相符）；读口再算一遍就成了第二处定义，且两处一旦
// 不一致，页面上看到的会是读口那个没人验过的数。空册就是空册——经营口径的数字造不得
// （见 spec 事实基线）。翻页、排序与 q 由端点按各册的声明（ports.OperatingParcelPages、
// ports.CostAllocationPages）解码（ADR-0144 决定六）；按 registry 分派与解码都排在 Intake 之后
// （catalogue-read-pagination-rollout spec「端点先 Intake、后解码查询参数」）。经营结果册的各筛选维只挑出册上已有的包裹，
// 不是让读口按某个口径重算。
func NewQuerySettlementOperatingResultsEndpoint(
	intake CatalogueQueryIntake,
	reader OperatingCatalogueReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		tenant := query.Scope.Tenant()
		values, err := cataloguepage.ParseQuery(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}

		switch values.Get("registry") {
		case registryOperatingResult:
			serveOperatingResults(response, request, values, reader, tenant, query.Scope.Customers(), query.Limit)
		case registryCostAllocation:
			serveCostAllocations(response, request, values, reader, tenant, query.Scope.Customers(), query.Limit)
		default:
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
		}
	})
}

func serveOperatingResults(
	response http.ResponseWriter,
	request *http.Request,
	values url.Values,
	reader OperatingCatalogueReader,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	limit int,
) {
	pageQuery, err := ports.OperatingParcelPages.Decode(values)
	if err != nil {
		writePageQueryProblem(response, err)
		return
	}
	if pageQuery.PageSize > 0 {
		limit = pageQuery.PageSize
	}
	adoption, err := reader.OperatingBasisAdoption(request.Context(), tenant)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	if !adoption.Configured {
		// 没登记采用不是空册。空的 parcels 只在已经采用、还没有哪一件算过时才是那句话。
		writeJSON(response, http.StatusOK, operatingResultListResponse{
			Outcome: outcomeOperatingBasisUnconfigured,
			Parcels: []operatingParcelBody{},
			Page:    cataloguepage.Page{},
		})
		return
	}
	page, err := reader.ListOperatingParcels(request.Context(), tenant, visible, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	var rederive *directOperatingRederiveBody
	standing, pending, err := reader.PendingDirectOperatingRederive(request.Context(), tenant)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	if pending {
		rederive = &directOperatingRederiveBody{RequestedAt: rfc3339(standing.RequestedAt), Rederived: standing.Rederived}
	}
	parcels := make([]operatingParcelBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		parcels = append(parcels, operatingParcelBody{
			Scope: row.Scope, RecordedAt: rfc3339(row.RecordedAt), Progress: string(row.Progress),
			Results: operatingResultBodies(row.Results, visible), Dispositions: directDispositionBodies(row.Dispositions),
		})
	}
	writeJSON(response, http.StatusOK, operatingResultListResponse{
		Outcome:  outcomeOperatingResultsListed,
		Bases:    adoption.Bases(),
		Parcels:  parcels,
		Rederive: rederive,
		Page:     page.Page(limit),
		Facets:   page.Facets,
	})
}

func operatingResultBodies(rows []ports.OperatingResultCatalogueRow, visible domain.CustomerVisibility) []operatingResultBody {
	bodies := make([]operatingResultBody, 0, len(rows))
	for _, row := range rows {
		components := make([]operatingComponentBody, 0, len(row.Components))
		for _, component := range row.Components {
			body := operatingComponentBody{
				Source:      component.Source,
				Role:        component.Role,
				Effect:      component.Effect,
				Amount:      minorAmount(component.AmountMinor),
				Supplier:    component.Supplier,
				FeeItem:     component.FeeItem,
				Segment:     component.Segment,
				Declaration: component.Declaration,
			}
			if conversion := component.Conversion; conversion != nil {
				body.Conversion = &operatingConversionBody{
					OriginalCurrency: conversion.OriginalCurrency, OriginalAmount: minorAmount(conversion.OriginalMinor),
					Series: conversion.Series, SeriesVersion: conversion.SeriesVersion, Rate: conversion.Rate, At: rfc3339(conversion.At),
				}
			}
			if allocation := component.Allocation; allocation != nil {
				body.Allocation = &operatingAllocationBody{
					Allocation: allocation.Allocation, AllocationVersion: allocation.AllocationVersion,
					SourceAmount: minorAmount(allocation.SourceMinor), Currency: allocation.Currency,
					Rule: allocation.Rule, Form: allocation.Form,
					Weight: allocation.Weight, TotalWeight: allocation.TotalWeight, Unit: allocation.Unit,
				}
				// 按收入分摊时权重之和是同摊各件的客户费用合计，减去本件就是别家的；来源金额配上本件份额也推得出，两格都不给。
				if allocation.Form == domain.AllocationByRevenue.String() && !visible.All() {
					body.Allocation.SourceAmount, body.Allocation.TotalWeight = "", ""
				}
			}
			components = append(components, body)
		}
		bodies = append(bodies, operatingResultBody{
			Scope:      row.Scope,
			Period:     row.Period,
			Basis:      row.Basis,
			Currency:   row.Currency,
			Margin:     minorAmount(row.MarginMinor),
			Version:    row.Version,
			AsOf:       rfc3339(row.AsOf),
			Corrects:   row.Corrects,
			RecordedAt: rfc3339(row.RecordedAt),
			Components: components,
		})
	}
	return bodies
}

func directDispositionBodies(rows []ports.DirectOperatingDispositionRecord) []directOperatingDispositionBody {
	bodies := make([]directOperatingDispositionBody, 0, len(rows))
	for _, row := range rows {
		var segments []segmentGapBody
		for _, gap := range row.Segments {
			segments = append(segments, segmentGapBody{Segment: gap.Segment, Reason: gap.Reason, Occurrence: gap.Occurrence, Declaration: gap.Declaration})
		}
		bodies = append(bodies, directOperatingDispositionBody{
			Scope:       row.Scope,
			Basis:       row.Basis,
			Disposition: row.Disposition,
			Reason:      row.Reason,
			Segments:    segments,
			RecordedAt:  rfc3339(row.RecordedAt),
		})
	}
	return bodies
}

func serveCostAllocations(
	response http.ResponseWriter,
	request *http.Request,
	values url.Values,
	reader OperatingCatalogueReader,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	limit int,
) {
	pageQuery, err := ports.CostAllocationPages.Decode(values)
	if err != nil {
		writePageQueryProblem(response, err)
		return
	}
	if pageQuery.PageSize > 0 {
		limit = pageQuery.PageSize
	}
	page, err := reader.ListCostAllocations(request.Context(), tenant, visible, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]costAllocationBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		portions := make([]allocationPortionBody, 0, len(row.Portions))
		for _, portion := range row.Portions {
			portions = append(portions, allocationPortionBody{
				Target: portion.Target,
				Amount: minorAmount(portion.AmountMinor),
			})
		}
		bodies = append(bodies, costAllocationBody{
			Allocation:        row.Allocation,
			Source:            row.Source,
			Side:              string(row.Side),
			Supplier:          row.Supplier,
			FeeItem:           row.FeeItem,
			Segment:           row.Segment,
			Declaration:       row.Declaration,
			SourceAmount:      minorAmount(row.SourceMinor),
			Currency:          row.Currency,
			Rule:              row.Rule,
			UnallocatedAmount: minorAmount(row.UnallocatedMinor),
			Version:           row.Version,
			AllocatedAt:       rfc3339(row.AllocatedAt),
			Corrects:          row.Corrects,
			RecordedAt:        rfc3339(row.RecordedAt),
			Portions:          portions,
		})
	}
	writeJSON(response, http.StatusOK, costAllocationListResponse{
		Outcome:     outcomeCostAllocationsListed,
		Allocations: bodies,
		Page:        page.Page(limit),
		Facets:      page.Facets,
	})
}

type operatingResultListResponse struct {
	Outcome string `json:"outcome"`
	// Bases 是这户采用的各口径。一件包裹在其中哪一口上两个数组里都没有，是那一口两侧都还没有事实，不是没采用。
	Bases   []string              `json:"bases,omitempty"`
	Parcels []operatingParcelBody `json:"parcels"`
	// Rederive 只在这户有还没走完的重算请求时在场：册上的毛利与答案可能还有一部分是旧口径。
	Rederive *directOperatingRederiveBody `json:"rederive,omitempty"`
	Page     cataloguepage.Page           `json:"page"`
	// Facets 给出走到哪一步（progress）、有没有亏的（loss）、缺哪几样（reason）各有几件。
	Facets cataloguepage.Facets `json:"facets,omitempty"`
}

// operatingParcelBody 是一件包裹：已经派生的各口径毛利，与答不出的各口径当前答案。两个数组都可以为空，不会都空。
type operatingParcelBody struct {
	Scope string `json:"scope"`
	// RecordedAt 是这件包裹各口径里最近写下的一刻。
	RecordedAt string `json:"recordedAt"`
	// Progress 是 ports.OperatingParcelProgress 的词。
	Progress     string                           `json:"progress"`
	Results      []operatingResultBody            `json:"results"`
	Dispositions []directOperatingDispositionBody `json:"dispositions"`
}

// directOperatingRederiveBody 是还没走完的那份重算请求：何时记下（再登一次会重置），本次已重算几件。读口不估还剩几件——
// 剩多少要把整户的存量数一遍，那正是分批推进要避免的。
type directOperatingRederiveBody struct {
	RequestedAt string `json:"requestedAt"`
	Rederived   int    `json:"rederived"`
}

// directOperatingDispositionBody 是答不出毛利的当前答案。它不带 margin：缺一侧、成本不全或待判断
// 都不是把缺的那侧当零之后算出的数。
type directOperatingDispositionBody struct {
	Scope       string `json:"scope"`
	Basis       string `json:"basis"`
	Disposition string `json:"disposition"`
	// Reason 说为什么答不出，封闭几个词（见 application.DirectOperatingReason）；这一列加上之前写下的答案为空。
	Reason string `json:"reason,omitempty"`
	// Segments 点名到不了成本的那几段与各缺哪一样（SEGMENT_ 开头的原因词），或预期成本还没形成的那几项发生项；只在缺的是这两样时才有。
	Segments   []segmentGapBody `json:"segments,omitempty"`
	RecordedAt string           `json:"recordedAt"`
}

// segmentGapBody 是答成本不全时点名的一段。
type segmentGapBody struct {
	Segment string `json:"segment"`
	Reason  string `json:"reason"`
	// Occurrence 只在原因是预期成本还没形成时有：停着的那一项发生项。Segment 那时是它所计的段，没有段为空串。
	Occurrence string `json:"occurrence,omitempty"`
	// Declaration 只在缺的是报关费时有：哪一个报关批次（申报单元）。
	Declaration string `json:"declaration,omitempty"`
}

// operatingResultBody 逐字段透出一份经营结果快照：口径三件（分析范围、账期、基准）、
// 币种、组成、毛利、计算版本与截至时点。
//
// margin 照库上那一列透出，不重算（理由见构造函数）。负毛利即经营损失，不另立一键
// ——同一个数按正负分两键会让「零」落进两键都不占的缝里。
type operatingResultBody struct {
	Scope      string                   `json:"scope"`
	Period     string                   `json:"period"`
	Basis      string                   `json:"basis"`
	Currency   string                   `json:"currency"`
	Margin     string                   `json:"margin"`
	Version    string                   `json:"version"`
	AsOf       string                   `json:"asOf"`
	Corrects   string                   `json:"corrects,omitempty"`
	RecordedAt string                   `json:"recordedAt"`
	Components []operatingComponentBody `json:"components"`
}

// operatingComponentBody 逐字段透出一个组成项：来源金额身份、在本口径下的角色、对指标
// 的封闭二向（INCREASES / DECREASES）与金额。
//
// 组成逐项透出而不只给毛利：CONTEXT 硬要求审核应付与供应商费用贷项按各自借贷方向
// 分别计入一次，「当前有效审核应付」不得被解释为已经静默净含贷项——净额把这条要求
// 抹掉之后，页面上再也看不出它有没有被遵守。
//
// role 随 ADR-0087 决定三透出，是册上原样不是本端点判出来的。本端点也不按角色合计成
// 「客户侧采用／供应商侧采用／其中审核应付／其中贷项」四栏：页面按角色分组就能得到，
// 端点多算一层就多一处定义。
type operatingComponentBody struct {
	Source     string                   `json:"source"`
	Role       string                   `json:"role"`
	Effect     string                   `json:"effect"`
	Amount     string                   `json:"amount"`
	Conversion *operatingConversionBody `json:"conversion,omitempty"`
	Allocation *operatingAllocationBody `json:"allocation,omitempty"`
	// 认这一项用的：供应商参与方、费用项目、计的段或报关批次。读口对着来源查回，查不到的整键缺席。
	Supplier    string `json:"supplier,omitempty"`
	FeeItem     string `json:"feeItem,omitempty"`
	Segment     string `json:"segment,omitempty"`
	Declaration string `json:"declaration,omitempty"`
}

// operatingAllocationBody 透出从共享金额分来的那一项：分摊结果与版本、来源金额（最小单位，原币）、规则版本与分法、这一件的
// 权重与全体权重之和；按重时另带重量单位，按收入时带币种。按收入分摊而看的人看不全客户时，来源金额与权重之和缺席。
type operatingAllocationBody struct {
	Allocation        string `json:"allocation"`
	AllocationVersion string `json:"allocationVersion"`
	SourceAmount      string `json:"sourceAmount,omitempty"`
	Currency          string `json:"currency"`
	Rule              string `json:"rule"`
	Form              string `json:"form"`
	Weight            string `json:"weight"`
	TotalWeight       string `json:"totalWeight,omitempty"`
	Unit              string `json:"unit,omitempty"`
}

// operatingConversionBody 透出按本位币换算过的那一项：原币金额（最小单位）、汇率（1 单位原币折多少本位币）、所用序列版本与取汇率的时刻。
type operatingConversionBody struct {
	OriginalCurrency string `json:"originalCurrency"`
	OriginalAmount   string `json:"originalAmount"`
	Series           string `json:"series"`
	SeriesVersion    string `json:"seriesVersion"`
	Rate             string `json:"rate"`
	At               string `json:"at"`
}

type costAllocationListResponse struct {
	Outcome     string               `json:"outcome"`
	Allocations []costAllocationBody `json:"allocations"`
	Page        cataloguepage.Page   `json:"page"`
	// Facets 给出还有没分出去的与分完的各有几笔（left）。
	Facets cataloguepage.Facets `json:"facets,omitempty"`
}

// costAllocationBody 逐字段透出一次成本分摊。
//
// unallocatedAmount 照实透出：已分摊与未分摊之和严格等于来源金额是写口的不变量，
// 未分摊余额是第一类结果不是尾差——没有合格对象或分母为零时来源金额整笔留在这里等
// 新依据，本端点把它显式摆出来，不折进份额里凑平。portions 为空数组即「全额未分摊」。
type costAllocationBody struct {
	Allocation string `json:"allocation"`
	Source     string `json:"source"`
	// Side 是这笔金额在哪一侧（ports.SharedSide 的词）；不是照直接毛利的规则分的整键缺席。
	Side string `json:"side,omitempty"`
	// Supplier、FeeItem、Segment 与 Declaration 同组成项上的那几格；查不到的整键缺席。
	Supplier          string                  `json:"supplier,omitempty"`
	FeeItem           string                  `json:"feeItem,omitempty"`
	Segment           string                  `json:"segment,omitempty"`
	Declaration       string                  `json:"declaration,omitempty"`
	SourceAmount      string                  `json:"sourceAmount"`
	Currency          string                  `json:"currency"`
	Rule              string                  `json:"rule"`
	UnallocatedAmount string                  `json:"unallocatedAmount"`
	Version           string                  `json:"version"`
	AllocatedAt       string                  `json:"allocatedAt"`
	Corrects          string                  `json:"corrects,omitempty"`
	RecordedAt        string                  `json:"recordedAt"`
	Portions          []allocationPortionBody `json:"portions"`
}

// allocationPortionBody 逐字段透出归因到某个分析对象的一份份额。
type allocationPortionBody struct {
	Target string `json:"target"`
	Amount string `json:"amount"`
}
