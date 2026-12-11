package postgres_test

import (
	"context"
	"testing"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// Covers: 迁移 0041 的三本判断册——初始路由、未形成登记与可达性判断各记这一判圈线路所用的服务产品，原样读回；没有产品可圈
// 的判断落 NULL、读回零值，与这一列落地之前的行同形。
func TestEachJudgmentRegisterKeepsTheProductItScopedLinesBy(t *testing.T) {
	routes, _, transactor, _ := newRouteStores(t)
	ctx := t.Context()
	express := scalar(t, domain.NewServiceProductReference, "SYN-PRODUCT-EXPRESS")

	withProduct := routeKey(t, "tenant-1", "parcel-1")
	saveRoute(t, transactor, ctx, routes, ports.InitialRouteRecord{
		Key: withProduct, Plan: formedPlan(t, withProduct, "RPV-0001"), HasPlan: true, ServiceProduct: express,
	})
	without := routeKey(t, "tenant-1", "parcel-2")
	saveRoute(t, transactor, ctx, routes, ports.InitialRouteRecord{
		Key: without, NoRoute: noRouteJudgment(t, without), HasNoRoute: true,
	})
	for key, want := range map[domain.InitialRouteJudgmentKey]string{withProduct: "SYN-PRODUCT-EXPRESS", without: ""} {
		found, present, err := routes.FindByKey(ctx, key)
		if err != nil || !present || found.ServiceProduct.String() != want {
			t.Fatalf("初始路由 %s 读回产品 = %q（present=%v err=%v），want %q",
				key.DeclaredParcelID, found.ServiceProduct.String(), present, err, want)
		}
	}

	stalled := routeKey(t, "tenant-1", "parcel-3")
	registered := notFormed(t, stalled, "acceptance/decision-1", ports.NotFormedEvidenceNotConfigured)
	registered.ServiceProduct = express
	within(t, transactor, ctx, func(txCtx context.Context) error {
		return routes.RecordNotFormed(txCtx, registered)
	})
	read, present, err := routes.FindNotFormed(ctx, stalled)
	if err != nil || !present || read.ServiceProduct.String() != "SYN-PRODUCT-EXPRESS" {
		t.Fatalf("未形成登记读回产品 = %q（present=%v err=%v）", read.ServiceProduct.String(), present, err)
	}
	// 同一判断键再停一次按最新一次改写，产品随之：那一判没有产品可圈，读回零值。
	later := notFormed(t, stalled, "acceptance/decision-2", ports.NotFormedEvidenceNotConfigured)
	within(t, transactor, ctx, func(txCtx context.Context) error {
		return routes.RecordNotFormed(txCtx, later)
	})
	if read, _, err := routes.FindNotFormed(ctx, stalled); err != nil || read.ServiceProduct.Valid() {
		t.Fatalf("改写后产品 = %q err=%v，want 零值", read.ServiceProduct.String(), err)
	}

	judgments, judgmentTransactor := newJudgments(t)
	correlation := scalar(t, domain.NewRequestCorrelationID, "corr-product")
	judged := record(t, "tenant-a")
	judged.ServiceProduct = express
	within(t, judgmentTransactor, ctx, func(txCtx context.Context) error {
		_, err := judgments.Save(txCtx, correlation, judged)
		return err
	})
	found, exists, err := judgments.FindByCorrelation(ctx, judged.Key.TenantID, correlation)
	if err != nil || !exists || found.ServiceProduct.String() != "SYN-PRODUCT-EXPRESS" {
		t.Fatalf("可达性判断读回产品 = %q（exists=%v err=%v）", found.ServiceProduct.String(), exists, err)
	}
}
