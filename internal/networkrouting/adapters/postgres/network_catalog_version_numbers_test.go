package postgres_test

import (
	"context"
	"slices"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// Covers: 一个对象已占住的版本号按租户与身份读，升序；截止了的旧版照样占着号；服务日历按适用对象（类别加编码）分，
// 同一编码的网点日历与连接日历各数各的；还没登过答空。
func TestTakenCatalogVersionsAreReadPerTenantAndSubject(t *testing.T) {
	catalog, transactor, _ := newNetworkCatalog(t)
	ctx := t.Context()
	tenant := scalar(t, domain.NewTenantID, "tenant-1")
	other := scalar(t, domain.NewTenantID, "tenant-2")
	processing, buffer := 60, 120

	for _, version := range []int32{1, 2} {
		within(t, transactor, ctx, func(txCtx context.Context) error {
			return catalog.RegisterNodeVersion(txCtx, tenant, ports.NodeDefinitionVersion{
				Code: "node-hub", Version: version, BusinessTimezone: "Asia/Shanghai",
				EffectiveFrom: catalogAsOf.Add(time.Duration(version) * time.Hour),
			})
		})
	}
	within(t, transactor, ctx, func(txCtx context.Context) error {
		return catalog.RegisterNodeVersion(txCtx, other, ports.NodeDefinitionVersion{
			Code: "node-hub", Version: 1, BusinessTimezone: "Asia/Shanghai", EffectiveFrom: catalogAsOf,
		})
	})
	within(t, transactor, ctx, func(txCtx context.Context) error {
		return catalog.RegisterServiceCalendarVersion(txCtx, tenant, ports.ServiceCalendarDefinitionVersion{
			TargetKind: ports.TargetNode, TargetCode: "shared-code", Version: 1, EffectiveFrom: catalogAsOf,
			ProcessingMinutes: &processing,
		})
	})
	for _, version := range []int32{1, 2, 3} {
		within(t, transactor, ctx, func(txCtx context.Context) error {
			return catalog.RegisterServiceCalendarVersion(txCtx, tenant, ports.ServiceCalendarDefinitionVersion{
				TargetKind: ports.TargetConnection, TargetCode: "shared-code", Version: version,
				EffectiveFrom: catalogAsOf.Add(time.Duration(version) * time.Hour), BufferMinutes: &buffer,
			})
		})
	}

	cases := []struct {
		name    string
		tenant  domain.TenantID
		subject ports.VersionNumberingSubject
		want    []int32
	}{
		{"网点两版", tenant, ports.VersionNumberingSubject{Family: ports.NumberedNode, Code: "node-hub"}, []int32{1, 2}},
		{"另一租户同名网点", other, ports.VersionNumberingSubject{Family: ports.NumberedNode, Code: "node-hub"}, []int32{1}},
		{"没登过的网点", tenant, ports.VersionNumberingSubject{Family: ports.NumberedNode, Code: "node-none"}, []int32{}},
		{"网点日历", tenant, ports.VersionNumberingSubject{Family: ports.NumberedServiceCalendar, Code: "shared-code", TargetKind: ports.TargetNode}, []int32{1}},
		{"连接日历", tenant, ports.VersionNumberingSubject{Family: ports.NumberedServiceCalendar, Code: "shared-code", TargetKind: ports.TargetConnection}, []int32{1, 2, 3}},
		{"没登过的线路", tenant, ports.VersionNumberingSubject{Family: ports.NumberedLine, Code: "node-hub"}, []int32{}},
	}
	for _, test := range cases {
		got, err := catalog.TakenCatalogVersions(ctx, test.tenant, test.subject)
		if err != nil || got == nil || !slices.Equal(got, test.want) {
			t.Fatalf("%s：taken=%v err=%v，want %v", test.name, got, err, test.want)
		}
	}
	if _, err := catalog.TakenCatalogVersions(ctx, tenant,
		ports.VersionNumberingSubject{Family: ports.NumberedServiceCalendar, Code: "shared-code"}); err == nil {
		t.Fatal("服务日历没给适用对象类别，想要报错")
	}
}

// Covers: 「已截止」一维按此刻筛在读口上：ended=false 只列区间终点未到的（当前版与未来版），ended=true 只列已截止的
// 旧版；total 随筛选一起数。停运与恢复看解除时刻。
func TestCatalogueListsFilterEndedVersions(t *testing.T) {
	catalog, transactor, _ := newNetworkCatalog(t)
	ctx := t.Context()
	tenant := scalar(t, domain.NewTenantID, "tenant-1")
	past := time.Now().UTC().Add(-72 * time.Hour).Truncate(time.Second)
	// 按版本先后登：新版登进来才把旧版截止，先登大版本再登小版本会留下两版同时没截止，登记口拒。
	starts := []time.Time{past, past.Add(24 * time.Hour), time.Now().UTC().Add(240 * time.Hour).Truncate(time.Second)}
	for index, from := range starts {
		within(t, transactor, ctx, func(txCtx context.Context) error {
			return catalog.RegisterNodeVersion(txCtx, tenant, ports.NodeDefinitionVersion{
				Code: "node-hub", Version: int32(index + 1), BusinessTimezone: "Asia/Shanghai", EffectiveFrom: from,
			})
		})
	}
	versionsOf := func(ended string) ([]int32, int64) {
		t.Helper()
		query, err := ports.NodeVersionCatalogue.DecodeRaw("ended=" + ended)
		if err != nil {
			t.Fatalf("解出 ended=%s：%v", ended, err)
		}
		page, err := catalog.ListNodeVersions(ctx, tenant, 10, query)
		if err != nil {
			t.Fatalf("上列 ended=%s：%v", ended, err)
		}
		var versions []int32
		for _, row := range page.Rows {
			versions = append(versions, row.Version)
		}
		return versions, page.Total
	}
	if versions, total := versionsOf("false"); !slices.Equal(versions, []int32{2, 3}) || total != 2 {
		t.Fatalf("没截止的：%v total=%d，want [2 3] 2", versions, total)
	}
	if versions, total := versionsOf("true"); !slices.Equal(versions, []int32{1}) || total != 1 {
		t.Fatalf("已截止的：%v total=%d，want [1] 1", versions, total)
	}

	lifted := past.Add(time.Hour)
	within(t, transactor, ctx, func(txCtx context.Context) error {
		return catalog.RegisterAvailabilityAdjustment(txCtx, tenant, ports.AvailabilityAdjustmentStatement{
			Code: "adj-1", Version: 1, TargetKind: ports.TargetNode, TargetCode: "node-hub",
			Kind: ports.AdjustmentSuspension, Source: "notice-1", EffectiveAt: past, LiftedAt: lifted, HasLiftedAt: true,
		})
	})
	within(t, transactor, ctx, func(txCtx context.Context) error {
		return catalog.RegisterAvailabilityAdjustment(txCtx, tenant, ports.AvailabilityAdjustmentStatement{
			Code: "adj-2", Version: 1, TargetKind: ports.TargetNode, TargetCode: "node-hub",
			Kind: ports.AdjustmentSuspension, Source: "notice-2", EffectiveAt: past,
		})
	})
	query, err := ports.AvailabilityAdjustmentCatalogue.DecodeRaw("ended=false")
	if err != nil {
		t.Fatal(err)
	}
	page, err := catalog.ListAvailabilityAdjustments(ctx, tenant, 10, query)
	if err != nil || len(page.Rows) != 1 || page.Rows[0].Code != "adj-2" {
		t.Fatalf("没解除的调整：err=%v rows=%+v，want 只有 adj-2", err, page.Rows)
	}

	// adj-2 再登一版写上解除时间：当前陈述是第 2 版、已解除，没写解除时间的第 1 版被它接替，也不再算没截止。
	within(t, transactor, ctx, func(txCtx context.Context) error {
		return catalog.RegisterAvailabilityAdjustment(txCtx, tenant, ports.AvailabilityAdjustmentStatement{
			Code: "adj-2", Version: 2, TargetKind: ports.TargetNode, TargetCode: "node-hub",
			Kind: ports.AdjustmentSuspension, Source: "notice-2", EffectiveAt: past, LiftedAt: lifted, HasLiftedAt: true,
		})
	})
	page, err = catalog.ListAvailabilityAdjustments(ctx, tenant, 10, query)
	if err != nil || len(page.Rows) != 0 {
		t.Fatalf("接替之后没解除的调整：err=%v rows=%+v，want 一条也没有", err, page.Rows)
	}
	endedQuery, err := ports.AvailabilityAdjustmentCatalogue.DecodeRaw("ended=true")
	if err != nil {
		t.Fatal(err)
	}
	if page, err = catalog.ListAvailabilityAdjustments(ctx, tenant, 10, endedQuery); err != nil || page.Total != 3 {
		t.Fatalf("已解除或被接替的调整：err=%v total=%d，want 3", err, page.Total)
	}
}
