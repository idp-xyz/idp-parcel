package postgres_test

import (
	"slices"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// Covers: 账单排号对真实 PostgreSQL——账单号册上的号答它标识的主张与各版（按落库先后）；没进账单号册、主张标识是
// 「供应商/账单号」形的旧主张也认；没登记过的号、别家供应商的同一个号、别的租户都读作新账单。夹具全部为 SYN 合成值（S 级）。
func TestSupplierBillVersionsFollowTheBillNumberToItsClaim(t *testing.T) {
	fixture := newCatalogueFixture(t)
	seedSupplierBill(t, fixture, catalogueTenant, "SYN-CLM-RANDOM-01", "1", "SYN-SUP-01", "", catalogueBaseAt)
	seedSupplierBill(t, fixture, catalogueTenant, "SYN-CLM-RANDOM-01", "2", "SYN-SUP-01", "", catalogueBaseAt.Add(time.Hour))
	fixture.seed(t,
		`INSERT INTO settlement_accounting.supplier_bill_number (tenant_id, supplier_ref, bill_number, claim_id, claim_version, recorded_at)
		 VALUES ($1, 'SYN-SUP-01', 'INV-REGISTERED', 'SYN-CLM-RANDOM-01', '1', $2)`,
		catalogueTenant, catalogueBaseAt)
	// 旧主张：不在账单号册上，标识里带着号。
	seedSupplierBill(t, fixture, catalogueTenant, "SYN-SUP-01/INV-LEGACY", "1", "SYN-SUP-01", "", catalogueBaseAt)
	// 别的租户登过同一个号。
	seedSupplierBill(t, fixture, "tenant-b", "SYN-SUP-01/INV-ELSEWHERE", "1", "SYN-SUP-01", "", catalogueBaseAt)

	read := func(tenant, supplier, number string) ports.SupplierBillVersions {
		t.Helper()
		supplierRef, err := domain.NewSupplierPartyReference(supplier)
		if err != nil {
			t.Fatal(err)
		}
		billNumber, err := domain.NewSupplierBillNumber(number)
		if err != nil {
			t.Fatal(err)
		}
		found, err := fixture.statement.SupplierBillVersions(t.Context(), catalogueTenantID(t, tenant), supplierRef, billNumber)
		if err != nil {
			t.Fatalf("读账单各版：%v", err)
		}
		return found
	}

	if found := read(catalogueTenant, "SYN-SUP-01", "INV-REGISTERED"); found.Claim != "SYN-CLM-RANDOM-01" || !slices.Equal(found.Versions, []string{"1", "2"}) {
		t.Fatalf("册上的号 = %+v", found)
	}
	if found := read(catalogueTenant, "SYN-SUP-01", "INV-LEGACY"); found.Claim != "SYN-SUP-01/INV-LEGACY" || !slices.Equal(found.Versions, []string{"1"}) {
		t.Fatalf("旧主张 = %+v", found)
	}
	for _, fresh := range [][3]string{
		{catalogueTenant, "SYN-SUP-01", "INV-NEVER-SEEN"},
		{catalogueTenant, "SYN-SUP-02", "INV-REGISTERED"},
		{catalogueTenant, "SYN-SUP-01", "INV-ELSEWHERE"},
	} {
		if found := read(fresh[0], fresh[1], fresh[2]); found.Claim != "" || len(found.Versions) != 0 {
			t.Fatalf("%v 该读作新账单，得 %+v", fresh, found)
		}
	}
}
