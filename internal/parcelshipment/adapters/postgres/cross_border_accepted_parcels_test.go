package postgres_test

import (
	"testing"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件对真实 PostgreSQL 16 证 ports.CrossBorderAcceptedParcelListing：只列已接受委托里寄收两国都报了且不同的包裹，国家码
// 去空白转大写再比，按（建单时间，委托，包裹）翻页。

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
	crossBorderFixture(t, repository, transactor, "key-pending", "request-pending", "SYN-PCL-PENDING", "CN", "SG")
	for _, key := range []string{"key-cn-sg", "key-cn-cn", "key-no-dest", "key-sg-my"} {
		markRequestState(t, pool, key, domain.ShipmentRequestAccepted)
	}
	if _, err := pool.Exec(t.Context(),
		`UPDATE parcel_shipment.shipment_request SET document_number = 'SYN-P-0001' WHERE source_request_key = 'key-cn-sg'`); err != nil {
		t.Fatalf("落单据号：%v", err)
	}
	tenant := mustBuild(t, domain.NewTenantID, "tenant-1")

	listed, err := repository.ListCrossBorderAcceptedParcels(t.Context(), tenant, nil, 10)
	if err != nil {
		t.Fatalf("列跨境包裹：%v", err)
	}
	if len(listed) != 2 {
		t.Fatalf("只列已接受、两国都报了且不同的两件：%+v", listed)
	}
	first, second := listed[0], listed[1]
	if first.Parcel != "SYN-PCL-CN-SG" || first.ShipmentRequestID != "request-cn-sg" || first.DocumentNumber != "SYN-P-0001" ||
		first.CustomerAccount == "" || first.SenderCountry != "CN" || first.DeliveryCountry != "SG" {
		t.Fatalf("第一件 = %+v", first)
	}
	if second.Parcel != "SYN-PCL-SG-MY" || second.DocumentNumber != "" || second.SenderCountry != "SG" || second.DeliveryCountry != "MY" {
		t.Fatalf("第二件国家码要去空白转大写、没单据号答空：%+v", second)
	}

	page, err := repository.ListCrossBorderAcceptedParcels(t.Context(), tenant, nil, 1)
	if err != nil || len(page) != 1 || page[0].Parcel != "SYN-PCL-CN-SG" {
		t.Fatalf("第一页 = %+v / %v", page, err)
	}
	rest, err := repository.ListCrossBorderAcceptedParcels(t.Context(), tenant, &ports.CrossBorderAcceptedParcelCursor{
		SubmittedAt: page[0].SubmittedAt, ShipmentRequestID: page[0].ShipmentRequestID, Parcel: page[0].Parcel,
	}, 10)
	if err != nil || len(rest) != 1 || rest[0].Parcel != "SYN-PCL-SG-MY" {
		t.Fatalf("游标之后 = %+v / %v", rest, err)
	}

	other, err := repository.ListCrossBorderAcceptedParcels(t.Context(), mustBuild(t, domain.NewTenantID, "tenant-2"), nil, 10)
	if err != nil || len(other) != 0 {
		t.Fatalf("他租户不该看见：%+v / %v", other, err)
	}
	if _, err := repository.ListCrossBorderAcceptedParcels(t.Context(), tenant, nil, 0); err == nil {
		t.Fatal("limit 为零是编程错误")
	}
}
