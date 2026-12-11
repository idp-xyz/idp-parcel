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
