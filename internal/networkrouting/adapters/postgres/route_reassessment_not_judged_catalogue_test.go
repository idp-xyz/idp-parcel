package postgres_test

import (
	"context"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// Covers: 只列至今没补上的——同一触发后来判成了的、同一件有不早于它的复核判成了的不列，更早的复核不算补上；按原因筛、按客户收窄、
// 他租户不见，limit 非正拒。
func TestTheNotJudgedRegisterListsOnlyTriggersNothingHasCaughtUpWith(t *testing.T) {
	_, reassessments, transactor, pool := newRouteStores(t)
	ctx := t.Context()
	waiting, caughtUp, sameTrigger, other := routeKey(t, "tenant-1", "parcel-waiting"), routeKey(t, "tenant-1", "parcel-later"),
		routeKey(t, "tenant-1", "parcel-same"), routeKey(t, "tenant-2", "parcel-other")
	within(t, transactor, ctx, func(txCtx context.Context) error {
		for _, record := range []ports.NotJudgedTrigger{
			notJudged(t, waiting, "nj-waiting", ports.NotJudgedFreezeFormUnconfigured),
			notJudged(t, waiting, "nj-position", ports.NotJudgedControlPositionUnavailable),
			notJudged(t, caughtUp, "nj-later", ports.NotJudgedFreezeFormUnconfigured),
			notJudged(t, sameTrigger, "nj-same", ports.NotJudgedFreezeFormUnconfigured),
			notJudged(t, other, "nj-other", ports.NotJudgedFreezeFormUnconfigured),
		} {
			if err := reassessments.RecordNotJudged(txCtx, record); err != nil {
				return err
			}
		}
		return nil
	})
	judged := func(parcel, correlation string, triggerAt *time.Time) {
		t.Helper()
		if _, err := pool.Exec(ctx, `
			INSERT INTO network_routing.route_reassessment
				(tenant_id, correlation_id, customer_account_id, shipment_request_id, acceptance_baseline, declared_parcel_id, service_purpose,
				 conclusion, reviewed_plan, trigger_occurred_at, trigger_control, trigger_location, reassessed_at)
			SELECT tenant_id, $2, customer_account_id, shipment_request_id, acceptance_baseline, declared_parcel_id, service_purpose,
			       'STILL_APPLICABLE', 'SYN-PLAN-1', $3, 'NODE_INTAKE_CONTROL', 'SYN-NODE-1', now()
			  FROM network_routing.route_reassessment_not_judged WHERE declared_parcel_id = $1 LIMIT 1`, parcel, correlation, triggerAt); err != nil {
			t.Fatal(err)
		}
	}
	earlier, later := notJudgedTriggerAt.Add(-time.Hour), notJudgedTriggerAt.Add(time.Hour)
	judged("parcel-waiting", "j-earlier", &earlier)
	judged("parcel-later", "j-later", &later)
	judged("parcel-same", "nj-same", &earlier)

	list := func(raw string, customers customerscope.Visibility) []string {
		t.Helper()
		query, err := ports.ReassessmentNotJudgedPages.DecodeRaw(raw)
		if err != nil {
			t.Fatal(err)
		}
		page, err := reassessments.ListReassessmentsNotJudged(ctx, waiting.TenantID, customers, 10, query)
		if err != nil || int(page.Total) != len(page.Rows) {
			t.Fatalf("总数 %d 行 %d err = %v", page.Total, len(page.Rows), err)
		}
		var found []string
		for _, row := range page.Rows {
			found = append(found, row.CorrelationID)
		}
		return found
	}
	if got := list("", customerscope.All()); len(got) != 2 || got[0] == "nj-later" || got[1] == "nj-later" {
		t.Fatalf("读面 = %v，要那件包裹没补上的两次", got)
	}
	if got := list("reason=FREEZE_FORM_UNCONFIGURED", customerscope.All()); len(got) != 1 || got[0] != "nj-waiting" {
		t.Fatalf("按原因筛 = %v", got)
	}
	if got := list("", customerscope.Visibility{}); len(got) != 0 {
		t.Fatalf("没授客户的看见了 %v", got)
	}
	if _, err := reassessments.ListReassessmentsNotJudged(ctx, waiting.TenantID, customerscope.All(), 0,
		firstPage(t, ports.ReassessmentNotJudgedPages)); err == nil {
		t.Fatal("limit 0 没被拒")
	}
}
