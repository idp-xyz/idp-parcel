package postgres_test

import (
	"testing"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件对真实 PostgreSQL 16 证 ports.CrossBorderAcceptedParcelListing：只列已接受委托里寄收两国都报了且不同的包裹，国家码
// 去空白转大写再比，按（建单时间，委托，包裹）递减翻页，最近建单的在前。

var _ ports.CrossBorderAcceptedParcelListing = (*adapter.ShipmentRequests)(nil)

// crossBorderFixture 建一份只声明一件包裹的委托，寄收件各只报国家码（空串即那一端不报）。
func crossBorderFixture(
	t *testing.T,
	repository *adapter.ShipmentRequests,
	transactor bentoapp.Transactor,
	key, requestID, parcel, senderCountry, deliveryCountry string,
) {
	t.Helper()
	spec := submittedShipmentRequestSpec(t, key, requestID)
	declared := mustBuild(t, domain.NewDeclaredParcelID, parcel)
	candidate, err := domain.NewSubmissionCandidate(
		requestFingerprint(t, key, "digest-"+key),
		mustBuild(t, domain.NewSubmissionBatchID, "batch-"+key),
		mustBuild(t, domain.NewShipmentRequestID, requestID),
		[]domain.DeclaredParcelID{declared},
	)
	if err != nil {
		t.Fatalf("提交候选：%v", err)
	}
	weight, err := domain.NewDeclaredWeight(mustBuild(t, domain.NewMeasurementValue, "1"), mustBuild(t, domain.NewMeasurementUnitReference, "kg"))
	if err != nil {
		t.Fatalf("申报重量：%v", err)
	}
	measurement, err := domain.NewDeclaredMeasurement(weight, domain.DeclaredDimensions{})
	if err != nil {
		t.Fatalf("申报测量：%v", err)
	}
	profile, err := domain.NewDeclaredParcelProfile(declared, measurement)
	if err != nil {
		t.Fatalf("成员画像：%v", err)
	}
	country := func(value string) map[domain.AddressElementName]string {
		if value == "" {
			return map[domain.AddressElementName]string{domain.CityElement: "SYN City"}
		}
		return map[domain.AddressElementName]string{domain.CountryCodeElement: value}
	}
	spec.Candidate = candidate
	spec.Profiles = []domain.DeclaredParcelProfile{profile}
	spec.Elements = domain.NewDeclaredAddressElements(
		labelContentElements(t, domain.SenderPlaceDataGroup(), country(senderCountry)),
		labelContentElements(t, domain.DeliveryPlaceDataGroup(), country(deliveryCountry)),
	)
	request, err := domain.SubmitShipmentRequest(spec)
	if err != nil {
		t.Fatalf("建委托 %s：%v", key, err)
	}
	mustInsert(t, transactor, t.Context(), repository, request)
}

func TestCrossBorderAcceptedParcelsListOnlyAcceptedRequestsWithTwoDifferentCountries(t *testing.T) {
	repository, transactor, pool := newShipmentRequests(t)
	crossBorderFixture(t, repository, transactor, "key-cn-sg", "request-cn-sg", "SYN-PCL-CN-SG", "CN", "SG")
	crossBorderFixture(t, repository, transactor, "key-cn-cn", "request-cn-cn", "SYN-PCL-CN-CN", "CN", " cn ")
	crossBorderFixture(t, repository, transactor, "key-no-dest", "request-no-dest", "SYN-PCL-NO-DEST", "CN", "")
	crossBorderFixture(t, repository, transactor, "key-sg-my", "request-sg-my", "SYN-PCL-SG-MY", " sg", "MY")
	crossBorderFixture(t, repository, transactor, "key-sg-cn", "request-sg-cn", "SYN-PCL-SG-CN", "SG", "CN")
	crossBorderFixture(t, repository, transactor, "key-pending", "request-pending", "SYN-PCL-PENDING", "CN", "SG")
	for _, key := range []string{"key-cn-sg", "key-cn-cn", "key-no-dest", "key-sg-my", "key-sg-cn"} {
		markRequestState(t, pool, key, domain.ShipmentRequestAccepted)
	}
	if _, err := pool.Exec(t.Context(),
		`UPDATE parcel_shipment.shipment_request SET document_number = 'SYN-P-0001' WHERE source_request_key = 'key-cn-sg'`); err != nil {
		t.Fatalf("落单据号：%v", err)
	}
	// cn-sg 委托标识最小却建单最晚：先按建单时间排，同一时刻的 sg-my 与 sg-cn 再按委托标识递减。
	if _, err := pool.Exec(t.Context(),
		`UPDATE parcel_shipment.shipment_request SET submitted_at = submitted_at + interval '2 hours' WHERE source_request_key = 'key-cn-sg'`); err != nil {
		t.Fatalf("挪建单时间：%v", err)
	}
	tenant := mustBuild(t, domain.NewTenantID, "tenant-1")

	listed, err := repository.ListCrossBorderAcceptedParcelsNewestFirst(t.Context(), tenant, nil, 10)
	if err != nil {
		t.Fatalf("列跨境包裹：%v", err)
	}
	if len(listed) != 3 {
		t.Fatalf("只列已接受、两国都报了且不同的三件：%+v", listed)
	}
	first, second, third := listed[0], listed[1], listed[2]
	if first.Parcel != "SYN-PCL-CN-SG" || first.ShipmentRequestID != "request-cn-sg" || first.DocumentNumber != "SYN-P-0001" ||
		first.CustomerAccount == "" || first.SenderCountry != "CN" || first.DeliveryCountry != "SG" {
		t.Fatalf("建单最晚的在前 = %+v", first)
	}
	if !first.SubmittedAt.Equal(second.SubmittedAt.Add(2*time.Hour)) || first.SubmittedAt.Location() != time.UTC {
		t.Fatalf("建单时间要按 UTC 原样交出：%v / %v", first.SubmittedAt, second.SubmittedAt)
	}
	if second.Parcel != "SYN-PCL-SG-MY" || second.DocumentNumber != "" || second.SenderCountry != "SG" || second.DeliveryCountry != "MY" {
		t.Fatalf("同一时刻委托标识大的在前，国家码要去空白转大写、没单据号答空：%+v", second)
	}
	if third.Parcel != "SYN-PCL-SG-CN" {
		t.Fatalf("最早的在末 = %+v", third)
	}

	cursorOf := func(row ports.CrossBorderAcceptedParcel) *ports.CrossBorderAcceptedParcelCursor {
		return &ports.CrossBorderAcceptedParcelCursor{SubmittedAt: row.SubmittedAt, ShipmentRequestID: row.ShipmentRequestID, Parcel: row.Parcel}
	}
	page, err := repository.ListCrossBorderAcceptedParcelsNewestFirst(t.Context(), tenant, nil, 1)
	if err != nil || len(page) != 1 || page[0].Parcel != "SYN-PCL-CN-SG" {
		t.Fatalf("第一页 = %+v / %v", page, err)
	}
	page, err = repository.ListCrossBorderAcceptedParcelsNewestFirst(t.Context(), tenant, cursorOf(page[0]), 1)
	if err != nil || len(page) != 1 || page[0].Parcel != "SYN-PCL-SG-MY" {
		t.Fatalf("比最晚那件更早的第一件 = %+v / %v", page, err)
	}
	rest, err := repository.ListCrossBorderAcceptedParcelsNewestFirst(t.Context(), tenant, cursorOf(page[0]), 10)
	if err != nil || len(rest) != 1 || rest[0].Parcel != "SYN-PCL-SG-CN" {
		t.Fatalf("同一时刻按委托标识续翻 = %+v / %v", rest, err)
	}
	if done, err := repository.ListCrossBorderAcceptedParcelsNewestFirst(t.Context(), tenant, cursorOf(rest[0]), 10); err != nil || len(done) != 0 {
		t.Fatalf("最早那件之前没有了 = %+v / %v", done, err)
	}

	other, err := repository.ListCrossBorderAcceptedParcelsNewestFirst(t.Context(), mustBuild(t, domain.NewTenantID, "tenant-2"), nil, 10)
	if err != nil || len(other) != 0 {
		t.Fatalf("他租户不该看见：%+v / %v", other, err)
	}
	if _, err := repository.ListCrossBorderAcceptedParcelsNewestFirst(t.Context(), tenant, nil, 0); err == nil {
		t.Fatal("limit 为零是编程错误")
	}
}

// 走完了没有照实带上：有当前终局的带结果与发生时间，有效取消而没有终局的标已取消；两样都有的按终局算；取消被认定不成立的照旧
// 在途；面单渠道件被承运商揽收了只是刚交出去，同样在途，面单全作废而关闭的才算走完。各件都还列着——列不列、归哪一组由读它的一方定。
func TestCrossBorderAcceptedParcelsCarryHowEachJourneyEnded(t *testing.T) {
	repository, transactor, pool := newShipmentRequests(t)
	for _, name := range []string{"OPEN", "DELIVERED", "CANCELLED", "BOTH", "UPHELD-NOT", "LABEL-PICKED-UP", "LABEL-VOIDED"} {
		key := "key-" + name
		crossBorderFixture(t, repository, transactor, key, "request-"+name, "SYN-PCL-"+name, "CN", "SG")
		markRequestState(t, pool, key, domain.ShipmentRequestAccepted)
	}
	exec := func(statement string, arguments ...any) {
		t.Helper()
		if _, err := pool.Exec(t.Context(), statement, arguments...); err != nil {
			t.Fatalf("铺数据：%v", err)
		}
	}
	deliveredAt := time.Date(2026, 12, 9, 8, 0, 0, 0, time.UTC)
	for _, parcel := range []string{"SYN-PCL-DELIVERED", "SYN-PCL-BOTH"} {
		exec(`INSERT INTO parcel_shipment.final_outcome
		      (tenant_id, parcel_id, outcome_kind, outcome_version, content_digest, finalized, is_current,
		       final_version, final_kind, rule_version, decision_ref, execution_ref, occurred_at, adopted_at)
		      VALUES ('tenant-1', $1, 'EFFECTIVE_DELIVERY', 'ORV-1', 'digest-f', true, true,
		              'FIN-0001', 'DELIVERED_FINAL', 'rule-v1', 'decision-1', 'evidence-1', $2, now())`, parcel, deliveredAt)
	}
	for parcel, evidence := range map[string]string{
		"SYN-PCL-LABEL-PICKED-UP": "SYN-PICKUP-1@v1",
		"SYN-PCL-LABEL-VOIDED":    domain.LabelClosureEvidenceScheme + "SYN-CLOSURE-1",
	} {
		exec(`INSERT INTO parcel_shipment.final_outcome
		      (tenant_id, parcel_id, outcome_kind, outcome_version, content_digest, finalized, is_current,
		       final_version, final_kind, rule_version, decision_ref, execution_ref, occurred_at, adopted_at)
		      VALUES ('tenant-1', $1, 'LABEL_SERVICE_OUTCOME', 'ORV-1', 'digest-f', true, true,
		              'FIN-' || $1, 'LABEL_SERVICE_FINAL', 'rule-v1', 'decision-1', $2, $3, now())`, parcel, evidence, deliveredAt)
	}
	for _, parcel := range []string{"SYN-PCL-CANCELLED", "SYN-PCL-BOTH", "SYN-PCL-UPHELD-NOT"} {
		exec(`INSERT INTO parcel_shipment.parcel_cancellation
		      (tenant_id, request_key, parcel_id, content_digest, kind, cancellation_id, requester_ref, authority_ref, reason_ref,
		       requested_at, decided_at)
		      VALUES ('tenant-1', 'cancel-' || $1, $1, 'digest-c', 'PARCEL_CANCELLED', 'CAN-' || $1, 'SYN-REQUESTER', 'SYN-AUTHORITY',
		              'SYN-REASON', now(), now())`, parcel)
	}
	exec(`INSERT INTO parcel_shipment.cancellation_order_conflict
	      (tenant_id, parcel_id, boundary_kind, boundary_ref, cancellation_id, cancelled_at, boundary_at, detected_at)
	      VALUES ('tenant-1', 'SYN-PCL-UPHELD-NOT', 'NETWORK_INTAKE', 'NODE_INTAKE/v1', 'CAN-SYN-PCL-UPHELD-NOT',
	              '2026-10-04T08:00:00Z', '2026-10-04T07:00:00Z', now())`)
	exec(`INSERT INTO parcel_shipment.cancellation_order_conflict_decision
	      (tenant_id, parcel_id, boundary_kind, boundary_ref, cancellation_id, decision_kind, decided_by, decision_basis, decided_at)
	      VALUES ('tenant-1', 'SYN-PCL-UPHELD-NOT', 'NETWORK_INTAKE', 'NODE_INTAKE/v1', 'CAN-SYN-PCL-UPHELD-NOT',
	              'CANCELLATION_NOT_UPHELD', 'SYN-DECIDER', 'SYN-BASIS', now())`)

	listed, err := repository.ListCrossBorderAcceptedParcelsNewestFirst(t.Context(), mustBuild(t, domain.NewTenantID, "tenant-1"), nil, 10)
	if err != nil || len(listed) != 7 {
		t.Fatalf("要七件都列：%+v / %v", listed, err)
	}
	for _, row := range listed {
		want := map[string]string{
			"SYN-PCL-DELIVERED": "EFFECTIVE_DELIVERY", "SYN-PCL-BOTH": "EFFECTIVE_DELIVERY", "SYN-PCL-LABEL-VOIDED": "LABEL_SERVICE_OUTCOME",
		}[row.Parcel]
		ended := want != ""
		if row.Cancelled != (row.Parcel == "SYN-PCL-CANCELLED") {
			t.Errorf("%s 已取消 = %v", row.Parcel, row.Cancelled)
		}
		if ended && (row.FinalOutcome != want || !row.FinalAt.Equal(deliveredAt)) {
			t.Errorf("%s 终局 = %q @ %v", row.Parcel, row.FinalOutcome, row.FinalAt)
		}
		if !ended && (row.FinalOutcome != "" || !row.FinalAt.IsZero()) {
			t.Errorf("%s 没有终局却带了：%q @ %v", row.Parcel, row.FinalOutcome, row.FinalAt)
		}
	}
}

// 按件答寄收两国：已接受委托里的包裹答两国（去空白转大写，没报的一端答空），待受理的、不存在的、他租户的答不在。
func TestAcceptedParcelCountriesAreReadPerParcel(t *testing.T) {
	repository, transactor, pool := newShipmentRequests(t)
	crossBorderFixture(t, repository, transactor, "key-cn-us", "request-cn-us", "SYN-PCL-CN-US", " cn", "US ")
	crossBorderFixture(t, repository, transactor, "key-no-dest", "request-no-dest", "SYN-PCL-NO-DEST", "CN", "")
	crossBorderFixture(t, repository, transactor, "key-pending", "request-pending", "SYN-PCL-PENDING", "CN", "SG")
	for _, key := range []string{"key-cn-us", "key-no-dest"} {
		markRequestState(t, pool, key, domain.ShipmentRequestAccepted)
	}
	tenant := mustBuild(t, domain.NewTenantID, "tenant-1")

	countries, found, err := repository.FindAcceptedParcelCountries(t.Context(), tenant, "SYN-PCL-CN-US")
	if err != nil || !found || countries.SenderCountry != "CN" || countries.DeliveryCountry != "US" {
		t.Fatalf("已接受的跨境件 = %+v %v %v", countries, found, err)
	}
	countries, found, err = repository.FindAcceptedParcelCountries(t.Context(), tenant, "SYN-PCL-NO-DEST")
	if err != nil || !found || countries.SenderCountry != "CN" || countries.DeliveryCountry != "" {
		t.Fatalf("收件国没报的答空 = %+v %v %v", countries, found, err)
	}
	for _, parcel := range []string{"SYN-PCL-PENDING", "SYN-PCL-NOWHERE"} {
		if _, found, err := repository.FindAcceptedParcelCountries(t.Context(), tenant, parcel); err != nil || found {
			t.Fatalf("%s 不在任何已接受委托里：%v %v", parcel, found, err)
		}
	}
	if _, found, err := repository.FindAcceptedParcelCountries(t.Context(), mustBuild(t, domain.NewTenantID, "tenant-2"), "SYN-PCL-CN-US"); err != nil || found {
		t.Fatalf("他租户不该看见：%v %v", found, err)
	}
}
