package postgres_test

import (
	"reflect"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// Covers: 参与方在财务系统里的编码——取最新一版登记；作客户与作供应商各有编码的各取各的，没分的两边都答它；别的系统的编码不算；
// 没登编码的照样答名称，没登记的不在答复里。
func TestPartyAccountingReferencesSplitCustomerAndSupplierCodes(t *testing.T) {
	_, catalogue, _, pool := newIdentificationRegistrations(t)
	for _, row := range []struct {
		party      string
		revision   int
		name       string
		references any
	}{
		{"SYN-BOTH", 1, "SYN 旧名", `[{"system":"SYN-ERP","purpose":"CUSTOMER","code":"K000"}]`},
		{"SYN-BOTH", 2, "SYN 两用", `[{"system":"SYN-ERP","purpose":"CUSTOMER","code":"K001"},{"system":"SYN-ERP","purpose":"SUPPLIER","code":"G001"}]`},
		{"SYN-PLAIN", 1, "SYN 不分", `[{"system":"SYN-ERP","purpose":"PARTY","code":"W001"},{"system":"SYN-WMS","purpose":"CUSTOMER","code":"X001"}]`},
		{"SYN-NOCODE", 1, "SYN 没编码", nil},
	} {
		if _, err := pool.Exec(t.Context(), `INSERT INTO party_commercial.business_party_registration
			(tenant_id, party_id, revision, party_name, basis_ref, effective_from, content_digest, snapshot, external_references)
			VALUES ('tenant-a', $1, $2, $3, 'SYN', now(), 'd', '{}', $4::jsonb)`, row.party, row.revision, row.name, row.references); err != nil {
			t.Fatal(err)
		}
	}
	found, err := catalogue.PartyAccountingReferences(t.Context(), pcValue(t, domain.NewTenantID, "tenant-a"), "SYN-ERP",
		[]string{"SYN-BOTH", "SYN-PLAIN", "SYN-NOCODE", "SYN-ABSENT"})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]ports.PartyAccountingReference{
		"SYN-BOTH":   {Name: "SYN 两用", CustomerCode: "K001", SupplierCode: "G001"},
		"SYN-PLAIN":  {Name: "SYN 不分", CustomerCode: "W001", SupplierCode: "W001"},
		"SYN-NOCODE": {Name: "SYN 没编码"},
	}
	if !reflect.DeepEqual(found, want) {
		t.Fatalf("读到 %+v\n要 %+v", found, want)
	}
}
