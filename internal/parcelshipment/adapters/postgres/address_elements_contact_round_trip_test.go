package postgres_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件对真实 PostgreSQL 16 证地址要素封闭集里的每一格都经快照往返（dox/decisions.md「寄收件人资料」）：提交版本带上寄件
// 与收件的姓名、电话、街道地址、城市、省州、邮编、国家 / 地区码，存回再读，子段整值相等；委托查阅的详情把两段原样交出。
// 封闭集以后再加名字而落库那一处没加格，这里会看见那一格丢了。

func TestEveryAddressElementSurvivesTheSnapshotAndReachesTheDetailView(t *testing.T) {
	views, repository, transactor := newShipmentRequestViews(t)
	ctx := t.Context()

	var entries []domain.CanonicalContentEntry
	for _, group := range []domain.SourceDataGroupReference{domain.SenderPlaceDataGroup(), domain.DeliveryPlaceDataGroup()} {
		for _, element := range domain.AddressElementNames() {
			value := "SYN " + group.String() + " " + element.String()
			if element == domain.AddressNatureElement {
				// 地址性质只收词表里的词，规范化那道门拒别的串。
				value = "RESIDENTIAL"
			}
			entry, err := domain.NewCanonicalContentEntry(domain.AddressElementEntryName(group, element), value)
			if err != nil {
				t.Fatalf("要素条目：%v", err)
			}
			entries = append(entries, entry)
		}
	}
	productEntry, err := domain.NewCanonicalContentEntry(domain.RequestedServiceProductEntryName, "SYN-PROD-01")
	if err != nil {
		t.Fatalf("服务产品条目：%v", err)
	}
	canonical, err := domain.CanonicalizeSubmission(domain.SubmissionPayloadSpec{
		RequestReference:  mustBuild(t, domain.NewShipmentRequestID, "request-contact-1"),
		DeclaredParcelIDs: []domain.DeclaredParcelID{mustBuild(t, domain.NewDeclaredParcelID, "parcel-1")},
		Scope:             entries,
		Service:           []domain.CanonicalContentEntry{productEntry},
	})
	if err != nil {
		t.Fatalf("规范化：%v", err)
	}
	spec := submittedShipmentRequestSpec(t, "req-contact-1", "request-contact-1")
	spec.Elements = canonical.DeclaredElements()
	spec.RequestedProduct = canonical.RequestedServiceProduct()
	request, err := domain.SubmitShipmentRequest(spec)
	if err != nil {
		t.Fatalf("带要素建单：%v", err)
	}
	mustInsert(t, transactor, ctx, repository, request)

	stored := mustFind(t, repository, ctx, "req-contact-1")
	if stored.CurrentSubmissionVersion().DeclaredElements() != request.CurrentSubmissionVersion().DeclaredElements() {
		t.Fatalf("读回的要素 = %#v, want %#v",
			stored.CurrentSubmissionVersion().DeclaredElements(), request.CurrentSubmissionVersion().DeclaredElements())
	}
	for _, element := range domain.AddressElementNames() {
		want := "SYN DELIVERY_PLACE " + element.String()
		if element == domain.AddressNatureElement {
			want = "RESIDENTIAL"
		}
		got, declared := stored.CurrentSubmissionVersion().DeclaredElements().InGroup(domain.DeliveryPlaceDataGroup()).Value(element)
		if !declared || got != want {
			t.Fatalf("收件 %s = %q declared = %v, want %q", element, got, declared, want)
		}
	}

	detail, found, err := views.FindVisibleByID(ctx, viewScope(t, "tenant-1", "customer-1"),
		mustBuild(t, domain.NewShipmentRequestID, "request-contact-1"))
	if err != nil || !found {
		t.Fatalf("查阅详情：found=%v err=%v", found, err)
	}
	wantPlace := func(group string) ports.AddressPlaceViewRecord {
		return ports.AddressPlaceViewRecord{
			PostalCode: "SYN " + group + " POSTAL_CODE", CountryCode: "SYN " + group + " COUNTRY_CODE",
			Region: "SYN " + group + " REGION", City: "SYN " + group + " CITY", AddressLine: "SYN " + group + " ADDRESS_LINE",
			ContactName: "SYN " + group + " CONTACT_NAME", ContactPhone: "SYN " + group + " CONTACT_PHONE",
			AddressNature: "RESIDENTIAL",
		}
	}
	if detail.Origin != wantPlace("SENDER_PLACE") {
		t.Fatalf("详情寄件段 = %+v", detail.Origin)
	}
	if detail.Destination != wantPlace("DELIVERY_PLACE") {
		t.Fatalf("详情收件段 = %+v", detail.Destination)
	}
	if detail.RequestedServiceProduct != "SYN-PROD-01" {
		t.Fatalf("详情上客户声明的服务产品 = %q, want SYN-PROD-01", detail.RequestedServiceProduct)
	}
}
