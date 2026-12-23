package postgres_test

import (
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件对真实 PostgreSQL 16 证久等不决的委托：不论在等谁都列、带上在等谁与从何时起等，决定了的、等得还不够久的、他租户的与作用域外
// 客户的不列。
func TestUndecidedRequestsListEveryoneStillWaitingWithWhoTheyWaitOn(t *testing.T) {
	fixture := newStalledFixture(t)
	seed := func(tenant, customer, key, requestID string, offset time.Duration, advance func(domain.ShipmentRequest) domain.ShipmentRequest) {
		seedAdvanced(t, fixture.repository, fixture.transactor, tenant, customer, key, requestID, submittedAtFixture.Add(offset), advance)
	}
	seed("tenant-1", "customer-1", "wait-silent", "REQ-WAIT-1", 0, nil)
	seed("tenant-1", "customer-2", "wait-review", "REQ-WAIT-2", time.Minute, func(request domain.ShipmentRequest) domain.ShipmentRequest {
		return awaitReview(t, request, "wait-review")
	})
	seed("tenant-1", "customer-1", "wait-reviewed", "REQ-WAIT-3", 2*time.Minute, func(request domain.ShipmentRequest) domain.ShipmentRequest {
		reviewed, err := awaitReview(t, request, "wait-reviewed").CompleteManualReview(completedReview(t))
		if err != nil {
			t.Fatalf("录复核完成：%v", err)
		}
		return reviewed
	})
	seed("tenant-1", "customer-1", "wait-retry", "REQ-WAIT-4", 3*time.Minute, func(request domain.ShipmentRequest) domain.ShipmentRequest {
		return awaitInternalRetry(t, request, "wait-retry")
	})
	fixture.recordAttemptAt(t, "tenant-1", "customer-1", "wait-retry", "CONT-W", submittedAtFixture.Add(5*time.Minute))
	seed("tenant-1", "customer-1", "wait-accepted", "REQ-WAIT-5", 0, nil)
	markRequestState(t, fixture.pool, "wait-accepted", domain.ShipmentRequestAccepted)
	seed("tenant-1", "customer-1", "wait-recent", "REQ-WAIT-6", 9*time.Hour, nil)
	seed("tenant-2", "customer-1", "wait-foreign", "REQ-WAIT-7", 0, nil)
	seed("tenant-1", "customer-3", "wait-unseen", "REQ-WAIT-8", 0, nil)

	page, err := fixture.views.ListUndecidedRequests(t.Context(), viewScope(t, "tenant-1", "customer-1", "customer-2"),
		submittedAtFixture.Add(8*time.Hour), 10, firstPage(t, ports.UndecidedRequestPages))
	if err != nil {
		t.Fatalf("列久等不决的委托：%v", err)
	}
	want := []struct {
		request   string
		waitingOn domain.ResumePath
	}{
		{"REQ-WAIT-1", domain.ResumePathInvalid},
		{"REQ-WAIT-2", domain.ResumeByManualReview},
		{"REQ-WAIT-3", domain.ResumePathInvalid},
		{"REQ-WAIT-4", domain.ResumeByInternalRetry},
	}
	if len(page.Rows) != len(want) || page.Page(10).Total == nil || *page.Page(10).Total != int64(len(want)) {
		t.Fatalf("rows = %+v", page.Rows)
	}
	for index, row := range page.Rows {
		if row.ShipmentRequestID.String() != want[index].request || row.WaitingOn != want[index].waitingOn {
			t.Errorf("第 %d 行 = %s 等 %q，应为 %s 等 %q", index, row.ShipmentRequestID, row.WaitingOn, want[index].request, want[index].waitingOn)
		}
	}
	if first := page.Rows[0]; first.HasAttempt || !first.WaitingSince.Equal(submittedAtFixture) {
		t.Fatalf("没处理过的那份从任务建立起等：%+v", first)
	}
	if last := page.Rows[3]; !last.HasAttempt || last.LastAttemptReason != "REACHABILITY_DEPENDENCY_UNAVAILABLE" {
		t.Fatalf("处理过的那份要带最近一次停在哪：%+v", last)
	}
	if reviewed := page.Rows[2]; !reviewed.WaitingSince.Equal(submittedAtFixture.Add(3 * time.Hour)) {
		t.Fatalf("复核录完的那份从复核完成起等：%+v", reviewed)
	}
}
