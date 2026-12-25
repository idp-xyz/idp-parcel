package postgres_test

import (
	"context"
	"reflect"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: 代码在用几处按此刻选得中的价卡与每个范围此刻生效的那一版仓储计费方案数——两个方案各算一张、其中向客户收费的另数，适用期还没到的卡不算；
// 同一范围的仓储方案只看最晚生效的那一版，早一版上的码不算；别的租户的卡不进来。夹具全部合成，证据记 `S`。
func TestChargeCodeUsageCountsWhatIsInForceNow(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	cards, err := adapter.NewPriceCards(db)
	if err != nil {
		t.Fatal(err)
	}
	codes, err := adapter.NewChargeCodes(db)
	if err != nil {
		t.Fatal(err)
	}
	plans, err := adapter.NewWarehousePlans(db)
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	suffix := strings.ReplaceAll(t.Name(), "/", "-")
	tenant, other := "SYN-TENANT-USE-"+suffix, "SYN-TENANT-USE-OTHER-"+suffix

	registerCard(t, cards, db.Transactor(), ctx, cardRegistration(t, tenant, catalogPlan(t, "plan-sell", "v1", domain.PricingDirectionSell, "10")))
	registerCard(t, cards, db.Transactor(), ctx, cardRegistration(t, tenant, catalogPlan(t, "plan-buy", "v1", domain.PricingDirectionBuy, "12")))
	later := catalogPlanWithPeriod(t, "plan-later", "v1", domain.PricingDirectionSell, "12",
		time.Date(2027, 2, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC))
	registerCard(t, cards, db.Transactor(), ctx, cardRegistration(t, tenant, later))
	registerCard(t, cards, db.Transactor(), ctx, cardRegistration(t, other, catalogPlan(t, "plan-other", "v1", domain.PricingDirectionSell, "10")))

	first := warehousePlanFixture()
	second := warehousePlanFixture()
	second.Version, second.EffectiveFrom = "2", time.Date(2026, 11, 15, 0, 0, 0, 0, time.UTC)
	second.Rules[0].Code = "INBOUND_PIECE_V2"
	for _, fixture := range []domain.WarehousePlan{first, second} {
		plan, issue := domain.NewWarehousePlan(fixture)
		if issue != "" {
			t.Fatal(issue)
		}
		if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
			return plans.SavePlan(txCtx, tenant, plan)
		}); err != nil {
			t.Fatal(err)
		}
	}

	tenantID, err := domain.NewTenantID(tenant)
	if err != nil {
		t.Fatal(err)
	}
	usage, err := codes.ChargeCodeUsage(ctx, tenantID, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]ports.ChargeCodeUsage{
		"BASE_FREIGHT":     {PriceCards: 2, SellPriceCards: 1},
		"INBOUND_PIECE_V2": {WarehousePlans: 1},
	}
	if !reflect.DeepEqual(usage, want) {
		t.Fatalf("在用数 = %+v，想要 %+v", usage, want)
	}
}
