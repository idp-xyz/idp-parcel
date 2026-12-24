package settlementhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// FundsApplicationCatalogueReader 是本端点消费的读口：已采用外部资金事实册的列表
// 读面，映射与核销挂在事实下面。
type FundsApplicationCatalogueReader interface {
	ListExternalFundsFacts(
		ctx context.Context,
		tenant domain.TenantID,
		visible domain.CustomerVisibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.ExternalFundsFactCatalogueRow], error)
}

// 编译期锁缝：读口形状与端口保持一致——本端点不新造查询语义。
var _ FundsApplicationCatalogueReader = ports.FundsApplicationCatalogueRead(nil)

// 业务结果只有一格：资金事实册上列。空册如实答空列表走 2xx 成格，不折成未配置
// （ADR-0077 Decision 四）。
const outcomeExternalFundsFactsListed = "EXTERNAL_FUNDS_FACTS_LISTED"

// NewQuerySettlementFundsApplicationsEndpoint 交回收付款核销页的 HTTP 入口
// （GET /settlement-funds-applications，票 admin-skeleton-closure-batch/04）。
//
// 页的行对象是已采用的外部资金事实，映射与核销挂在它下面——不设 `registry` 分派：
// 封闭集为一时参数只会造出一个恒定值（判据同 /collection-subledgers）。资金冻结册
// 不在本端点：冻结是接受前财务控制的产物，与真实收付是两条链（CONTEXT 明禁用通知、
// 对方认可或金额确认冒充到账），长出查阅语义时另立入口。
//
// 外部财务或支付系统拥有真实收付款事实，本上下文只有 `UC-SA-005` 能形成映射与核销；
// 本端点是查阅面，**不收任何分配或撤销参数**——收下就等于开出一条绕开 UC-SA-005 的
// 第二写路。翻页、排序、事实类型筛选与 q 由端点按 ports.ExternalFundsFactPages 解码（ADR-0144
// 决定六），排在 Intake 之后（catalogue-read-pagination-rollout spec「端点先 Intake、后解码查询参数」）；它们只是查找，
// 不是分配参数。
func NewQuerySettlementFundsApplicationsEndpoint(
	intake CatalogueQueryIntake,
	reader FundsApplicationCatalogueReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		pageQuery, err := ports.ExternalFundsFactPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}

		page, err := reader.ListExternalFundsFacts(request.Context(), query.Scope.Tenant(), query.Scope.Customers(), query.Limit, pageQuery)
		if err != nil {
			// 读不回是答案未形成，不是「空册」——伪装成后者会让一次该重试的故障变成终局。
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}

		// 空列表交回空数组而不是 null：调用方判「没有行」不该先判「有没有字段」。
		bodies := make([]externalFundsFactBody, 0, len(page.Rows))
		for _, row := range page.Rows {
			bodies = append(bodies, externalFundsFactBodyOf(row))
		}
		writeJSON(response, http.StatusOK, externalFundsFactListResponse{
			Outcome: outcomeExternalFundsFactsListed,
			Facts:   bodies,
			Page:    page.Page(query.Limit),
		})
	})
}

func externalFundsFactBodyOf(row ports.ExternalFundsFactCatalogueRow) externalFundsFactBody {
	mappings := make([]fundsMappingBody, 0, len(row.Mappings))
	for _, mapping := range row.Mappings {
		mappings = append(mappings, fundsMappingBody{
			Mapping:    mapping.Mapping,
			TargetKind: mapping.TargetKind,
			Target:     mapping.Target,
			Basis:      mapping.Basis,
			MappedAt:   rfc3339(mapping.MappedAt),
			Party:      mapping.Party,
			Number:     mapping.Number,
		})
	}
	applications := make([]settlementApplicationBody, 0, len(row.Applications))
	for _, application := range row.Applications {
		allocations := make([]settlementAllocationBody, 0, len(application.Allocations))
		for _, allocation := range application.Allocations {
			allocations = append(allocations, settlementAllocationBody{
				Mapping:    allocation.Mapping,
				TargetKind: allocation.TargetKind,
				Target:     allocation.Target,
				Direction:  allocation.Direction,
				Amount:     minorAmount(allocation.AmountMinor),
			})
		}
		applications = append(applications, settlementApplicationBody{
			Application:     application.Application,
			AppliedAmount:   minorAmount(application.AppliedMinor),
			Basis:           application.Basis,
			AppliedAt:       rfc3339(application.AppliedAt),
			AllocationCount: application.AllocationCount,
			Allocations:     allocations,
			ReversalBasis:   application.ReversalBasis,
			ReversedAt:      optionalInstant(application.ReversedAt),
		})
	}
	return externalFundsFactBody{
		Fact:              row.Fact,
		Source:            row.Source,
		Payer:             row.Payer,
		Settled:           row.Settled,
		VoidedStatements:  row.VoidedStatements,
		Kind:              row.Kind,
		Currency:          row.Currency,
		Amount:            minorAmount(row.AmountMinor),
		Version:           row.Version,
		OccurredAt:        rfc3339(row.OccurredAt),
		Corrects:          row.Corrects,
		CorrectedAt:       optionalInstant(row.CorrectedAt),
		OperationEvidence: row.OperationEvidence,
		AppliedAmount:     minorAmount(row.AppliedMinor),
		ReversedAmount:    minorAmount(row.ReversedMinor),
		UnappliedAmount:   minorAmount(row.UnappliedMinor),
		CustomerScopes:    row.CustomerScopeCount,
		UnscopedAmount:    minorAmount(row.UnscopedUnappliedMinor),
		ApplicationCount:  row.ApplicationCount,
		Mappings:          mappings,
		Applications:      applications,
	}
}

type externalFundsFactListResponse struct {
	Outcome string                  `json:"outcome"`
	Facts   []externalFundsFactBody `json:"facts"`
	Page    cataloguepage.Page      `json:"page"`
}

// externalFundsFactBody 逐字段透出一笔已采用的外部资金事实。
//
// **appliedAmount 与 reversedAmount 是两笔各算各的和，不是一个净额**：前者只加未撤销
// 的核销，后者只加已撤销的，unappliedAmount = amount − appliedAmount。三个数摆开是
// 因为「从未核销过」与「核销过又撤销了」在一个净额上长着同一张脸，而这两态的续办相反
// （前者要人去分配，后者要人去看当初为什么撤）。撤销不删历史，那一截金额必须在某处
// 仍然看得见。
//
// kind 照实透出不译成收付方向：封闭集是 domain.FundsFactKind，收到了钱与付出了钱各只有一格，折成收/付两向会把
// 「付款失败」与「资金退回」也压进去。
//
// operationEvidence 只在链头那一版记了提交方时在场（ADR-0236 决定三）：缺席是「那一路不记」，不写空串冒充「无人提交」。
//
// payer 缺席是来源没写付款人。settled 是这笔钱没有要再分的（ports.ExternalFundsFactCatalogueRow.Settled），同名筛选维读的是同一格。
//
// customerScopes 是这条事实经对账单或账户映射落到的客户应收作用域个数；大于 1 时它按核销记入各作用域的入账余额，
// unscopedUnappliedAmount 是还没分到任何一个作用域头上的累计未分配——收款的这一截不计入任何作用域，退回的这一截在
// 每个作用域都先扣（ADR-0283）。两格总在场：0 个作用域与 1 个作用域是两种照实的状态，不靠缺席表达。
type externalFundsFactBody struct {
	Fact              string                      `json:"fact"`
	Source            string                      `json:"source"`
	Payer             string                      `json:"payer,omitempty"`
	Settled           bool                        `json:"settled"`
	VoidedStatements  []string                    `json:"voidedStatements,omitempty"`
	Kind              string                      `json:"kind"`
	Currency          string                      `json:"currency"`
	Amount            string                      `json:"amount"`
	Version           string                      `json:"version"`
	OccurredAt        string                      `json:"occurredAt"`
	Corrects          string                      `json:"corrects,omitempty"`
	CorrectedAt       string                      `json:"correctedAt,omitempty"`
	OperationEvidence string                      `json:"operationEvidence,omitempty"`
	AppliedAmount     string                      `json:"appliedAmount"`
	ReversedAmount    string                      `json:"reversedAmount"`
	UnappliedAmount   string                      `json:"unappliedAmount"`
	CustomerScopes    int64                       `json:"customerScopes"`
	UnscopedAmount    string                      `json:"unscopedUnappliedAmount"`
	ApplicationCount  int64                       `json:"applicationCount"`
	Mappings          []fundsMappingBody          `json:"mappings"`
	Applications      []settlementApplicationBody `json:"applications"`
}

// fundsMappingBody 逐字段透出一条真实收付映射。映射不是核销——事实接收、金额责任
// 确认、真实到账与核销是不同结果（CONTEXT「真实收付映射」词条），所以映射与核销
// 分两个数组，不合成一格。party 与 number 是目标那一头的往来单位与给人看的号，读不到时缺席。
type fundsMappingBody struct {
	Mapping    string `json:"mapping"`
	TargetKind string `json:"targetKind"`
	Target     string `json:"target"`
	Basis      string `json:"basis"`
	MappedAt   string `json:"mappedAt"`
	Party      string `json:"party,omitempty"`
	Number     string `json:"number,omitempty"`
}

// settlementApplicationBody 逐字段透出一次核销，allocations 是它分到的各处，allocationCount 是份数。reversalBasis 与 reversedAt
// 成对缺席表示未撤销——撤销形成可追溯的反向关系，不删除原核销历史。
type settlementApplicationBody struct {
	Application     string                     `json:"application"`
	AppliedAmount   string                     `json:"appliedAmount"`
	Basis           string                     `json:"basis"`
	AppliedAt       string                     `json:"appliedAt"`
	AllocationCount int64                      `json:"allocationCount"`
	Allocations     []settlementAllocationBody `json:"allocations"`
	ReversalBasis   string                     `json:"reversalBasis,omitempty"`
	ReversedAt      string                     `json:"reversedAt,omitempty"`
}

// settlementAllocationBody 是一次核销分给一处目标的那一份，方向照实透出：冲减 DEBIT，加回 CREDIT。
type settlementAllocationBody struct {
	Mapping    string `json:"mapping"`
	TargetKind string `json:"targetKind"`
	Target     string `json:"target"`
	Direction  string `json:"direction"`
	Amount     string `json:"amount"`
}
