package settlementhttp

import (
	"context"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// FeeItemCatalogueReader 是费用项目目录的读口，postgres.FeeItems 满足它。
type FeeItemCatalogueReader interface {
	ListFeeItems(ctx context.Context, tenant domain.TenantID) ([]ports.FeeItemEntry, error)
}

type feeItemBody struct {
	FeeItem      string `json:"feeItem"`
	Name         string `json:"name,omitempty"`
	Revision     int    `json:"revision"`
	RegisteredAt string `json:"registeredAt"`
}

type feeItemsResponse struct {
	Outcome string        `json:"outcome"`
	Items   []feeItemBody `json:"items"`
}

// NewQueryFeeItemsEndpoint 交回 GET /settlement-fee-items：费用项目目录上每个编码的最新一版。各页按它把编码显示成名称，
// 所以与账务各页同一张读面；名称缺席是迁移收进来、还没起名的编码。目录一户几十项，不翻页。
func NewQueryFeeItemsEndpoint(intake CatalogueQueryIntake, reader FeeItemCatalogueReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		entries, err := reader.ListFeeItems(request.Context(), query.Scope.Tenant())
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		body := feeItemsResponse{Outcome: "FEE_ITEMS_LISTED", Items: make([]feeItemBody, 0, len(entries))}
		for _, entry := range entries {
			body.Items = append(body.Items, feeItemBody{
				FeeItem: entry.FeeItem, Name: entry.Name, Revision: entry.Revision,
				RegisteredAt: entry.RegisteredAt.UTC().Format(time.RFC3339),
			})
		}
		writeJSON(response, http.StatusOK, body)
	})
}
