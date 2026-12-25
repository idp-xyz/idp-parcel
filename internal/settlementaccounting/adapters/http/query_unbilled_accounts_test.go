package settlementhttp_test

import (
	"errors"
	"net/http"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// Covers: 待出账逐格转写 — 金额是最小币单位的整数串、负数照写；没有归属日的、不会自己出单的，对应那几格缺席；读不回答未形成。
func TestUnbilledAccountQueryTranscribesWhatIsWaiting(t *testing.T) {
	next := catalogueBaseAt
	register := &stubStatementCatalogue{unbilled: []ports.UnbilledAccountRow{
		{Account: "SYN-ACC-01", LegalEntity: "SYN-LE-01", Counterparty: "SYN-CP-01", Currency: "CNY", ChargeCount: 3, ChargeMinor: 1320,
			EarliestAttribution: "2026-08-20", LatestAttribution: "2026-08-28", UnattributedCount: 1, AdjustmentCount: 2, AdjustmentMinor: -380,
			CompensationCount: 1, CompensationMinor: 300, AutoCut: ports.StatementAutoCutScheduled, NextClosing: "2026-08-31", NextCutAt: &next},
		{Account: "SYN-ACC-02", LegalEntity: "SYN-LE-01", Counterparty: "SYN-CP-02", Currency: "CNY", CompensationCount: 1, CompensationMinor: -80,
			AutoCut: ports.StatementAutoCutNoCycle},
	}}
	response := serveGet(statementsEndpoint(register), "/settlement-statements?registry=unbilled-account")
	if response.Code != http.StatusOK || register.gotTenant != "TENANT-1" || register.gotLimit != 25 {
		t.Fatalf("status = %d tenant=%q limit=%d body = %s", response.Code, register.gotTenant, register.gotLimit, response.Body.String())
	}
	for _, want := range []string{
		`"outcome":"UNBILLED_ACCOUNTS_LISTED"`,
		`{"account":"SYN-ACC-01","legalEntity":"SYN-LE-01","counterparty":"SYN-CP-01","currency":"CNY","chargeCount":3,"chargeAmount":"1320","earliestAttribution":"2026-08-20","latestAttribution":"2026-08-28","unattributedCount":1,"adjustmentCount":2,"adjustmentAmount":"-380","compensationCount":1,"compensationAmount":"300","autoCut":"SCHEDULED","nextClosing":"2026-08-31","nextCutAt":"2026-08-28T09:00:00Z"}`,
		`{"account":"SYN-ACC-02","legalEntity":"SYN-LE-01","counterparty":"SYN-CP-02","currency":"CNY","chargeCount":0,"chargeAmount":"0","unattributedCount":0,"adjustmentCount":0,"adjustmentAmount":"0","compensationCount":1,"compensationAmount":"-80","autoCut":"NO_CYCLE"}`,
	} {
		if !strings.Contains(response.Body.String(), want) {
			t.Fatalf("缺 %s\n得 %s", want, response.Body.String())
		}
	}
	register.err = errors.New("down")
	if failing := serveGet(statementsEndpoint(register), "/settlement-statements?registry=unbilled-account"); failing.Code != http.StatusInternalServerError || problemCode(t, failing) != "NO_ANSWER_FORMED" {
		t.Fatalf("读不回必须答未形成：%d %s", failing.Code, failing.Body.String())
	}
}
