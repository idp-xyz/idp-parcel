package settlementhttp

import (
	"net/http"
	"net/url"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

type unbilledAccountListResponse struct {
	Outcome  string                `json:"outcome"`
	Accounts []unbilledAccountBody `json:"accounts"`
	Page     cataloguepage.Page    `json:"page"`
}

// unbilledAccountBody 照 ports.UnbilledAccountRow 转写。金额是最小币单位的整数串；没有归属日的、不会自己出单的，对应那几格缺席。
type unbilledAccountBody struct {
	Account             string `json:"account"`
	LegalEntity         string `json:"legalEntity"`
	Counterparty        string `json:"counterparty"`
	Currency            string `json:"currency"`
	ChargeCount         int64  `json:"chargeCount"`
	ChargeAmount        string `json:"chargeAmount"`
	EarliestAttribution string `json:"earliestAttribution,omitempty"`
	LatestAttribution   string `json:"latestAttribution,omitempty"`
	UnattributedCount   int64  `json:"unattributedCount"`
	AdjustmentCount     int64  `json:"adjustmentCount"`
	AdjustmentAmount    string `json:"adjustmentAmount"`
	CompensationCount   int64  `json:"compensationCount"`
	CompensationAmount  string `json:"compensationAmount"`
	AutoCut             string `json:"autoCut"`
	NextClosing         string `json:"nextClosing,omitempty"`
	NextCutAt           string `json:"nextCutAt,omitempty"`
}

func serveUnbilledAccounts(
	response http.ResponseWriter,
	request *http.Request,
	values url.Values,
	reader StatementCatalogueReader,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	limit int,
) {
	pageQuery, err := ports.UnbilledAccountPages.Decode(values)
	if err != nil {
		writePageQueryProblem(response, err)
		return
	}
	if pageQuery.PageSize > 0 {
		limit = pageQuery.PageSize
	}
	page, err := reader.ListUnbilledAccounts(request.Context(), tenant, visible, limit, pageQuery)
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]unbilledAccountBody, 0, len(page.Rows))
	for _, row := range page.Rows {
		bodies = append(bodies, unbilledAccountBody{
			Account: row.Account, LegalEntity: row.LegalEntity, Counterparty: row.Counterparty, Currency: row.Currency,
			ChargeCount: row.ChargeCount, ChargeAmount: minorAmount(row.ChargeMinor),
			EarliestAttribution: row.EarliestAttribution, LatestAttribution: row.LatestAttribution, UnattributedCount: row.UnattributedCount,
			AdjustmentCount: row.AdjustmentCount, AdjustmentAmount: minorAmount(row.AdjustmentMinor),
			CompensationCount: row.CompensationCount, CompensationAmount: minorAmount(row.CompensationMinor),
			AutoCut: string(row.AutoCut), NextClosing: row.NextClosing, NextCutAt: optionalInstant(row.NextCutAt),
		})
	}
	writeJSON(response, http.StatusOK, unbilledAccountListResponse{Outcome: outcomeUnbilledAccountsListed, Accounts: bodies, Page: page.Page(limit)})
}
