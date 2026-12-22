package postgres_test

import (
	"context"
	"fmt"
	"net/url"
	"reflect"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件对真实 PostgreSQL 证手工登记两张表单的挑选册：开着的末端派送任务（揽收任务、结束了的任务与他租户的不列，货聚成升序一列）
// 与有妥投的派送尝试（一件妥投都没有的不列，待确认之后更正成妥投的算，逐件结果取更正那一格）；两册都过 ADR-0144 那套翻页用例。

func pickerDispatchTask(t *testing.T, tenant, task string, kind domain.DispatchTaskKind, openedAt time.Time, objects ...string) ports.DispatchTaskRecord {
	t.Helper()
	members := make([]domain.CarriedObjectReference, 0, len(objects))
	for _, object := range objects {
		members = append(members, segmentRef(t, domain.NewCarriedObjectReference, object))
	}
	opened, err := domain.OpenDispatchTask(domain.DispatchTaskSpec{
		TenantID:   segmentRef(t, domain.NewTenantID, tenant),
		Task:       segmentRef(t, domain.NewDispatchTaskReference, task),
		Kind:       kind,
		Objects:    members,
		Place:      segmentRef(t, domain.NewAttemptPlaceReference, "DPR-1:SYN-TENANT-01/SYN-REQ-1/DELIVERY_PLACE/baseline"),
		WindowFrom: openedAt.Add(time.Hour),
		WindowTo:   openedAt.Add(5 * time.Hour),
		Conditions: segmentRef(t, domain.NewServiceConditionReference, "CLO-0123456789abcdef"),
		OpenedAt:   openedAt,
	})
	if err != nil {
		t.Fatalf("建立任务 %s：%v", task, err)
	}
	return ports.DispatchTaskRecord{
		Key:        dispatchTaskKeyFixture(t, tenant, task),
		Task:       opened,
		RecordedAt: openedAt.Add(time.Minute),
	}
}

func pickerDeliveredAttempt(t *testing.T, index int, attemptID, object string, at time.Time) ports.DeliveryAttemptRecord {
	t.Helper()
	attempt := pagedPendingAttempt(t, index, attemptID, object, at)
	delivered, err := domain.FormDeliveryAttemptResult(attempt, deliveryValue(t, domain.NewCarriedObjectReference, object),
		domain.ObjectDelivered, domain.AttemptResultBasisReference{}, at)
	if err != nil {
		t.Fatalf("构造妥投：%v", err)
	}
	return ports.DeliveryAttemptRecord{
		Key:        ports.DeliveryAttemptKey{TenantID: attempt.TenantID(), Attempt: attempt.Attempt()},
		Attempt:    attempt,
		Results:    []domain.DeliveryAttemptResult{delivered},
		RecordedAt: at,
	}
}

func TestManualEntryPickerRegistersPageWithoutRepeatsOrGaps(t *testing.T) {
	t.Run("open-delivery-task", func(t *testing.T) {
		stores := newReviewCatalogueStores(t)
		tasks, err := adapter.NewDispatchTasks(stores.db)
		if err != nil {
			t.Fatalf("任务登记库：%v", err)
		}
		checkPagedRegister(t, pagedRegister[ports.OpenDeliveryTaskRow]{
			catalogue: ports.OpenDeliveryTaskPages,
			add: func(index int) string {
				task := fmt.Sprintf("SYN-TASK-%d", index)
				mustSaveDispatchTask(t, stores.transactor, t.Context(), tasks,
					pickerDispatchTask(t, pagedTenant, task, domain.DeliveryDispatch, pagedAt.Add(time.Duration(index)*time.Minute),
						fmt.Sprintf("SYN-PARCEL-%d", index)))
				return task
			},
			list: func(tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.OpenDeliveryTaskRow], error) {
				return stores.catalogue.ListOpenDeliveryTasks(t.Context(), tenant, customerscope.All(), limit, query)
			},
			key:           func(row ports.OpenDeliveryTaskRow) string { return row.Task },
			newestFirst:   true,
			alternateSort: "windowFrom",
			totals: map[string]pagedTotal{
				"q 命中任务":    {url.Values{"q": {"syn-task-3"}}, 1},
				"q 命中货":     {url.Values{"q": {"syn-parcel-4"}}, 1},
				"q 命中收件地点":  {url.Values{"q": {"delivery_place"}}, 6},
				"q 的 % 按字面": {url.Values{"q": {"%"}}, 0},
			},
		})
	})

	t.Run("delivered-attempt", func(t *testing.T) {
		rig := newCorrectionRig(t)
		checkPagedRegister(t, pagedRegister[ports.DeliveredAttemptRow]{
			catalogue: ports.DeliveredAttemptPages,
			add: func(index int) string {
				attempt := fmt.Sprintf("SYN-ATT-%d", index)
				record := pickerDeliveredAttempt(t, index, attempt, fmt.Sprintf("SYN-PARCEL-%d", index),
					pagedAt.Add(time.Duration(index)*time.Minute))
				mustWithinDeliveryTransaction(t, rig.transactor, t.Context(), func(txCtx context.Context) error {
					_, err := rig.deliveries.Save(txCtx, record)
					return err
				})
				return attempt
			},
			list: func(tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[ports.DeliveredAttemptRow], error) {
				return rig.catalogue.ListDeliveredAttempts(t.Context(), tenant, customerscope.All(), limit, query)
			},
			key:           func(row ports.DeliveredAttemptRow) string { return row.Attempt },
			newestFirst:   true,
			alternateSort: "plannedFrom",
			totals: map[string]pagedTotal{
				"q 命中尝试":    {url.Values{"q": {"syn-att-2"}}, 1},
				"q 命中任务":    {url.Values{"q": {"syn-task-5"}}, 1},
				"q 命中货":     {url.Values{"q": {"syn-parcel-6"}}, 1},
				"q 的 % 按字面": {url.Values{"q": {"%"}}, 0},
			},
		})
	})
}

func TestOnlyOpenDeliveryTasksOfThisTenantAreListedWithTheirGoodsInOrder(t *testing.T) {
	stores := newReviewCatalogueStores(t)
	tasks, err := adapter.NewDispatchTasks(stores.db)
	if err != nil {
		t.Fatalf("任务登记库：%v", err)
	}
	ctx := t.Context()
	save := func(record ports.DispatchTaskRecord) { mustSaveDispatchTask(t, stores.transactor, ctx, tasks, record) }
	save(pickerDispatchTask(t, pagedTenant, "SYN-TASK-OPEN", domain.DeliveryDispatch, pagedAt, "SYN-PARCEL-B", "SYN-PARCEL-A"))
	save(pickerDispatchTask(t, pagedTenant, "SYN-TASK-PICKUP", domain.PickupDispatch, pagedAt, "SYN-PARCEL-C"))
	save(pickerDispatchTask(t, "SYN-TENANT-99", "SYN-TASK-OTHER", domain.DeliveryDispatch, pagedAt, "SYN-PARCEL-D"))
	// 任务登记库的 Save 只首登、撞键答已建立，结束了的任务以结束的样子首登一行即可。
	closed := pickerDispatchTask(t, pagedTenant, "SYN-TASK-DONE", domain.DeliveryDispatch, pagedAt, "SYN-PARCEL-E")
	completed, err := closed.Task.Complete(segmentRef(t, domain.NewTaskClosureBasisReference, "SYN-CLOSURE/delivered"), pagedAt.Add(time.Hour))
	if err != nil {
		t.Fatalf("结束任务：%v", err)
	}
	closed.Task = completed
	save(closed)

	rows, err := rowsOf(stores.catalogue.ListOpenDeliveryTasks(ctx, deliveryValue(t, domain.NewTenantID, pagedTenant), customerscope.All(), 10,
		firstPage(t, ports.OpenDeliveryTaskPages)))
	if err != nil {
		t.Fatalf("上列：%v", err)
	}
	if len(rows) != 1 || rows[0].Task != "SYN-TASK-OPEN" || !reflect.DeepEqual(rows[0].Objects, []string{"SYN-PARCEL-A", "SYN-PARCEL-B"}) ||
		rows[0].Conditions != "CLO-0123456789abcdef" || !rows[0].WindowFrom.Equal(pagedAt.Add(time.Hour)) {
		t.Fatalf("应只列开着的那一项、货升序：%+v", rows)
	}
}

func TestAnAttemptIsListedOnceOneOfItsGoodsIsDeliveredEvenAfterACorrection(t *testing.T) {
	rig := newCorrectionRig(t)
	ctx := t.Context()
	save := func(record ports.DeliveryAttemptRecord) {
		mustWithinDeliveryTransaction(t, rig.transactor, ctx, func(txCtx context.Context) error {
			_, err := rig.deliveries.Save(txCtx, record)
			return err
		})
	}
	save(storedDeliveryAttemptRecord(t, "tenant-a", "attempt-refused", map[string]string{"parcel-1": "no-one-home"}))
	pendingOnly := pendingDeliveryRecord(t, "tenant-a", "attempt-pending")
	pendingOnly.Results = pendingOnly.Results[:0:0]
	for _, result := range pendingDeliveryRecord(t, "tenant-a", "attempt-pending").Results {
		if result.Object().String() == "parcel-2" {
			pendingOnly.Results = append(pendingOnly.Results, result)
		}
	}
	save(pendingOnly)
	save(storedDeliveryAttemptRecord(t, "tenant-a", "attempt-mixed", map[string]string{"parcel-1": "", "parcel-2": "no-one-home"}))

	tenant := deliveryValue(t, domain.NewTenantID, "tenant-a")
	list := func() []ports.DeliveredAttemptRow {
		t.Helper()
		rows, err := rowsOf(rig.catalogue.ListDeliveredAttempts(ctx, tenant, customerscope.All(), 10, firstPage(t, ports.DeliveredAttemptPages)))
		if err != nil {
			t.Fatalf("上列：%v", err)
		}
		return rows
	}
	rows := list()
	if len(rows) != 1 || rows[0].Attempt != "attempt-mixed" || !reflect.DeepEqual(rows[0].Results, []ports.DeliveredAttemptObjectResult{
		{Object: "parcel-1", Outcome: "DELIVERED"}, {Object: "parcel-2", Outcome: "NO_ONE_TO_RECEIVE"},
	}) {
		t.Fatalf("应只列有一件妥投的那一次、逐件结果升序：%+v", rows)
	}

	mustWithinDeliveryTransaction(t, rig.transactor, ctx, func(txCtx context.Context) error {
		target, found, err := rig.deliveryCorrections.LoadForCorrection(txCtx, pendingOnly.Key,
			deliveryValue(t, domain.NewCarriedObjectReference, "parcel-2"))
		if err != nil || !found {
			t.Fatalf("load: found=%v err=%v", found, err)
		}
		_, err = rig.deliveryCorrections.Save(txCtx, deliveryCorrectionOf(t, target, domain.ObjectDelivered, ""))
		return err
	})
	rows = list()
	if len(rows) != 2 {
		t.Fatalf("更正成妥投之后应列两次尝试：%+v", rows)
	}
	for _, row := range rows {
		if row.Attempt == "attempt-pending" &&
			!reflect.DeepEqual(row.Results, []ports.DeliveredAttemptObjectResult{{Object: "parcel-2", Outcome: "DELIVERED"}}) {
			t.Fatalf("更正过的那一件应取更正那一格：%+v", row.Results)
		}
	}
}
