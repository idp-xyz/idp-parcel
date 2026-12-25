package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

func feeItemRegistration(t *testing.T, code, name string) domain.FeeItemRegistration {
	t.Helper()
	registration, err := domain.NewFeeItemRegistration(catalogueRef(t, domain.NewFeeItemReference, code), catalogueRef(t, domain.NewFeeItemName, name))
	if err != nil {
		t.Fatal(err)
	}
	return registration
}

// Covers: 费用项目目录按编码排版次——新编码落第一版，与最新一版同名是重放，换名追加一版（改回旧名也是追加），读口只交最新
// 一版；在不在目录按编码答，租户各管各的。
func TestFeeItemCatalogueAppendsARevisionPerRenameAndReadsTheLatest(t *testing.T) {
	db := catalogueDB(t)
	items, err := adapter.NewFeeItems(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant := registerTenant(t)
	at := time.Date(2026, 12, 18, 2, 0, 0, 0, time.UTC)
	save := func(code, name string, want ports.CatalogueRegistrationEffect) {
		t.Helper()
		if err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
			effect, err := items.SaveFeeItem(ctx, tenant, feeItemRegistration(t, code, name), at)
			if err != nil || effect != want {
				return errOrEffect(err, effect, want)
			}
			return nil
		}); err != nil {
			t.Fatalf("登 %s %s：%v", code, name, err)
		}
	}
	save("SYN-FEE-FREIGHT", "运费", ports.CatalogueRegistered)
	save("SYN-FEE-FREIGHT", "运费", ports.CatalogueReplay)
	save("SYN-FEE-FREIGHT", "基础运费", ports.CatalogueRegistered)
	save("SYN-FEE-FREIGHT", "运费", ports.CatalogueRegistered)
	save("SYN-FEE-CUSTOMS", "报关费", ports.CatalogueRegistered)
	// 照着的已不是最新一版的不追加；同名的照样是重放。
	for name, want := range map[string]ports.CatalogueRegistrationEffect{"别的名称": ports.CatalogueConflict, "运费": ports.CatalogueReplay} {
		seen, err := domain.NewSeenRevision(1)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
			effect, err := items.SaveFeeItem(ctx, tenant, feeItemRegistration(t, "SYN-FEE-FREIGHT", name).Seeing(seen), at)
			if err != nil || effect != want {
				return errOrEffect(err, effect, want)
			}
			return nil
		}); err != nil {
			t.Fatalf("照着第 1 版登 %s：%v", name, err)
		}
	}

	listed, err := items.ListFeeItems(t.Context(), tenant)
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != 2 || listed[0].FeeItem != "SYN-FEE-CUSTOMS" || listed[1].FeeItem != "SYN-FEE-FREIGHT" ||
		listed[1].Name != "运费" || listed[1].Revision != 3 || !listed[1].RegisteredAt.Equal(at) {
		t.Fatalf("读口 = %+v", listed)
	}
	catalogued := func(tenant domain.TenantID, code string) bool {
		t.Helper()
		found, err := items.FeeItemCatalogued(t.Context(), tenant, catalogueRef(t, domain.NewFeeItemReference, code))
		if err != nil {
			t.Fatal(err)
		}
		return found
	}
	if !catalogued(tenant, "SYN-FEE-FREIGHT") || catalogued(tenant, "SYN-FEE-FRIEGHT") {
		t.Fatal("在不在目录要按编码字面答")
	}
	if catalogued(catalogueRef(t, domain.NewTenantID, "tenant-b"), "SYN-FEE-FREIGHT") {
		t.Fatal("别的租户的目录里不该有这个编码")
	}
	if other, err := items.ListFeeItems(t.Context(), catalogueRef(t, domain.NewTenantID, "tenant-b")); err != nil || len(other) != 0 {
		t.Fatalf("别的租户读到 %+v %v", other, err)
	}
}

func TestFeeItemsRefuseToRunOutsideATransaction(t *testing.T) {
	items, err := adapter.NewFeeItems(catalogueDB(t))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := items.SaveFeeItem(t.Context(), registerTenant(t), feeItemRegistration(t, "SYN-FEE-FREIGHT", "运费"), time.Now()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外 Save 应答 ErrTransactionRequired，实得：%v", err)
	}
}
