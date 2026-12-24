package postgres_test

import (
	"net/url"
	"reflect"
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: 运单列表对没决定的委托写明在等谁、从什么时候等起、上一次停在哪；复核已录完成的不再算在等复核人；定了让客户补的
// 从定下那一刻起等客户，处理记录仍停在「等授权处置」；决定了的没有这几格。
// waitingOn 筛出来的与行上写的是同一份。
func TestTheListSaysWhoEachUndecidedRequestWaitsOn(t *testing.T) {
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
	seed("tenant-1", "customer-1", "wait-disposed", "REQ-WAIT-7", 5*time.Minute, func(request domain.ShipmentRequest) domain.ShipmentRequest {
		disposed, err := awaitDisposition(t, request, "wait-disposed").DisposeUnderAuthority(domain.DisposeUnderAuthoritySpec{
			Disposition: authorizedDispositionFixture(t, domain.DisposeByCustomerSupplement),
		})
		if err != nil {
			t.Fatalf("定让客户补：%v", err)
		}
		return disposed
	})
	// 决定了的与换了状态的一律不算在等，哪怕任务上还留着等待态。
	seed("tenant-1", "customer-1", "wait-accepted", "REQ-WAIT-5", 4*time.Minute, func(request domain.ShipmentRequest) domain.ShipmentRequest {
		return awaitReview(t, request, "wait-accepted")
	})
	markRequestState(t, fixture.pool, "wait-accepted", domain.ShipmentRequestAccepted)
	seed("tenant-1", "customer-3", "wait-unseen", "REQ-WAIT-6", 0, func(request domain.ShipmentRequest) domain.ShipmentRequest {
		return awaitReview(t, request, "wait-unseen")
	})
	scope := viewScope(t, "tenant-1", "customer-1", "customer-2")
	list := func(values url.Values) cataloguepage.Result[ports.ShipmentRequestSummaryRecord] {
		t.Helper()
		page, err := fixture.views.ListVisible(t.Context(), scope, 10, pageQuery(t, ports.ShipmentRequestViewPages, values))
		if err != nil {
			t.Fatal(err)
		}
		return page
	}

	waiting := map[string]*ports.ShipmentWaitingRecord{}
	for _, row := range list(url.Values{}).Rows {
		waiting[row.ShipmentRequestID.String()] = row.Waiting
	}
	want := map[string]*ports.ShipmentWaitingRecord{
		"REQ-WAIT-1": {Since: submittedAtFixture},
		"REQ-WAIT-2": {On: domain.ResumeByManualReview, Since: submittedAtFixture.Add(time.Minute)},
		"REQ-WAIT-3": {Since: submittedAtFixture.Add(3 * time.Hour)},
		"REQ-WAIT-4": {On: domain.ResumeByInternalRetry, Since: submittedAtFixture.Add(3 * time.Minute),
			LastAttemptReason: "REACHABILITY_DEPENDENCY_UNAVAILABLE"},
		"REQ-WAIT-5": nil,
		"REQ-WAIT-7": {On: domain.ResumeByCustomerSupplement, Since: disposedAtFixture},
	}
	if len(waiting) != len(want) {
		t.Fatalf("行 = %v", waiting)
	}
	for request, expected := range want {
		got := waiting[request]
		if (got == nil) != (expected == nil) {
			t.Fatalf("%s 在等谁 = %+v，应为 %+v", request, got, expected)
		}
		if got == nil {
			continue
		}
		if got.On != expected.On || !got.Since.Equal(expected.Since) || got.LastAttemptReason != expected.LastAttemptReason {
			t.Errorf("%s 在等谁 = %+v，应为 %+v", request, *got, *expected)
		}
	}

	// 单份读回与列表说的是同一份：列表上写着等了九小时，点开不能变成八小时。
	for request, expected := range waiting {
		if expected == nil {
			continue
		}
		id, err := domain.NewShipmentRequestID(request)
		if err != nil {
			t.Fatal(err)
		}
		detail, found, err := fixture.views.FindVisibleByID(t.Context(), scope, id)
		if err != nil || !found || !reflect.DeepEqual(detail.Waiting, expected) {
			t.Errorf("%s 单份在等谁 = %+v（%v %v），应为 %+v", request, detail.Waiting, found, err, expected)
		}
	}

	queue, err := fixture.views.ListAwaitingManualReview(t.Context(), scope, 10, pageQuery(t, ports.AcceptanceReviewQueuePages, url.Values{}))
	if err != nil || len(queue.Rows) != 2 {
		t.Fatalf("等复核的一队 = %+v（%v）", queue.Rows, err)
	}
	for _, row := range queue.Rows {
		if !reflect.DeepEqual(row.Waiting, waiting[row.ShipmentRequestID.String()]) {
			t.Errorf("%s 队里在等谁 = %+v，应与列表同一份", row.ShipmentRequestID, row.Waiting)
		}
	}

	for word, expected := range map[string][]string{
		"MANUAL_REVIEW":         {"REQ-WAIT-2"},
		"INTERNAL_RETRY":        {"REQ-WAIT-4"},
		"CUSTOMER_SUPPLEMENT":   {"REQ-WAIT-7"},
		"OPERATOR_REGISTRATION": nil,
	} {
		page := list(url.Values{"waitingOn": {word}})
		var got []string
		for _, row := range page.Rows {
			got = append(got, row.ShipmentRequestID.String())
		}
		if !reflect.DeepEqual(got, expected) || page.Total != int64(len(expected)) {
			t.Errorf("waitingOn=%s 得 %v / total %d，应为 %v", word, got, page.Total, expected)
		}
	}
}

// Covers: 运单与各委托队列的检索认得出包裹号、客户包裹号与渠道包裹号，换过的旧号也认；别的租户登在同名包裹上的号不串过来。
func TestAShipmentIsFoundByAnyNumberOnItsParcels(t *testing.T) {
	pool := pgtest.Pool(t)
	views, repository, transactor := newShipmentRequestViewsOn(t, pool)
	ctx := t.Context()
	mustInsert(t, transactor, ctx, repository,
		scopedSubmittedRequest(t, "tenant-1", "customer-1", "find-1", "REQ-FIND-1", submittedAtFixture))
	for _, row := range []struct{ tenant, kind, number, basis string }{
		{"tenant-1", "CUSTOMER_PARCEL_NUMBER", "SYN-CUST-77", "SYN-SUBMISSION"},
		{"tenant-1", "CHANNEL_PARCEL_NUMBER", "SYN-TRACK-OLD", "label-1"},
		{"tenant-2", "CHANNEL_PARCEL_NUMBER", "SYN-TRACK-THEIRS", "label-9"},
	} {
		if _, err := pool.Exec(ctx, `INSERT INTO parcel_shipment.external_identifier_relation
		      (tenant_id, identifier_kind, allocator, identifier_number, object_kind, object_ref, scope, basis, formed_at)
		      VALUES ($1, $2, 'SYN-ALLOCATOR', $3, 'PARCEL', 'parcel-1', 'SYN-ALLOCATOR', $4, $5)`,
			row.tenant, row.kind, row.number, row.basis, submittedAtFixture); err != nil {
			t.Fatalf("写外部号关联：%v", err)
		}
	}
	if _, err := pool.Exec(ctx, `INSERT INTO parcel_shipment.external_identifier_relation_change
	      (tenant_id, identifier_kind, allocator, identifier_number, object_ref, basis, change_kind, cause, changed_at)
	      VALUES ('tenant-1', 'CHANNEL_PARCEL_NUMBER', 'SYN-ALLOCATOR', 'SYN-TRACK-OLD', 'parcel-1', 'label-1', 'VOIDED', 'label-1', $1)`,
		submittedAtFixture); err != nil {
		t.Fatalf("作废旧号：%v", err)
	}
	for word, want := range map[string]int64{
		"parcel-1": 1, "syn-cust-77": 1, "TRACK-OLD": 1, "SYN-TRACK-THEIRS": 0, "parcel-9": 0,
	} {
		page, err := views.ListVisible(ctx, viewScope(t, "tenant-1", "customer-1"), 10,
			pageQuery(t, ports.ShipmentRequestViewPages, url.Values{"q": {word}}))
		if err != nil || page.Total != want || int64(len(page.Rows)) != want {
			t.Errorf("q=%s 得 %d 行 / total %d（%v），应为 %d", word, len(page.Rows), page.Total, err, want)
		}
	}
}

// Covers: 只带包裹号的待办行带上包裹所在的那票委托与客户，按那票的委托号也搜得到；包裹不在任何委托里的行照列，只是说不出是哪一票。
func TestQueuedParcelsNameTheirShipment(t *testing.T) {
	rig := newConflictDecisionRig(t)
	repository, err := adapter.NewShipmentRequests(rig.db)
	if err != nil {
		t.Fatal(err)
	}
	acceptedWithElementsChain(t, repository, rig.db.Transactor(), "req-key-1", "request-1")
	cancellations, err := adapter.NewParcelCancellations(rig.db)
	if err != nil {
		t.Fatal(err)
	}
	requests, err := adapter.NewPostIntakeDispositionRequests(rig.db)
	if err != nil {
		t.Fatal(err)
	}
	for index, parcel := range []string{"parcel-1", "parcel-of-nobody"} {
		at := time.Duration(index) * time.Minute
		rig.recordConflict(t, "tenant-1",
			conflictOf(t, parcel, "SYN-PCXL-1", "NODE_INTAKE/v1", domain.NetworkIntakeBoundary, cancelRequestedAt, cancelRequestedAt.Add(-time.Hour)),
			conflictDetectedAt.Add(at))
		mustSaveCancellation(t, rig.db.Transactor(), t.Context(), cancellations, ports.CancellationRecord{
			Key:           cancellationKey(t, "tenant-1", "SYN-STOP-"+parcel, parcel),
			ContentDigest: "SYN-DIGEST-" + parcel,
			Kind:          ports.RecordDispositionPending,
			IntakeVersion: mustBuild(t, domain.NewSourceResultVersion, "SYN-SRV-9"),
			DecidedAt:     adoptionRecordAt.Add(at),
		})
	}
	whole := wholeTenantScope(psTenant(t, "tenant-1"))
	named := func(what string, shipments map[domain.DeclaredParcelID]ports.ParcelShipment) {
		t.Helper()
		found, known := shipments[mustBuild(t, domain.NewDeclaredParcelID, "parcel-1")]
		if len(shipments) != 1 || !known || found.ShipmentRequestID.String() != "request-1" || found.CustomerAccountID.String() != "customer-1" {
			t.Errorf("%s：各包裹的委托 = %+v", what, shipments)
		}
	}
	for _, word := range []string{"", "request-1"} {
		values, want := url.Values{}, 2
		if word != "" {
			values, want = url.Values{"q": {word}}, 1
		}
		conflicts, err := rig.catalogue.ListUnresolvedCancellationOrderConflicts(t.Context(), whole, 10,
			pageQuery(t, ports.CancellationOrderConflictPages, values))
		if err != nil || len(conflicts.Conflicts) != want {
			t.Fatalf("先后冲突 q=%q：%d 行（%v）", word, len(conflicts.Conflicts), err)
		}
		named("先后冲突", conflicts.Shipments)
		stops, err := requests.ListUnansweredPostIntakeDispositionRequests(t.Context(), whole, 10,
			pageQuery(t, ports.PostIntakeDispositionRequestPages, values))
		if err != nil || len(stops.Requests) != want {
			t.Fatalf("处置请求 q=%q：%d 行（%v）", word, len(stops.Requests), err)
		}
		named("处置请求", stops.Shipments)
	}
}
