package settlementhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// SettlementParameterReader 是结算参数页的读口，postgres.SettlementParameters 满足它。
type SettlementParameterReader interface {
	ListSettlementParameters(ctx context.Context, tenant domain.TenantID, visible domain.CustomerVisibility) ([]ports.SettlementParameterRow, error)
}

type settlementParameterRowBody struct {
	Register string            `json:"register"`
	Fields   map[string]string `json:"fields"`
}

type settlementParametersResponse struct {
	Outcome string                       `json:"outcome"`
	Rows    []settlementParameterRowBody `json:"rows"`
}

// NewQuerySettlementParametersEndpoint 交回 GET /settlement-parameters：一个租户在各本结算参数册上登了什么，连同停着的计费。
// 行数以册计、不翻页——每本册一户一两行，整租户也不过几十行。
func NewQuerySettlementParametersEndpoint(intake CatalogueQueryIntake, reader SettlementParameterReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		rows, err := reader.ListSettlementParameters(request.Context(), query.Scope.Tenant(), query.Scope.Customers())
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		body := settlementParametersResponse{Outcome: "SETTLEMENT_PARAMETERS_LISTED", Rows: make([]settlementParameterRowBody, 0, len(rows))}
		for _, row := range rows {
			body.Rows = append(body.Rows, settlementParameterRowBody{Register: row.Register, Fields: row.Fields})
		}
		writeJSON(response, http.StatusOK, body)
	})
}
