package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
)

// 记账凭证：看账套、预览、生成、下载导入文件、作废、登记已入账。生成与作废一种授予，登记已入账与撤回另一种。
func init() {
	registerEndpoints(endpointFeature[voucherWiring]{
		lines: map[string]endpointLine{
			"/settlement-ledger-books":    {method: http.MethodGet, face: operationsReadFace()},
			"/settlement-voucher-preview": {method: http.MethodGet, face: operationsReadFace(), probe: "/settlement-voucher-preview?legalEntity=SYN-PROBE&period=2026-01"},
			"/settlement-voucher-batches": {method: http.MethodGet, face: operationsReadFace(), probe: "/settlement-voucher-batches?legalEntity=SYN-PROBE"},
			"/settlement-vouchers":        {method: http.MethodGet, face: operationsReadFace(), probe: "/settlement-vouchers?batch=SYN-PROBE"},
			"/settlement-voucher-sources": {method: http.MethodGet, face: operationsReadFace(), probe: "/settlement-voucher-sources?batch=SYN-PROBE&voucher=1"},
			"/settlement-voucher-file":    {method: http.MethodGet, face: operationsReadFace(), probe: "/settlement-voucher-file?batch=SYN-PROBE"},

			"/settlement-voucher-generations":         {method: http.MethodPost, face: decisionFace(accessidentity.DecisionVoucherPreparation)},
			"/settlement-voucher-voidings":            {method: http.MethodPost, face: decisionFace(accessidentity.DecisionVoucherPreparation)},
			"/settlement-voucher-postings":            {method: http.MethodPost, face: decisionFace(accessidentity.DecisionVoucherPostingConfirmation)},
			"/settlement-voucher-posting-withdrawals": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionVoucherPostingConfirmation)},
		},
		build: func(sources endpointSources) (voucherWiring, error) {
			return buildVouchers(sources.db)
		},
		mount: func(channels endpointChannels, wiring voucherWiring) []httpapi.BusinessEndpoint {
			reading, deciding := channels.settlementCatalogue(), channels.operatorDecisions.settlement
			batchDecision := func(decision settlementhttp.OperatorDecision, decide settlementhttp.VoucherBatchDecision) http.Handler {
				return settlementhttp.NewDecideVoucherBatchEndpoint(deciding, decision, decide)
			}
			return []httpapi.BusinessEndpoint{
				{Pattern: "/settlement-ledger-books", Handler: settlementhttp.NewQueryLedgerBooksEndpoint(reading, wiring.books)},
				{Pattern: "/settlement-voucher-preview", Handler: settlementhttp.NewPreviewVouchersEndpoint(reading, wiring.desk)},
				{Pattern: "/settlement-voucher-batches", Handler: settlementhttp.NewQueryVoucherBatchesEndpoint(reading, wiring.batches)},
				{Pattern: "/settlement-vouchers", Handler: settlementhttp.NewQueryVouchersEndpoint(reading, wiring.desk)},
				{Pattern: "/settlement-voucher-sources", Handler: settlementhttp.NewQueryVoucherSourcesEndpoint(reading, wiring.batches)},
				{Pattern: "/settlement-voucher-file", Handler: settlementhttp.NewDownloadVouchersEndpoint(reading, wiring.desk)},
				{Pattern: "/settlement-voucher-generations", Handler: settlementhttp.NewGenerateVouchersEndpoint(deciding, wiring.decisions)},
				{Pattern: "/settlement-voucher-voidings", Handler: batchDecision(settlementhttp.OperatorDecisionVoucherPreparation, wiring.decisions.Void)},
				{Pattern: "/settlement-voucher-postings", Handler: batchDecision(settlementhttp.OperatorDecisionVoucherPostingConfirmation, wiring.decisions.ConfirmPosting)},
				{Pattern: "/settlement-voucher-posting-withdrawals", Handler: batchDecision(settlementhttp.OperatorDecisionVoucherPostingConfirmation, wiring.decisions.WithdrawPosting)},
			}
		},
	})
}
