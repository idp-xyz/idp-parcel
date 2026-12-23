package pricinghttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// EvaluationCatalogueReader 是评价登记册端点消费的读口（票 admin-skeleton-closure-batch/03）。
// 它只上列登记册的检索列面；算的是哪件货、哪边的价、收多少住在快照里，由 EvaluationContentReader 逐份装载后随行交出。
type EvaluationCatalogueReader interface {
	ListEvaluations(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.EvaluationCatalogueRow], error)
}

// 编译期锁缝：读口形状与端口保持一致——本适配器不新造查询语义。
var _ EvaluationCatalogueReader = ports.EvaluationCatalogueRead(nil)

// outcomeEvaluationsListed 是本端点唯一的业务成格：空册也是这一格（ADR-0077
// Decision 四）。评价的写入方是渠道墙后的评价编排，册空是墙拦不是缺陷。
const outcomeEvaluationsListed = "EVALUATIONS_LISTED"

// NewQueryEvaluationsEndpoint 交回评价登记册查阅的 HTTP 入口
// （GET /pricing-evaluations；最终路径归装配票，本批为 closure-batch/07）。
// 复用本包目录查阅的 Intake：评价查阅同属运营查阅，授权边界同是租户
// （ADR-0077 Decision 五），不为业务事实册另立第二种准入形。
//
// 查询参数（after、sort、status、direction 与 q）按 ports.EvaluationPages 解码（ADR-0144 决定六），在 Intake 之后（渠道未配置时答复不随查询串变，ADR-0055 决定三）。
func NewQueryEvaluationsEndpoint(
	intake PricingCatalogueIntake,
	reader EvaluationCatalogueReader,
	contents EvaluationContentReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}

		query, err := intake.IntakeCatalogueQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		pageQuery, err := ports.EvaluationPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}

		page, err := reader.ListEvaluations(request.Context(), query.Scope.Tenant(), query.Limit, pageQuery)
		if err != nil {
			// 读不回是答案未形成，不是「空册」——伪装成后者会让一次该重试的故障
			// 变成一份看起来如实的空册。
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}

		// 空册交回空数组而不是 null：调用方判「没有行」不该先判「有没有字段」。
		bodies := make([]evaluationBody, 0, len(page.Rows))
		evaluations := evaluationsOf(request.Context(), contents, query.Scope.Tenant(), page.Rows)
		for _, row := range page.Rows {
			body := evaluationBodyOf(row)
			if evaluation, read := evaluations[row.EvaluationID]; read {
				facts := evaluationFactsBodyOf(evaluation)
				body.Facts = &facts
			}
			bodies = append(bodies, body)
		}
		writeJSON(response, http.StatusOK, evaluationListResponse{
			Outcome:     outcomeEvaluationsListed,
			Evaluations: bodies,
			Page:        page.Page(query.Limit),
		})
	})
}

type evaluationListResponse struct {
	Outcome     string             `json:"outcome"`
	Evaluations []evaluationBody   `json:"evaluations"`
	Page        cataloguepage.Page `json:"page"`
}

// evaluationBody 逐字段透出检索列面。状态是迁移钉住的封闭五格原词
// （COMPLETED/PENDING/CONFLICT/FAILED/UNRATABLE），四种非完成结果不得互相冒充，
// 转写不折叠；双摘要与规范化版本照登透出（ADR-0014 的比对列）。
type evaluationBody struct {
	EvaluationID      string `json:"evaluationId"`
	Status            string `json:"status"`
	SemanticDigest    string `json:"semanticDigest"`
	PlanContentDigest string `json:"planContentDigest"`
	Canonicalization  string `json:"canonicalization"`
	RecordedAt        string `json:"recordedAt"`
	// Facts 缺席即册上有这一行、内容却装载不出来；行照样上列。
	Facts           *evaluationFactsBody `json:"facts,omitempty"`
	LaterCompletion string               `json:"laterCompletion,omitempty"`
}

func evaluationBodyOf(row ports.EvaluationCatalogueRow) evaluationBody {
	return evaluationBody{
		EvaluationID:      row.EvaluationID,
		Status:            row.Status,
		SemanticDigest:    row.SemanticDigest,
		PlanContentDigest: row.PlanContentDigest,
		Canonicalization:  row.Canonicalization,
		RecordedAt:        rfc3339(row.RecordedAt),
		LaterCompletion:   row.LaterCompletion,
	}
}
