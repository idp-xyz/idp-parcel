package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// Covers: 迁移 0019 的段计价区域册（ADR-0189 决定二）——只登在挂了成本依据的段上（没挂依据的段整笔拒、一行不写），
// 按段号升序读回，按租户与线路版本隔离，没登是空列表不是错误。
func TestLegPricingZonesRegisterOnlyOnSegmentsWithACostBasis(t *testing.T) {
	catalog, transactor, _ := newNetworkCatalog(t)
	ctx := t.Context()
	tenant := scalar(t, domain.NewTenantID, "tenant-1")

	within(t, transactor, ctx, func(txCtx context.Context) error {
		if err := catalog.RegisterLineVersion(txCtx, tenant, ports.LineDefinitionVersion{
			Code: "line-three-legs", Version: 1, Segments: []string{"conn-a", "conn-b", "conn-c"},
			BusinessTimezone: "Asia/Shanghai", ApplicableScopes: []string{"purpose-export"},
			EffectiveFrom: catalogAsOf.Add(-time.Hour),
		}); err != nil {
			return err
		}
		return catalog.RegisterLineCostBases(txCtx, tenant, "line-three-legs", 1, []ports.LineSegmentCostBasis{
			{SegmentIndex: 0, Kind: ports.SupplierBuyPlanBasis, Reference: "plan-buy/v1"},
			{SegmentIndex: 1, Kind: ports.SupplierBuyPlanBasis, Reference: "plan-buy/v1"},
		})
	})

	var refusal error
	if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		refusal = catalog.RegisterLegPricingZones(txCtx, tenant, "line-three-legs", 1, []ports.LegPricingZone{
			{SegmentIndex: 0, Zone: "Z1", Basis: "basis-0"},
			{SegmentIndex: 2, Zone: "Z1", Basis: "basis-2"},
		})
		return refusal
	}); !errors.Is(err, ports.ErrLegPricingZoneWithoutCostBasis) || !errors.Is(refusal, ports.ErrLegPricingZoneWithoutCostBasis) {
		t.Fatalf("没挂依据的段应整笔拒：err = %v", err)
	}
	if zones, err := catalog.LoadLegPricingZones(ctx, tenant, "line-three-legs", 1); err != nil || len(zones) != 0 {
		t.Fatalf("被拒的那一笔落了行：%+v err=%v", zones, err)
	}

	within(t, transactor, ctx, func(txCtx context.Context) error {
		return catalog.RegisterLegPricingZones(txCtx, tenant, "line-three-legs", 1, []ports.LegPricingZone{
			{SegmentIndex: 1, Zone: "Z2", Basis: "basis-1"},
			{SegmentIndex: 0, Zone: "Z1", Basis: "basis-0"},
		})
	})
	zones, err := catalog.LoadLegPricingZones(ctx, tenant, "line-three-legs", 1)
	if err != nil {
		t.Fatalf("读段计价区域：%v", err)
	}
	if len(zones) != 2 || zones[0] != (ports.LegPricingZone{SegmentIndex: 0, Zone: "Z1", Basis: "basis-0"}) ||
		zones[1] != (ports.LegPricingZone{SegmentIndex: 1, Zone: "Z2", Basis: "basis-1"}) {
		t.Fatalf("应按段号升序原样读回，实得 %+v", zones)
	}
	if other, err := catalog.LoadLegPricingZones(ctx, scalar(t, domain.NewTenantID, "tenant-2"), "line-three-legs", 1); err != nil || len(other) != 0 {
		t.Fatalf("别的租户读到了：%+v err=%v", other, err)
	}
	if later, err := catalog.LoadLegPricingZones(ctx, tenant, "line-three-legs", 2); err != nil || len(later) != 0 {
		t.Fatalf("别的线路版本读到了：%+v err=%v", later, err)
	}
}

// Covers: 迁移 0019 头注「登记只增不改」——同一段再登先读即拒、不撞主键，整笔失败，先登的那一行原样留着。
func TestLegPricingZoneOnTheSameSegmentIsNotRegisteredTwice(t *testing.T) {
	catalog, transactor, _ := newNetworkCatalog(t)
	ctx := t.Context()
	tenant := scalar(t, domain.NewTenantID, "tenant-1")

	within(t, transactor, ctx, func(txCtx context.Context) error {
		if err := catalog.RegisterLineVersion(txCtx, tenant, ports.LineDefinitionVersion{
			Code: "line-one-leg", Version: 1, Segments: []string{"conn-a"},
			BusinessTimezone: "Asia/Shanghai", ApplicableScopes: []string{"purpose-export"},
			EffectiveFrom: catalogAsOf.Add(-time.Hour),
		}); err != nil {
			return err
		}
		if err := catalog.RegisterLineCostBases(txCtx, tenant, "line-one-leg", 1, []ports.LineSegmentCostBasis{
			{SegmentIndex: 0, Kind: ports.SupplierBuyPlanBasis, Reference: "plan-buy/v1"},
		}); err != nil {
			return err
		}
		return catalog.RegisterLegPricingZones(txCtx, tenant, "line-one-leg", 1, []ports.LegPricingZone{
			{SegmentIndex: 0, Zone: "Z1", Basis: "basis-first"},
		})
	})

	if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		return catalog.RegisterLegPricingZones(txCtx, tenant, "line-one-leg", 1, []ports.LegPricingZone{
			{SegmentIndex: 0, Zone: "Z2", Basis: "basis-second"},
		})
	}); !errors.Is(err, ports.ErrLegPricingZoneAlreadyRegistered) {
		t.Fatalf("同一段再登应答已登过，实得 %v", err)
	}
	zones, err := catalog.LoadLegPricingZones(ctx, tenant, "line-one-leg", 1)
	if err != nil {
		t.Fatalf("读段计价区域：%v", err)
	}
	if len(zones) != 1 || zones[0] != (ports.LegPricingZone{SegmentIndex: 0, Zone: "Z1", Basis: "basis-first"}) {
		t.Fatalf("先登的那一行应原样留着，实得 %+v", zones)
	}
}

func TestLegPricingZonesRefuseToRunOutsideATransaction(t *testing.T) {
	catalog, _, _ := newNetworkCatalog(t)

	err := catalog.RegisterLegPricingZones(t.Context(),
		scalar(t, domain.NewTenantID, "tenant-1"), "line-x", 1,
		[]ports.LegPricingZone{{SegmentIndex: 0, Zone: "Z1", Basis: "basis-0"}})
	if !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登记应返回 ErrTransactionRequired，实得：%v", err)
	}
}

// Covers: LoadLineLegs 一次交回一页线路版本的逐段成本依据与段计价区域：按（线路、版本）成对归属，不串版本、不串租户；
// 问到的每一版都有一格，没登的那一版两样都空。
func TestLineLegsAnswerOnePageOfLineVersionsAtOnce(t *testing.T) {
	catalog, transactor, _ := newNetworkCatalog(t)
	ctx := t.Context()
	tenant := scalar(t, domain.NewTenantID, "tenant-1")
	other := scalar(t, domain.NewTenantID, "tenant-2")

	line := func(txCtx context.Context, owner domain.TenantID, version int32) error {
		return catalog.RegisterLineVersion(txCtx, owner, ports.LineDefinitionVersion{
			Code: "line-legs", Version: version, Segments: []string{"conn-a", "conn-b"},
			BusinessTimezone: "Asia/Shanghai", ApplicableScopes: []string{"purpose-export"},
			EffectiveFrom: catalogAsOf.Add(time.Duration(version) * time.Hour),
			EffectiveTo:   catalogAsOf.Add(time.Duration(version+1) * time.Hour), HasEffectiveTo: true,
		})
	}
	within(t, transactor, ctx, func(txCtx context.Context) error {
		for _, version := range []int32{1, 2} {
			if err := line(txCtx, tenant, version); err != nil {
				return err
			}
		}
		if err := catalog.RegisterLineCostBases(txCtx, tenant, "line-legs", 1, []ports.LineSegmentCostBasis{
			{SegmentIndex: 1, Kind: ports.InternalPolicyBasis, Reference: "policy/v2"},
			{SegmentIndex: 0, Kind: ports.SupplierBuyPlanBasis, Reference: "plan-buy/v1"},
		}); err != nil {
			return err
		}
		return catalog.RegisterLegPricingZones(txCtx, tenant, "line-legs", 1, []ports.LegPricingZone{
			{SegmentIndex: 0, Zone: "Z1", Basis: "basis-0"},
		})
	})
	within(t, transactor, ctx, func(txCtx context.Context) error {
		if err := line(txCtx, other, 1); err != nil {
			return err
		}
		return catalog.RegisterLineCostBases(txCtx, other, "line-legs", 1, []ports.LineSegmentCostBasis{
			{SegmentIndex: 0, Kind: ports.SupplierBuyPlanBasis, Reference: "other-plan/v1"},
		})
	})

	first := ports.LineVersionKey{Code: "line-legs", Version: 1}
	second := ports.LineVersionKey{Code: "line-legs", Version: 2}
	legs, err := catalog.LoadLineLegs(ctx, tenant, []ports.LineVersionKey{first, second})
	if err != nil {
		t.Fatalf("读逐段明细：%v", err)
	}
	if len(legs) != 2 {
		t.Fatalf("问两版应答两格，实得 %+v", legs)
	}
	got := legs[first]
	if len(got.CostBases) != 2 ||
		got.CostBases[0] != (ports.LineSegmentCostBasis{SegmentIndex: 0, Kind: ports.SupplierBuyPlanBasis, Reference: "plan-buy/v1"}) ||
		got.CostBases[1] != (ports.LineSegmentCostBasis{SegmentIndex: 1, Kind: ports.InternalPolicyBasis, Reference: "policy/v2"}) {
		t.Fatalf("第一版的成本依据应按段号升序、只含本租户的：%+v", got.CostBases)
	}
	if len(got.Zones) != 1 || got.Zones[0] != (ports.LegPricingZone{SegmentIndex: 0, Zone: "Z1", Basis: "basis-0"}) {
		t.Fatalf("第一版的段计价区域走样：%+v", got.Zones)
	}
	if empty := legs[second]; len(empty.CostBases) != 0 || len(empty.Zones) != 0 {
		t.Fatalf("没登的第二版应两样都空：%+v", empty)
	}
	if none, err := catalog.LoadLineLegs(ctx, tenant, nil); err != nil || len(none) != 0 {
		t.Fatalf("不问就不读：%+v err=%v", none, err)
	}
}

// Covers: 两笔同时登同一段——后一笔等前一笔提交之后照常答「已登过」，不撞主键答裸错误；先登的那一行原样留着。
func TestConcurrentLegPricingZonesOnTheSameSegmentAnswerAlreadyRegistered(t *testing.T) {
	catalog, transactor, _ := newNetworkCatalog(t)
	ctx := t.Context()
	tenant := scalar(t, domain.NewTenantID, "SYN-TENANT-01")

	within(t, transactor, ctx, func(txCtx context.Context) error {
		if err := catalog.RegisterLineVersion(txCtx, tenant, ports.LineDefinitionVersion{
			Code: "SYN-LINE-RACE", Version: 1, Segments: []string{"SYN-CONN-A"},
			BusinessTimezone: "Asia/Shanghai", ApplicableScopes: []string{"SYN-SCOPE-01"},
			EffectiveFrom: catalogAsOf.Add(-time.Hour),
		}); err != nil {
			return err
		}
		return catalog.RegisterLineCostBases(txCtx, tenant, "SYN-LINE-RACE", 1, []ports.LineSegmentCostBasis{
			{SegmentIndex: 0, Kind: ports.SupplierBuyPlanBasis, Reference: "SYN-PLAN-BUY/v1"},
		})
	})

	second := make(chan error, 1)
	within(t, transactor, ctx, func(txCtx context.Context) error {
		if err := catalog.RegisterLegPricingZones(txCtx, tenant, "SYN-LINE-RACE", 1, []ports.LegPricingZone{
			{SegmentIndex: 0, Zone: "Z1", Basis: "SYN-BASIS-FIRST"},
		}); err != nil {
			return err
		}
		go func() {
			second <- transactor.WithinTransaction(ctx, func(otherCtx context.Context) error {
				return catalog.RegisterLegPricingZones(otherCtx, tenant, "SYN-LINE-RACE", 1, []ports.LegPricingZone{
					{SegmentIndex: 0, Zone: "Z2", Basis: "SYN-BASIS-SECOND"},
				})
			})
		}()
		// 让另一笔在这一笔提交之前就走到先读那一步。
		time.Sleep(300 * time.Millisecond)
		return nil
	})
	if err := <-second; !errors.Is(err, ports.ErrLegPricingZoneAlreadyRegistered) {
		t.Fatalf("后一笔该答已登过，实得 %v", err)
	}
	zones, err := catalog.LoadLegPricingZones(ctx, tenant, "SYN-LINE-RACE", 1)
	if err != nil || len(zones) != 1 || zones[0].Basis != "SYN-BASIS-FIRST" {
		t.Fatalf("先登的那一行应原样留着：%+v err=%v", zones, err)
	}
}
