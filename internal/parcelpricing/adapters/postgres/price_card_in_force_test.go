package postgres_test

import (
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// 本文件对真实 PostgreSQL 16 证在用价卡解析读口（票 sa-cc/11 裁决 3）的三格封闭：唯一命中交回方案、
// 零命中答未配置、多于一版答适用冲突并列出候选——不挑、不排序、不种任何优先级。夹具全部为合成价卡
// （S 级），零生产默认。

func resolveInForce(t *testing.T, catalog ports.PriceCardInForceResolver, tenant string, direction domain.PricingDirection, purpose domain.PricingPurpose, at time.Time) ports.PriceCardInForceResolution {
	t.Helper()
	resolution, err := catalog.ResolveInForce(t.Context(),
		evaluationValue(t, domain.NewTenantID, tenant),
		evaluationValue(t, domain.NewPricingScopeID, "scope-1"),
		direction, purpose, at, domain.ServiceProductReference{})
	if err != nil {
		t.Fatalf("解析在用价卡：%v", err)
	}
	return resolution
}

// TestInForcePriceCardResolvesTheOnlyApplicableVersion 证唯一命中：交回的方案就是登记的那一版，读回经
// 领域整图重验。
func TestInForcePriceCardResolvesTheOnlyApplicableVersion(t *testing.T) {
	catalog, transactor := newPriceCards(t)
	ctx := t.Context()

	plan := catalogPlan(t, "plan-buy", "v1", domain.PricingDirectionBuy, "12")
	registerCard(t, catalog, transactor, ctx, cardRegistration(t, "tenant-a", plan))

	resolution := resolveInForce(t, catalog, "tenant-a", domain.PricingDirectionBuy, domain.PricingPurposeSupplierCost, catalogAsOf)
	if resolution.Outcome != ports.PriceCardVersionInForce {
		t.Fatalf("outcome = %s, 想要 IN_FORCE", resolution.Outcome)
	}
	if !resolution.Plan.Reference().SameIdentity(plan.Reference()) || resolution.Plan.ContentDigest() != plan.ContentDigest() {
		t.Fatalf("交回的方案不是登记的那一版：%s@%s", resolution.Plan.Reference().ID(), resolution.Plan.Reference().Version())
	}
	if len(resolution.Candidates) != 0 {
		t.Fatalf("唯一命中不该带候选：%v", resolution.Candidates)
	}
}

// TestInForcePriceCardAnswersNotConfiguredHonestly 证零命中的三种来路都答未配置：册上没卡、只有另一方向
// 的卡、卡在但时点落在适用期外。三种都不是错误——缺的是价卡。
func TestInForcePriceCardAnswersNotConfiguredHonestly(t *testing.T) {
	catalog, transactor := newPriceCards(t)
	ctx := t.Context()

	if got := resolveInForce(t, catalog, "tenant-a", domain.PricingDirectionBuy, domain.PricingPurposeSupplierCost, catalogAsOf); got.Outcome != ports.PriceCardNotConfigured {
		t.Fatalf("空册 outcome = %s, 想要 NOT_CONFIGURED", got.Outcome)
	}

	registerCard(t, catalog, transactor, ctx,
		cardRegistration(t, "tenant-a", catalogPlan(t, "plan-sell", "v1", domain.PricingDirectionSell, "10")))
	if got := resolveInForce(t, catalog, "tenant-a", domain.PricingDirectionBuy, domain.PricingPurposeSupplierCost, catalogAsOf); got.Outcome != ports.PriceCardNotConfigured {
		t.Fatalf("只有 SELL 卡时 BUY 侧 outcome = %s, 想要 NOT_CONFIGURED", got.Outcome)
	}

	registerCard(t, catalog, transactor, ctx,
		cardRegistration(t, "tenant-a", catalogPlan(t, "plan-buy", "v1", domain.PricingDirectionBuy, "12")))
	outside := time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)
	if got := resolveInForce(t, catalog, "tenant-a", domain.PricingDirectionBuy, domain.PricingPurposeSupplierCost, outside); got.Outcome != ports.PriceCardNotConfigured {
		t.Fatalf("适用期外 outcome = %s, 想要 NOT_CONFIGURED", got.Outcome)
	}
	if got := resolveInForce(t, catalog, "tenant-b", domain.PricingDirectionBuy, domain.PricingPurposeSupplierCost, catalogAsOf); got.Outcome != ports.PriceCardNotConfigured {
		t.Fatalf("别的租户 outcome = %s, 想要 NOT_CONFIGURED（ADR-0003 隔离）", got.Outcome)
	}
}

// TestInForcePriceCardRefusesToChooseBetweenApplicableVersions 证多于一版同时适用答适用冲突：两张不同身份的
// BUY 卡都在期内，候选把两版都列出来，方案一格为空——不挑金额低的、不挑后登记的。
func TestInForcePriceCardRefusesToChooseBetweenApplicableVersions(t *testing.T) {
	catalog, transactor := newPriceCards(t)
	ctx := t.Context()

	first := catalogPlan(t, "plan-buy-a", "v1", domain.PricingDirectionBuy, "12")
	second := catalogPlan(t, "plan-buy-b", "v1", domain.PricingDirectionBuy, "9")
	registerCard(t, catalog, transactor, ctx, cardRegistration(t, "tenant-a", first))
	registerCard(t, catalog, transactor, ctx, cardRegistration(t, "tenant-a", second))

	resolution := resolveInForce(t, catalog, "tenant-a", domain.PricingDirectionBuy, domain.PricingPurposeSupplierCost, catalogAsOf)
	if resolution.Outcome != ports.PriceCardApplicabilityConflict {
		t.Fatalf("outcome = %s, 想要 APPLICABILITY_CONFLICT", resolution.Outcome)
	}
	if resolution.Plan.Reference().ID() != "" {
		t.Fatalf("冲突不该交回任何一版方案，交回了 %s", resolution.Plan.Reference().ID())
	}
	if len(resolution.Candidates) != 2 ||
		!resolution.Candidates[0].SameIdentity(first.Reference()) ||
		!resolution.Candidates[1].SameIdentity(second.Reference()) {
		t.Fatalf("候选没把两版都列出来：%v", resolution.Candidates)
	}
}

// TestInForcePriceCardTreatsTwoVersionsOfOnePlanAsConflict 证同一方案身份两版同时适用同样是冲突：发布责任方
// 没完成替代关系，本口不替它挑一版（与 LoadApplicable 交回 ErrAmbiguousPriceCard 同一理由，这里按封闭结果答）。
func TestInForcePriceCardTreatsTwoVersionsOfOnePlanAsConflict(t *testing.T) {
	catalog, transactor := newPriceCards(t)
	ctx := t.Context()

	registerCard(t, catalog, transactor, ctx,
		cardRegistration(t, "tenant-a", catalogPlan(t, "plan-buy", "v1", domain.PricingDirectionBuy, "12")))
	registerCard(t, catalog, transactor, ctx,
		cardRegistration(t, "tenant-a", catalogPlan(t, "plan-buy", "v2", domain.PricingDirectionBuy, "13")))

	resolution := resolveInForce(t, catalog, "tenant-a", domain.PricingDirectionBuy, domain.PricingPurposeSupplierCost, catalogAsOf)
	if resolution.Outcome != ports.PriceCardApplicabilityConflict {
		t.Fatalf("outcome = %s, 想要 APPLICABILITY_CONFLICT", resolution.Outcome)
	}
	if len(resolution.Candidates) != 2 {
		t.Fatalf("候选数 = %d, 想要 2", len(resolution.Candidates))
	}
}

// TestInForcePriceCardRejectsBlankKey 证键缺席是调用方错误，不是「未配置」：空租户或零时点答 error。
func TestInForcePriceCardRejectsBlankKey(t *testing.T) {
	catalog, _ := newPriceCards(t)

	if _, err := catalog.ResolveInForce(t.Context(), domain.TenantID{},
		evaluationValue(t, domain.NewPricingScopeID, "scope-1"),
		domain.PricingDirectionBuy, domain.PricingPurposeSupplierCost, catalogAsOf, domain.ServiceProductReference{}); err == nil {
		t.Fatalf("空租户被接受了")
	}
	if _, err := catalog.ResolveInForce(t.Context(), evaluationValue(t, domain.NewTenantID, "tenant-a"),
		evaluationValue(t, domain.NewPricingScopeID, "scope-1"),
		domain.PricingDirectionBuy, domain.PricingPurposeSupplierCost, time.Time{}, domain.ServiceProductReference{}); err == nil {
		t.Fatalf("零时点被接受了")
	}
}

// TestInForcePriceCardAmongAgreedCardsOnlyLooksAtThoseCards 证收窄选卡：只写方案标识认该方案任一版，写成「方案@版本」只认
// 那一版；没点名的卡不进候选；点名的卡一张都不在用答未配置。
func TestInForcePriceCardAmongAgreedCardsOnlyLooksAtThoseCards(t *testing.T) {
	catalog, transactor := newPriceCards(t)
	ctx := t.Context()

	registerCard(t, catalog, transactor, ctx,
		cardRegistration(t, "tenant-a", catalogPlan(t, "plan-buy-a", "v1", domain.PricingDirectionBuy, "12")))
	registerCard(t, catalog, transactor, ctx,
		cardRegistration(t, "tenant-a", catalogPlan(t, "plan-buy-a", "v2", domain.PricingDirectionBuy, "13")))
	registerCard(t, catalog, transactor, ctx,
		cardRegistration(t, "tenant-a", catalogPlan(t, "plan-buy-b", "v1", domain.PricingDirectionBuy, "9")))

	among := func(cards ...string) ports.PriceCardInForceResolution {
		t.Helper()
		resolution, err := catalog.ResolveInForceAmong(ctx,
			evaluationValue(t, domain.NewTenantID, "tenant-a"),
			evaluationValue(t, domain.NewPricingScopeID, "scope-1"),
			domain.PricingDirectionBuy, domain.PricingPurposeSupplierCost, catalogAsOf, domain.ServiceProductReference{}, cards)
		if err != nil {
			t.Fatalf("在约定的卡里解析：%v", err)
		}
		return resolution
	}
	if got := among("plan-buy-a@v2"); got.Outcome != ports.PriceCardVersionInForce || got.Plan.Reference().Version() != "v2" {
		t.Fatalf("钉版本 outcome = %s 版本 %q，想要 IN_FORCE v2", got.Outcome, got.Plan.Reference().Version())
	}
	if got := among("plan-buy-b"); got.Outcome != ports.PriceCardVersionInForce || got.Plan.Reference().ID() != "plan-buy-b" {
		t.Fatalf("只写方案 outcome = %s 方案 %q，想要 IN_FORCE plan-buy-b", got.Outcome, got.Plan.Reference().ID())
	}
	if got := among("plan-buy-a"); got.Outcome != ports.PriceCardApplicabilityConflict || len(got.Candidates) != 2 {
		t.Fatalf("只写方案而两版都在用 outcome = %s 候选 %d，想要 APPLICABILITY_CONFLICT 两条", got.Outcome, len(got.Candidates))
	}
	if got := among("plan-buy-c"); got.Outcome != ports.PriceCardNotConfigured {
		t.Fatalf("约定的卡不在册 outcome = %s，想要 NOT_CONFIGURED", got.Outcome)
	}
}

// TestThePriceCardOfAPlanFollowsTheClosure 证按方案问某一刻选得中的那一版（渠道择优取数登记上的采购价卡）：不锁版本时两版都
// 选得中答适用冲突，不挑新的那一版；旧版退役之后认后继；锁定的那一版退役后答未配置，不退回后继；别的方案的卡不进来。
func TestThePriceCardOfAPlanFollowsTheClosure(t *testing.T) {
	catalog, transactor := newPriceCards(t)
	// 方向与目的不在这一问里：问的人点名了方案，夹具借现成的销售卡构造。
	predecessor := catalogPlanWithPeriod(t, "SYN-PLAN-FOLLOW", "v1", domain.PricingDirectionSell, "5.00", overlapJune, time.Time{})
	successor := catalogPlanWithPeriod(t, "SYN-PLAN-FOLLOW", "v2", domain.PricingDirectionSell, "6.00", overlapJanuary, time.Time{})
	registerOverlapCard(t, catalog, transactor, predecessor)
	registerOverlapCard(t, catalog, transactor, successor)
	registerOverlapCard(t, catalog, transactor, catalogPlanWithPeriod(t, "SYN-PLAN-OTHER", "v1", domain.PricingDirectionSell, "1.00", overlapJanuary, time.Time{}))
	at := overlapJuly.AddDate(0, 6, 0)
	resolve := func(version string) ports.PriceCardInForceResolution {
		t.Helper()
		resolution, err := catalog.ResolvePlanAt(t.Context(), overlapTenant(t), "SYN-PLAN-FOLLOW", version, at)
		if err != nil {
			t.Fatalf("按方案解析 %q：%v", version, err)
		}
		return resolution
	}

	if got := resolve(""); got.Outcome != ports.PriceCardApplicabilityConflict || len(got.Candidates) != 2 {
		t.Fatalf("两版都选得中 outcome = %s 候选 %d，想要 APPLICABILITY_CONFLICT 两条", got.Outcome, len(got.Candidates))
	}
	if got := resolve("v1"); got.Outcome != ports.PriceCardVersionInForce || got.Plan.Reference().Version() != "v1" {
		t.Fatalf("锁定 v1 outcome = %s，想要 IN_FORCE v1", got.Outcome)
	}

	retirePredecessor(t, catalog, transactor, predecessor, successor)
	if got := resolve(""); got.Outcome != ports.PriceCardVersionInForce || got.Plan.Reference().ID() != "SYN-PLAN-FOLLOW" || got.Plan.Reference().Version() != "v2" {
		t.Fatalf("退役之后不锁版本 outcome = %s，想要 IN_FORCE v2", got.Outcome)
	}
	if got := resolve("v1"); got.Outcome != ports.PriceCardNotConfigured {
		t.Fatalf("锁定的 v1 退役之后 outcome = %s，想要 NOT_CONFIGURED", got.Outcome)
	}
	if _, err := catalog.ResolvePlanAt(t.Context(), overlapTenant(t), "", "", at); err == nil {
		t.Fatal("空方案被接受了")
	}
}
