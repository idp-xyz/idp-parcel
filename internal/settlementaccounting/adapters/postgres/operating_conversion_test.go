package postgres_test

import (
	"context"
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

func TestOperatingConversionKeepsOneReportingCurrency(t *testing.T) {
	db, _, _, _ := directOperatingStack(t)
	book, err := adapter.NewOperatingConversions(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant := directTenantID(t, "SYN-CONVERSION-BOOK")
	save := func(from, reporting, series string) ports.CatalogueRegistrationEffect {
		t.Helper()
		conversion, err := domain.NewOperatingConversion(from, reporting, series)
		if err != nil {
			t.Fatal(err)
		}
		var effect ports.CatalogueRegistrationEffect
		saWithin(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
			var err error
			effect, err = book.SaveOperatingConversion(txCtx, tenant, conversion, time.Now().UTC())
			return err
		})
		return effect
	}
	if got := save("SGD", "CNY", "SYN-FX-SGD-CNY"); got != ports.CatalogueRegistered {
		t.Fatalf("首登 = %d", got)
	}
	if got := save("SGD", "CNY", "SYN-FX-SGD-CNY"); got != ports.CatalogueReplay {
		t.Fatalf("同内容重登 = %d", got)
	}
	if got := save("SGD", "CNY", "SYN-FX-OTHER"); got != ports.CatalogueConflict {
		t.Fatalf("同一种外币换序列应冲突 = %d", got)
	}
	if got := save("USD", "SGD", "SYN-FX-USD-SGD"); got != ports.CatalogueConflict {
		t.Fatalf("一户换本位币应冲突 = %d", got)
	}
	if got := save("USD", "CNY", "SYN-FX-USD-CNY"); got != ports.CatalogueRegistered {
		t.Fatalf("同一本位币下再登一种外币 = %d", got)
	}
	rows, err := book.ListOperatingConversions(t.Context(), tenant)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || rows[0].From() != "SGD" || rows[1].From() != "USD" || rows[1].Series() != "SYN-FX-USD-CNY" {
		t.Fatalf("册上应有两行：%+v", rows)
	}
}

func TestAConvertedSegmentKeepsItsTrailThroughTheCatalogue(t *testing.T) {
	ctx := t.Context()
	db, pool, handler, catalogue := directOperatingStack(t)
	tenant, parcel := "SYN-DIRECT-FX", "SYN-PARCEL-FX"
	seedServiceForm(t, pool, tenant, parcel, "SYN-PRODUCT-FX", "LABEL_CHANNEL_SERVICE")
	seedCustomerCharge(t, pool, tenant, parcel, "SYN-CHG-FX", "2026-11-20", false)
	seedExpectedCost(t, pool, tenant, parcel, "occ-fx", "occ-v1", "cost-fx", "", 460)
	mustExec(t, pool, ctx, `UPDATE settlement_accounting.supplier_expected_cost SET original_currency = 'SGD', settlement_currency = 'SGD'
	                         WHERE tenant_id = $1 AND version = 'cost-fx'`, tenant)
	adoptBoth(t, db, tenant)
	book, err := adapter.NewOperatingConversions(db)
	if err != nil {
		t.Fatal(err)
	}
	conversion, err := domain.NewOperatingConversion("SGD", "CNY", "SYN-FX-SGD-CNY")
	if err != nil {
		t.Fatal(err)
	}
	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		_, err := book.SaveOperatingConversion(txCtx, directTenantID(t, tenant), conversion, time.Now().UTC())
		return err
	})
	handler.WithConversion(book, fixedRate{})
	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		return handler.AfterParcel(txCtx, directTenantID(t, tenant), directRef(t, parcel))
	})
	rows := listDirectResults(t, catalogue, directTenantID(t, tenant))
	if len(rows) != 1 || rows[0].Currency != "CNY" || rows[0].MarginMinor != 10000-2461 {
		t.Fatalf("预估应按本位币出毛利：%+v", rows)
	}
	var trail *domain.ComponentConversion
	for _, component := range rows[0].Components {
		if component.Source == "cost-fx" {
			trail = component.Conversion
		}
	}
	// 预期成本按那一段发生的时刻取汇率。
	if trail == nil || trail.OriginalCurrency != "SGD" || trail.OriginalMinor != 460 || trail.SeriesVersion != "v2" ||
		!trail.At.Equal(time.Date(2026, 11, 20, 2, 0, 0, 0, time.UTC)) {
		t.Fatalf("册上读回应带换算留痕：%+v", trail)
	}

	// 同内容重派生不写新版本：留痕进了版本摘要，读回的留痕与此刻算出的要相等。
	before := rows[0].Version
	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		return handler.AfterParcel(txCtx, directTenantID(t, tenant), directRef(t, parcel))
	})
	if again := listDirectResults(t, catalogue, directTenantID(t, tenant)); len(again) != 1 || again[0].Version != before {
		t.Fatalf("重放不应换版本：%s → %+v", before, again)
	}
}

type fixedRate struct{}

func (fixedRate) RateAt(context.Context, domain.TenantID, string, time.Time) (ports.OperatingRate, bool, error) {
	return ports.OperatingRate{Series: "SYN-FX-SGD-CNY", SeriesVersion: "v2", Rate: "5.35"}, true, nil
}

func (fixedRate) MinorScale(currency string) (int, bool) {
	return 2, currency == "CNY" || currency == "SGD"
}
