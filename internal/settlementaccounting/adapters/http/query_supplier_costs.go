package settlementhttp

import (
	"net/http"
	"net/url"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

const (
	registrySupplierCost     = "supplier-cost"
	registryUnbilledSupplier = "unbilled-supplier"

	outcomeSupplierCostsListed     = "SUPPLIER_COSTS_LISTED"
	outcomeUnbilledSuppliersListed = "UNBILLED_SUPPLIERS_LISTED"
)

type supplierCostListResponse struct {
	Outcome string               `json:"outcome"`
	Costs   []supplierCostBody   `json:"costs"`
	Page    cataloguepage.Page   `json:"page"`
	Facets  cataloguepage.Facets `json:"facets,omitempty"`
}

// supplierCostBody 照 ports.SupplierCostRow 转写。金额是最小币单位的整数串；只有一种来源才有的格，另一种来源上缺席。
type supplierCostBody struct {
	Version          string                 `json:"version"`
	Manual           bool                   `json:"manual"`
	Supplier         string                 `json:"supplier,omitempty"`
	FeeItem          string                 `json:"feeItem"`
	Reason           string                 `json:"reason"`
	Currency         string                 `json:"currency"`
	Amount           string                 `json:"amount"`
	OccurredAt       string                 `json:"occurredAt"`
	RecordedAt       string                 `json:"recordedAt"`
	Parcels          []string               `json:"parcels"`
	Declaration      string                 `json:"declaration,omitempty"`
	Scope            string                 `json:"scope,omitempty"`
	OccurrenceBasis  string                 `json:"occurrenceBasis,omitempty"`
	LegalEntity      string                 `json:"legalEntity,omitempty"`
	Agreement        string                 `json:"agreement,omitempty"`
	Basis            string                 `json:"basis,omitempty"`
	Original         string                 `json:"original,omitempty"`
	EnteredBy        string                 `json:"enteredBy,omitempty"`
	WithdrawalReason string                 `json:"withdrawalReason,omitempty"`
	WithdrawnBy      string                 `json:"withdrawnBy,omitempty"`
	WithdrawnAt      string                 `json:"withdrawnAt,omitempty"`
	Progress         string                 `json:"progress"`
	BilledAmount     string                 `json:"billedAmount"`
	PayableAmount    string                 `json:"payableAmount"`
	Bills            []supplierCostBillBody `json:"bills"`
}

type supplierCostBillBody struct {
	Claim          string `json:"claim"`
	ClaimVersion   string `json:"claimVersion"`
	BillNumber     string `json:"supplierBillNumber,omitempty"`
	Line           string `json:"line"`
	ClaimedAmount  string `json:"claimedAmount"`
	RejectedAmount string `json:"rejectedAmount"`
}

func serveSupplierCosts(
	response http.ResponseWriter, request *http.Request, values url.Values, reader ChargeCatalogueReader, tenant domain.TenantID, limit int,
) {
	pageQuery, err := ports.SupplierCostPages.Decode(values)
	if err != nil {
		writePageQueryProblem(response, err)
		return
	}
	if pageQuery.PageSize > 0 {
		limit = pageQuery.PageSize
	}
	page, err := reader.ListSupplierCosts(request.Context(), tenant, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]supplierCostBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		body := supplierCostBody{
			Version: row.Version, Manual: row.Manual, Supplier: row.Supplier, FeeItem: row.FeeItem, Reason: row.Reason,
			Currency: row.Currency, Amount: minorAmount(row.AmountMinor), OccurredAt: rfc3339(row.OccurredAt), RecordedAt: rfc3339(row.RecordedAt),
			Parcels: textsOrEmpty(row.Parcels), Declaration: row.Declaration, Scope: row.Scope, OccurrenceBasis: row.OccurrenceBasis,
			LegalEntity: row.LegalEntity, Agreement: row.Agreement, Basis: row.Basis, Original: row.Original, EnteredBy: row.EnteredBy,
			WithdrawalReason: row.WithdrawalReason, WithdrawnBy: row.WithdrawnBy, WithdrawnAt: optionalInstant(row.WithdrawnAt),
			Progress: string(row.Progress), BilledAmount: minorAmount(row.BilledMinor), PayableAmount: minorAmount(row.PayableMinor),
			Bills: make([]supplierCostBillBody, 0, len(row.Bills)),
		}
		for _, bill := range row.Bills {
			body.Bills = append(body.Bills, supplierCostBillBody{
				Claim: bill.Claim, ClaimVersion: bill.ClaimVersion, BillNumber: bill.BillNumber, Line: bill.Line,
				ClaimedAmount: minorAmount(bill.ClaimedMinor), RejectedAmount: minorAmount(bill.RejectedMinor),
			})
		}
		bodies = append(bodies, body)
	}
	writeJSON(response, http.StatusOK, supplierCostListResponse{
		Outcome: outcomeSupplierCostsListed, Costs: bodies, Page: page.Page(limit), Facets: page.Facets,
	})
}

type unbilledSupplierListResponse struct {
	Outcome   string                 `json:"outcome"`
	Suppliers []unbilledSupplierBody `json:"suppliers"`
	Page      cataloguepage.Page     `json:"page"`
}

type unbilledSupplierBody struct {
	Supplier    string `json:"supplier"`
	Currency    string `json:"currency"`
	CostCount   int64  `json:"costCount"`
	CostAmount  string `json:"costAmount"`
	ManualCount int64  `json:"manualCount"`
	EarliestAt  string `json:"earliestAt"`
	LatestAt    string `json:"latestAt"`
}

func serveUnbilledSuppliers(
	response http.ResponseWriter, request *http.Request, values url.Values, reader ChargeCatalogueReader, tenant domain.TenantID, limit int,
) {
	pageQuery, err := ports.UnbilledSupplierPages.Decode(values)
	if err != nil {
		writePageQueryProblem(response, err)
		return
	}
	if pageQuery.PageSize > 0 {
		limit = pageQuery.PageSize
	}
	page, err := reader.ListUnbilledSuppliers(request.Context(), tenant, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]unbilledSupplierBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, unbilledSupplierBody{
			Supplier: row.Supplier, Currency: row.Currency, CostCount: row.CostCount, CostAmount: minorAmount(row.CostMinor),
			ManualCount: row.ManualCount, EarliestAt: rfc3339(row.EarliestAt), LatestAt: rfc3339(row.LatestAt),
		})
	}
	writeJSON(response, http.StatusOK, unbilledSupplierListResponse{Outcome: outcomeUnbilledSuppliersListed, Suppliers: bodies, Page: page.Page(limit)})
}

// textsOrEmpty 把没有元素的一组交成空数组而不是 null。
func textsOrEmpty(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}
