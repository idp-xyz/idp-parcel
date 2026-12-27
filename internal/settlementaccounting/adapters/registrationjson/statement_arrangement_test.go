package registrationjson_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/registrationjson"
)

// Covers: 对账安排登记可带照着哪一版，没说的不核；缺截单时刻与写错时区照旧当场拒。
func TestAStatementArrangementCarriesTheRevisionItWasSeenAt(t *testing.T) {
	_, plain, err := registrationjson.StatementArrangementFromJSON([]byte(`{"tenantId":"SYN-TENANT-01","accountId":"SYN-ACCT","timeZone":"Asia/Shanghai","cutoffMinute":0}`))
	if err != nil || !plain.Seen().Allows(7) || plain.CutoffMinute() != 0 {
		t.Fatalf("没说照着哪一版的不核，实得 %+v err %v", plain.Seen(), err)
	}
	_, seeing, err := registrationjson.StatementArrangementFromJSON([]byte(`{"tenantId":"SYN-TENANT-01","accountId":"SYN-ACCT","timeZone":"Asia/Shanghai","cutoffMinute":1080,"seenRevision":2}`))
	if err != nil || !seeing.Seen().Allows(2) || seeing.Seen().Allows(3) {
		t.Fatalf("照着第 2 版 = %+v err %v", seeing.Seen(), err)
	}
	for _, raw := range []string{
		`{"tenantId":"SYN-TENANT-01","accountId":"SYN-ACCT","timeZone":"Asia/Shanghai"}`,
		`{"tenantId":"SYN-TENANT-01","accountId":"SYN-ACCT","timeZone":"SYN/Nowhere","cutoffMinute":0}`,
		`{"tenantId":"SYN-TENANT-01","accountId":"SYN-ACCT","timeZone":"Asia/Shanghai","cutoffMinute":0,"seenRevision":-1}`,
	} {
		if _, _, err := registrationjson.StatementArrangementFromJSON([]byte(raw)); err == nil {
			t.Fatalf("该拒的收了：%s", raw)
		}
	}
}
