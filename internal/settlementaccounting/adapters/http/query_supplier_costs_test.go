package settlementhttp_test

import (
	"net/http"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// Covers: 该付给供应商的成本逐格透出——算出来的与人工登记的各带自己那几格，另一种来源的格缺席；没有包裹、没上过账单时交空数组。
// 等账单的供应商按币种分开。金额都是最小币单位的整数串。
func TestSupplierCostQueryTranscribesBothOrigins(t *testing.T) {
	withdrawnAt := catalogueBaseAt.Add(time.Hour)
	register := &stubChargeCatalogue{
		payable: []ports.SupplierCostRow{
			{
				Version: "SYN-COST-1", Supplier: "SYN-SUP-01", FeeItem: "SYN-FEE-01", Reason: "ACTUAL_FULFILLMENT", Currency: "CNY", AmountMinor: 1800,
				OccurredAt: catalogueBaseAt, RecordedAt: catalogueBaseAt, Parcels: []string{"SYN-PARCEL-01"}, Scope: "SYN-SEG", OccurrenceBasis: "SYN-BASIS",
				LegalEntity: "SYN-LE-01", Agreement: "SYN-AGR-01", Progress: ports.SupplierCostOnBill, BilledMinor: 2000,
				Bills: []ports.SupplierCostBillLine{{Claim: "SYN-CLM-1", ClaimVersion: "2", BillNumber: "INV-1", Line: "1", ClaimedMinor: 2000}},
			},
			{
				Version: "ADJ/SYN-1", Manual: true, Supplier: "SYN-SUP-01", FeeItem: "SYN-FEE-02", Reason: "SERVICE_FEE", Currency: "CNY", AmountMinor: 500,
				OccurredAt: catalogueBaseAt, RecordedAt: catalogueBaseAt, Basis: "SYN 5 x 1.00", Original: "SYN-NOTE", EnteredBy: "OPERATOR/syn#clerk",
				WithdrawalReason: "SYN-DUPLICATE", WithdrawnBy: "OPERATOR/syn#clerk", WithdrawnAt: &withdrawnAt, Progress: ports.SupplierCostWithdrawn,
			},
		},
		waiting: []ports.UnbilledSupplierRow{{
			Supplier: "SYN-SUP-01", Currency: "CNY", CostCount: 3, CostMinor: 4200, ManualCount: 1,
			EarliestAt: catalogueBaseAt, LatestAt: withdrawnAt,
		}},
	}
	costs := serveGet(chargesEndpoint(register), "/settlement-charges?registry=supplier-cost")
	const at, later = "2026-08-28T09:00:00Z", "2026-08-28T10:00:00Z"
	want := `[{"version":"SYN-COST-1","manual":false,"supplier":"SYN-SUP-01","feeItem":"SYN-FEE-01","reason":"ACTUAL_FULFILLMENT","currency":"CNY",` +
		`"amount":"1800","occurredAt":"` + at + `","recordedAt":"` + at + `","parcels":["SYN-PARCEL-01"],"scope":"SYN-SEG","occurrenceBasis":"SYN-BASIS",` +
		`"legalEntity":"SYN-LE-01","agreement":"SYN-AGR-01","progress":"ON_BILL","billedAmount":"2000","payableAmount":"0",` +
		`"bills":[{"claim":"SYN-CLM-1","claimVersion":"2","supplierBillNumber":"INV-1","line":"1","claimedAmount":"2000","rejectedAmount":"0"}]},` +
		`{"version":"ADJ/SYN-1","manual":true,"supplier":"SYN-SUP-01","feeItem":"SYN-FEE-02","reason":"SERVICE_FEE","currency":"CNY","amount":"500",` +
		`"occurredAt":"` + at + `","recordedAt":"` + at + `","parcels":[],"basis":"SYN 5 x 1.00","original":"SYN-NOTE","enteredBy":"OPERATOR/syn#clerk",` +
		`"withdrawalReason":"SYN-DUPLICATE","withdrawnBy":"OPERATOR/syn#clerk","withdrawnAt":"` + later + `","progress":"WITHDRAWN","billedAmount":"0",` +
		`"payableAmount":"0","bills":[]}]`
	if got := arrayAt(t, costs, "costs"); costs.Code != http.StatusOK || got != want {
		t.Fatalf("成本行走样：%d\n得 %s\n要 %s", costs.Code, got, want)
	}
	suppliers := serveGet(chargesEndpoint(register), "/settlement-charges?registry=unbilled-supplier")
	if got, want := arrayAt(t, suppliers, "suppliers"), `[{"supplier":"SYN-SUP-01","currency":"CNY","costCount":3,"costAmount":"4200","manualCount":1,`+
		`"earliestAt":"`+at+`","latestAt":"`+later+`"}]`; suppliers.Code != http.StatusOK || got != want {
		t.Fatalf("等账单的供应商走样：%d\n得 %s\n要 %s", suppliers.Code, got, want)
	}
}
