package settlementhttp

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

const outcomeSupplierBillNumberingRead = "SUPPLIER_BILL_NUMBERING_READ"

// SupplierBillVersionReader 是账单排号端点消费的读口：不新造读取语义，就是存储读面那一个。
type SupplierBillVersionReader interface {
	ports.SupplierBillVersionRead
}

type supplierBillNumberingResponse struct {
	Outcome            string `json:"outcome"`
	Supplier           string `json:"supplier"`
	SupplierBillNumber string `json:"supplierBillNumber"`
	// Claim 是这个账单号已标识的主张；空即这是一张新账单，主张标识由提交方自己起。
	Claim         string   `json:"claim,omitempty"`
	NextVersion   string   `json:"nextVersion"`
	TakenVersions []string `json:"takenVersions"`
}

// NewQuerySupplierBillNumberingEndpoint 交回「这家供应商的这个账单号，这次登的是第几版、落在哪份主张上」的 HTTP 入口
// （GET /settlement-supplier-bill-numbering?supplier=<供应商>&billNumber=<账单号>）。
//
// 版本号由系统排、不由人起：登记表单不摆可填的版本一格，照这里答的 `nextVersion` 与 `claim` 送。排法只在领域一处
// （domain.NextBillClaimVersion）。号还没登记过答 200、`claim` 不出现、`nextVersion` 是头一版；登记过就答它标识的主张与
// 已接收的各版——表单据此告诉人「这个号已经登过了，这次是更正后重发」，不等交上去才答版本冲突。接口送来的账单照旧带着
// 自己的版本进接收口。供应商或账单号立不起来答 400；跨租户读到的是没登记过。
func NewQuerySupplierBillNumberingEndpoint(intake CatalogueQueryIntake, reader SupplierBillVersionReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		supplier, supplierErr := domain.NewSupplierPartyReference(request.URL.Query().Get("supplier"))
		number, numberErr := domain.NewSupplierBillNumber(request.URL.Query().Get("billNumber"))
		if supplierErr != nil || numberErr != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		found, err := reader.SupplierBillVersions(request.Context(), query.Scope.Tenant(), supplier, number)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeJSON(response, http.StatusOK, supplierBillNumberingResponse{
			Outcome:            outcomeSupplierBillNumberingRead,
			Supplier:           supplier.String(),
			SupplierBillNumber: number.String(),
			Claim:              found.Claim,
			NextVersion:        domain.NextBillClaimVersion(found.Versions),
			TakenVersions:      append(make([]string, 0, len(found.Versions)), found.Versions...),
		})
	})
}
