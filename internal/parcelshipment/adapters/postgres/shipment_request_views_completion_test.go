package postgres_test

import (
	"net/url"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: 委托查阅带完成摘要——委托的状态停在已接受不再往后走，「各件有没有结果」由读面按成员的当前终局与有效取消派生，
// 与终局形成时的派生同一口径：没接受的不派生；一件有效交付算部分完成；另一件取消后算全部完成、不算已取消；被认定依据不成立的
// 取消不算数；列表、按号、按标识与单份四支答同一份。
func TestTheViewsCarryTheCompletionOfAnAcceptedRequest(t *testing.T) {
	pool := pgtest.Pool(t)
	views, repository, transactor := newShipmentRequestViewsOn(t, pool)
	ctx := t.Context()
	scope := viewScope(t, "tenant-1", "customer-1")
	mustInsert(t, transactor, ctx, repository,
		scopedSubmittedRequest(t, "tenant-1", "customer-1", "view-c1", "REQ-C1", submittedAtFixture))
	mustInsert(t, transactor, ctx, repository,
		scopedSubmittedRequest(t, "tenant-1", "customer-1", "view-c2", "REQ-C2", submittedAtFixture.Add(time.Hour)))

	completionOf := func(requestID string) (ports.ShipmentRequestSummaryRecord, bool) {
		t.Helper()
		rows, err := rowsOf(views.ListVisible(ctx, scope, 10, firstPage(t, ports.ShipmentRequestViewPages)))
		if err != nil {
			t.Fatalf("查阅列表：%v", err)
		}
		for _, row := range rows {
			if row.ShipmentRequestID.String() == requestID {
				return row, row.HasCompletion
			}
		}
		t.Fatalf("列表里没有 %s", requestID)
		return ports.ShipmentRequestSummaryRecord{}, false
	}
	expect := func(when string, row ports.ShipmentRequestSummaryRecord, state domain.CompletionState, finalized, cancelled, delivered int) {
		t.Helper()
		if !row.HasCompletion {
			t.Fatalf("%s：已接受的委托没带完成摘要", when)
		}
		got := row.Completion
		if got.State() != state || got.Finalized() != finalized || got.Cancelled() != cancelled || got.Total() != 2 || row.DeliveredParcels != delivered {
			t.Fatalf("%s：完成摘要 = %s 已有结果 %d 取消 %d 签收 %d 共 %d, want %s %d %d %d 共 2",
				when, got.State(), got.Finalized(), got.Cancelled(), row.DeliveredParcels, got.Total(), state, finalized, cancelled, delivered)
		}
	}

	// hasCancelledParcel 一维与完成摘要的 cancelled 同一口径：总数里数的是有一件被数成取消的委托。
	withCancelled := func(when, value string, want int64) {
		t.Helper()
		result, err := views.ListVisible(ctx, scope, 10,
			pageQuery(t, ports.ShipmentRequestViewPages, url.Values{"hasCancelledParcel": {value}}))
		if err != nil || result.Total != want {
			t.Fatalf("%s：hasCancelledParcel=%s 共 %d 份（%v），want %d", when, value, result.Total, err, want)
		}
	}

	if _, has := completionOf("REQ-C1"); has {
		t.Fatal("还没接受的委托带了完成摘要")
	}

	// 接受决定的形成不是本读面要证的，但要走真接受：单份详情从快照重建聚合去答回指与收件地点，只改状态列的快照过不了重建门。
	accepted, err := mustFind(t, repository, ctx, "view-c1").Decide(acceptanceDecisionSpec(t))
	if err != nil {
		t.Fatalf("形成接受：%v", err)
	}
	mustSave(t, transactor, ctx, repository, requestIdentity(t, "view-c1"), accepted)
	row, _ := completionOf("REQ-C1")
	expect("刚接受", row, domain.CompletionNone, 0, 0, 0)
	if _, has := completionOf("REQ-C2"); has {
		t.Fatal("同一页上另一份没接受的委托带了完成摘要")
	}

	// 一件有效交付成了当前终局；同一件上另有一行不采用的记录，不占当前位，不算数。
	for _, final := range []struct {
		version string
		current bool
	}{{"ORV-1", true}, {"ORV-0", false}} {
		if _, err := pool.Exec(ctx, `INSERT INTO parcel_shipment.final_outcome
		      (tenant_id, parcel_id, outcome_kind, outcome_version, content_digest, finalized, is_current,
		       final_version, final_kind, rule_version, decision_ref, execution_ref, occurred_at, refusal_basis, adopted_at)
		      VALUES ('tenant-1', 'parcel-1', 'EFFECTIVE_DELIVERY', $1, 'digest-1', $2, $2,
		              CASE WHEN $2 THEN 'FIN-0001' END, CASE WHEN $2 THEN 'SYN-FINAL-DELIVERY' END, CASE WHEN $2 THEN 'rule-v1' END,
		              CASE WHEN $2 THEN 'decision-1' END, CASE WHEN $2 THEN 'evidence-1' END, CASE WHEN $2 THEN now() END,
		              CASE WHEN $2 THEN NULL ELSE 'SYN-REFUSED' END, now())`,
			final.version, final.current); err != nil {
			t.Fatalf("写终局 %s：%v", final.version, err)
		}
	}
	row, _ = completionOf("REQ-C1")
	expect("一件签收", row, domain.CompletionPartial, 1, 0, 1)

	// 另一件取消了，但这份取消被冲突解开决定认定为依据不成立：不算数。
	cancel := func(requestKey, cancellationID string) {
		t.Helper()
		if _, err := pool.Exec(ctx, `INSERT INTO parcel_shipment.parcel_cancellation
		      (tenant_id, request_key, parcel_id, content_digest, kind, cancellation_id, requester_ref, authority_ref, reason_ref,
		       requested_at, decided_at)
		      VALUES ('tenant-1', $1, 'parcel-2', 'digest-c', 'PARCEL_CANCELLED', $2, 'SYN-REQUESTER', 'SYN-AUTHORITY', 'SYN-REASON',
		              now(), now())`, requestKey, cancellationID); err != nil {
			t.Fatalf("写取消 %s：%v", cancellationID, err)
		}
	}
	cancel("cancel-1", "CAN-1")
	if _, err := pool.Exec(ctx, `INSERT INTO parcel_shipment.cancellation_order_conflict
	      (tenant_id, parcel_id, boundary_kind, boundary_ref, cancellation_id, cancelled_at, boundary_at, detected_at)
	      VALUES ('tenant-1', 'parcel-2', 'NETWORK_INTAKE', 'NODE_INTAKE/v1', 'CAN-1',
	              '2026-10-04T08:00:00Z', '2026-10-04T07:00:00Z', now())`); err != nil {
		t.Fatalf("写取消先后冲突：%v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO parcel_shipment.cancellation_order_conflict_decision
	      (tenant_id, parcel_id, boundary_kind, boundary_ref, cancellation_id, decision_kind, decided_by, decision_basis, decided_at)
	      VALUES ('tenant-1', 'parcel-2', 'NETWORK_INTAKE', 'NODE_INTAKE/v1', 'CAN-1',
	              'CANCELLATION_NOT_UPHELD', 'SYN-DECIDER', 'SYN-BASIS', now())`); err != nil {
		t.Fatalf("写冲突解开决定：%v", err)
	}
	row, _ = completionOf("REQ-C1")
	expect("取消被认定不成立", row, domain.CompletionPartial, 1, 0, 1)
	withCancelled("取消被认定不成立", "true", 0)

	// 再来一份有效的取消：全部完成；一件交付加一件取消不是已取消。
	cancel("cancel-2", "CAN-2")
	row, _ = completionOf("REQ-C1")
	expect("一件签收一件取消", row, domain.CompletionComplete, 2, 1, 1)
	if row.Completion.DerivesShipmentCancelled() {
		t.Fatal("一件交付加一件取消的委托派生成了已取消")
	}
	withCancelled("一件签收一件取消", "true", 1)
	withCancelled("一件签收一件取消", "false", 1)

	// 另三支答同一份。
	requestID := mustBuild(t, domain.NewShipmentRequestID, "REQ-C1")
	byIDs, err := views.ListVisibleByIDs(ctx, scope, []domain.ShipmentRequestID{requestID})
	if err != nil || len(byIDs) != 1 {
		t.Fatalf("按标识查阅：rows=%d err=%v", len(byIDs), err)
	}
	expect("按标识", byIDs[0], domain.CompletionComplete, 2, 1, 1)
	detail, found, err := views.FindVisibleByID(ctx, scope, requestID)
	if err != nil || !found {
		t.Fatalf("查阅详情：found=%v err=%v", found, err)
	}
	expect("单份", detail.ShipmentRequestSummaryRecord, domain.CompletionComplete, 2, 1, 1)

	// 单份另说是哪一件取消了：签收的那一件不标；取消的那一件带有效那份取消的时刻，被认定不成立的那一份不算。
	var upheldAt time.Time
	if err := pool.QueryRow(ctx, `SELECT decided_at FROM parcel_shipment.parcel_cancellation
	      WHERE tenant_id = 'tenant-1' AND cancellation_id = 'CAN-2'`).Scan(&upheldAt); err != nil {
		t.Fatal(err)
	}
	for _, parcel := range detail.DeclaredParcels {
		switch parcel.Parcel.String() {
		case "parcel-1":
			if parcel.Cancelled {
				t.Fatal("签收的那一件被标成了已取消")
			}
		case "parcel-2":
			if !parcel.Cancelled || !parcel.CancelledAt.Equal(upheldAt) {
				t.Fatalf("取消的那一件：cancelled=%v at=%v, want 有效那份取消的时刻 %v", parcel.Cancelled, parcel.CancelledAt, upheldAt)
			}
		default:
			t.Fatalf("意外的成员 %s", parcel.Parcel)
		}
	}

	// 既有终局又有取消的那一件按终局算，不标成取消：与完成摘要同一口径。
	if _, err := pool.Exec(ctx, `INSERT INTO parcel_shipment.parcel_cancellation
	      (tenant_id, request_key, parcel_id, content_digest, kind, cancellation_id, requester_ref, authority_ref, reason_ref,
	       requested_at, decided_at)
	      VALUES ('tenant-1', 'cancel-3', 'parcel-1', 'digest-c', 'PARCEL_CANCELLED', 'CAN-3', 'SYN-REQUESTER', 'SYN-AUTHORITY',
	              'SYN-REASON', now(), now())`); err != nil {
		t.Fatal(err)
	}
	detail, _, err = views.FindVisibleByID(ctx, scope, requestID)
	if err != nil {
		t.Fatal(err)
	}
	for _, parcel := range detail.DeclaredParcels {
		if parcel.Parcel.String() == "parcel-1" && parcel.Cancelled {
			t.Fatal("有当前终局的那一件被标成了已取消")
		}
	}
	withCancelled("签收那一件又来一份取消", "true", 1)
}

// Covers: 委托详情说得出客户收寄后要停的那一件和它当前的处置去向——申请时刻取最早那份待处置的取消，决定取版本最大的那一份
// （后一份取代前一份）；没申请、没决定的件两格都空。取消与收寄撞了先后、裁定取消不成立的，那件不再算取消，改带客户当初要停的时刻：
// 它已经列进等着定去向的那一队，运单上不能看不见。
func TestTheDetailViewCarriesTheStopRequestAndTheCurrentDisposition(t *testing.T) {
	pool := pgtest.Pool(t)
	views, repository, transactor := newShipmentRequestViewsOn(t, pool)
	ctx := t.Context()
	scope := viewScope(t, "tenant-1", "customer-1")
	mustInsert(t, transactor, ctx, repository,
		scopedSubmittedRequest(t, "tenant-1", "customer-1", "view-d1", "REQ-D1", submittedAtFixture))
	// 走真接受而不是改状态列：已接受委托的详情要从快照重建聚合去答回指与收件地点，没有接受决定的快照过不了重建门。
	accepted, err := mustFind(t, repository, ctx, "view-d1").Decide(acceptanceDecisionSpec(t))
	if err != nil {
		t.Fatalf("形成接受：%v", err)
	}
	mustSave(t, transactor, ctx, repository, requestIdentity(t, "view-d1"), accepted)
	requestedAt := time.Date(2026, 12, 9, 5, 24, 50, 0, time.UTC)
	if _, err := pool.Exec(ctx, `INSERT INTO parcel_shipment.parcel_cancellation
	      (tenant_id, request_key, parcel_id, content_digest, kind, requester_ref, authority_ref, reason_ref,
	       requested_at, crossed_intake_version, decided_at)
	      VALUES ('tenant-1', 'stop-1', 'parcel-2', 'digest-s', 'DISPOSITION_PENDING', 'SYN-REQUESTER', 'SYN-AUTHORITY',
	              'SYN-REASON', $1, 'INTAKEV-1', $1)`, requestedAt); err != nil {
		t.Fatalf("写待处置：%v", err)
	}
	for _, decision := range []struct {
		version   int
		direction string
		source    string
		request   any
		at        time.Time
	}{
		{1, "INTERCEPT", "CUSTOMER_REQUEST", "stop-1", requestedAt.Add(time.Minute)},
		{2, "RETURN", "OPERATOR_INITIATED", nil, requestedAt.Add(2 * time.Minute)},
	} {
		var supersedes any
		if decision.version > 1 {
			supersedes = decision.version - 1
		}
		if _, err := pool.Exec(ctx, `INSERT INTO parcel_shipment.post_intake_disposition_decision
		      (tenant_id, parcel_id, version, supersedes_version, direction, source, request_key, responsibility_start,
		       decided_by, decision_basis, decided_at)
		      VALUES ('tenant-1', 'parcel-2', $1, $2, $3, $4, $5, 'INTAKEV-1', 'SYN-DECIDER', 'SYN-BASIS', $6)`,
			decision.version, supersedes, decision.direction, decision.source, decision.request, decision.at); err != nil {
			t.Fatalf("写第 %d 份处置决定：%v", decision.version, err)
		}
	}
	detail, found, err := views.FindVisibleByID(ctx, scope, mustBuild(t, domain.NewShipmentRequestID, "REQ-D1"))
	if err != nil || !found {
		t.Fatalf("查阅详情：found=%v err=%v", found, err)
	}
	for _, parcel := range detail.DeclaredParcels {
		switch parcel.Parcel.String() {
		case "parcel-1":
			if !parcel.StopRequestedAt.IsZero() || parcel.Disposition != nil {
				t.Fatalf("没申请停运的那一件带了申请或决定：%v %+v", parcel.StopRequestedAt, parcel.Disposition)
			}
		case "parcel-2":
			if !parcel.StopRequestedAt.Equal(requestedAt) {
				t.Fatalf("申请时刻 = %v, want %v", parcel.StopRequestedAt, requestedAt)
			}
			if parcel.Disposition == nil || parcel.Disposition.Direction != domain.PostIntakeReturn || parcel.Disposition.Version != 2 ||
				!parcel.Disposition.DecidedAt.Equal(requestedAt.Add(2*time.Minute)) {
				t.Fatalf("当前处置 = %+v, want 第 2 份退运", parcel.Disposition)
			}
		default:
			t.Fatalf("意外的成员 %s", parcel.Parcel)
		}
	}

	cancelledAt := requestedAt.Add(-time.Hour)
	for _, statement := range []string{
		`INSERT INTO parcel_shipment.parcel_cancellation
		   (tenant_id, request_key, parcel_id, content_digest, kind, cancellation_id, requester_ref, authority_ref, reason_ref, requested_at, decided_at)
		 VALUES ('tenant-1', 'cancel-1', 'parcel-1', 'digest-c', 'PARCEL_CANCELLED', 'CAN-1', 'SYN-REQUESTER', 'SYN-AUTHORITY', 'SYN-REASON', $1, $1)`,
		`INSERT INTO parcel_shipment.cancellation_order_conflict
		   (tenant_id, parcel_id, boundary_kind, boundary_ref, cancellation_id, cancelled_at, boundary_at, detected_at)
		 VALUES ('tenant-1', 'parcel-1', 'NETWORK_INTAKE', 'NODE_INTAKE/v1', 'CAN-1', $1, $1::timestamptz - interval '1 hour', $1)`,
		`INSERT INTO parcel_shipment.cancellation_order_conflict_decision
		   (tenant_id, parcel_id, boundary_kind, boundary_ref, cancellation_id, decision_kind, decided_by, decision_basis, decided_at)
		 VALUES ('tenant-1', 'parcel-1', 'NETWORK_INTAKE', 'NODE_INTAKE/v1', 'CAN-1', 'CANCELLATION_NOT_UPHELD', 'SYN-DECIDER', 'SYN-BASIS', $1::timestamptz + interval '1 hour')`,
	} {
		if _, err := pool.Exec(ctx, statement, cancelledAt); err != nil {
			t.Fatalf("写裁定不成立的取消：%v", err)
		}
	}
	detail, _, err = views.FindVisibleByID(ctx, scope, mustBuild(t, domain.NewShipmentRequestID, "REQ-D1"))
	if err != nil {
		t.Fatal(err)
	}
	for _, parcel := range detail.DeclaredParcels {
		if parcel.Parcel.String() == "parcel-1" && (parcel.Cancelled || !parcel.StopRequestedAt.Equal(cancelledAt)) {
			t.Fatalf("取消裁定不成立的那一件：cancelled=%v 要停的时刻=%v，应为没取消、%v", parcel.Cancelled, parcel.StopRequestedAt, cancelledAt)
		}
	}
}

// Covers: 委托查阅的单份带上运单代录留痕（dox/decisions.md「运单代录」）——这份委托上的各次代录按记下的先后，带命令种类、
// 指的哪一件、代录人与所凭原件；别的委托、别的租户的留痕不混进来；没有代录过的委托为空。
func TestTheDetailViewCarriesTheOnBehalfRecordsOfItsOwnRequest(t *testing.T) {
	pool := pgtest.Pool(t)
	views, repository, transactor := newShipmentRequestViewsOn(t, pool)
	ctx := t.Context()
	scope := viewScope(t, "tenant-1", "customer-1")
	mustInsert(t, transactor, ctx, repository,
		scopedSubmittedRequest(t, "tenant-1", "customer-1", "view-o1", "REQ-O1", submittedAtFixture))
	mustInsert(t, transactor, ctx, repository,
		scopedSubmittedRequest(t, "tenant-1", "customer-1", "view-o2", "REQ-O2", submittedAtFixture.Add(time.Hour)))
	for _, row := range []struct {
		tenant, kind, key, parcel, request, original string
		minutes                                      int
	}{
		{"tenant-1", "PARCEL_CANCELLATION", "view-o1", "parcel-2", "REQ-O1", "SYN-TICKET-2", 20},
		{"tenant-1", "SUBMISSION", "view-o1", "", "REQ-O1", "SYN-MAIL-1", 0},
		{"tenant-1", "SUBMISSION", "view-o2", "", "REQ-O2", "SYN-MAIL-OTHER-REQUEST", 5},
		{"tenant-2", "WITHDRAWAL", "withdrawal-on-behalf:REQ-O1", "", "REQ-O1", "SYN-MAIL-OTHER-TENANT", 10},
	} {
		if _, err := pool.Exec(ctx, `INSERT INTO parcel_shipment.on_behalf_record
		      (tenant_id, command_kind, request_key, parcel_id, shipment_request_id, customer_account_id, recorded_by, original, recorded_at)
		      VALUES ($1, $2, $3, $4, $5, 'customer-1', 'https://issuer#alice', $6, $7)`,
			row.tenant, row.kind, row.key, row.parcel, row.request, row.original,
			submittedAtFixture.Add(time.Duration(row.minutes)*time.Minute)); err != nil {
			t.Fatalf("写留痕 %s：%v", row.original, err)
		}
	}

	detail, found, err := views.FindVisibleByID(ctx, scope, mustBuild(t, domain.NewShipmentRequestID, "REQ-O1"))
	if err != nil || !found {
		t.Fatalf("查阅详情：found=%v err=%v", found, err)
	}
	if len(detail.OnBehalf) != 2 {
		t.Fatalf("留痕 %d 条, want 这份委托自己的 2 条：%+v", len(detail.OnBehalf), detail.OnBehalf)
	}
	first, second := detail.OnBehalf[0], detail.OnBehalf[1]
	if first.Kind != domain.OnBehalfSubmission || first.Original != "SYN-MAIL-1" || first.Parcel != "" || first.RecordedBy != "https://issuer#alice" ||
		!first.RecordedAt.Equal(submittedAtFixture) {
		t.Fatalf("第一条 = %+v, want 代录提交", first)
	}
	if second.Kind != domain.OnBehalfParcelCancellation || second.Parcel != "parcel-2" || second.Original != "SYN-TICKET-2" {
		t.Fatalf("第二条 = %+v, want 指名 parcel-2 的代录取消", second)
	}

	mustInsert(t, transactor, ctx, repository,
		scopedSubmittedRequest(t, "tenant-1", "customer-1", "view-o3", "REQ-O3", submittedAtFixture.Add(2*time.Hour)))
	plain, _, err := views.FindVisibleByID(ctx, scope, mustBuild(t, domain.NewShipmentRequestID, "REQ-O3"))
	if err != nil || len(plain.OnBehalf) != 0 {
		t.Fatalf("没有代录过的委托：留痕 %d 条 err=%v", len(plain.OnBehalf), err)
	}
}
