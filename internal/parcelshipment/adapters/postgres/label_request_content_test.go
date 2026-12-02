package postgres_test

import (
	"reflect"
	"testing"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件对真实 PostgreSQL 16 证 ports.LabelRequestContentSource：面单请求的内容从已接受委托的地址要素与申报测量译出，
// 必填缺哪格列哪格。夹具委托（submittedShipmentRequest）的 parcel-1 带 2.5 kg / 30×20×10 cm 的画像、parcel-2 没有画像。

var labelContentAddress = map[domain.AddressElementName]string{
	domain.NameElement: "Ada Lovelace", domain.CompanyElement: "SYN Analytical", domain.Street1Element: "2 Analytical Ave",
	domain.Street2Element: "Apt 3", domain.CityElement: "Austin", domain.RegionElement: "TX", domain.PostalCodeElement: "73301",
	domain.CountryCodeElement: "US", domain.PhoneElement: "5125550100", domain.EmailElement: "ada@syn.example",
}

func labelContentElements(t *testing.T, group domain.SourceDataGroupReference, values map[domain.AddressElementName]string) domain.AddressElements {
	t.Helper()
	entries := make([]domain.CanonicalContentEntry, 0, len(values))
	for element, value := range values {
		entry, err := domain.NewCanonicalContentEntry(domain.AddressElementEntryName(group, element), value)
		if err != nil {
			t.Fatalf("地址要素条目：%v", err)
		}
		entries = append(entries, entry)
	}
	return domain.AddressElementsOf(group, entries)
}

// acceptedRequestWithLabelContent 插入并真接受夹具委托，建单时带上给定的寄件与收件地址要素（nil 即那一段不报）。
func acceptedRequestWithLabelContent(
	t *testing.T,
	repository *adapter.ShipmentRequests,
	transactor bentoapp.Transactor,
	sender, delivery map[domain.AddressElementName]string,
) {
	t.Helper()
	ctx := t.Context()
	spec := submittedShipmentRequestSpec(t, "req-key-1", "request-1")
	spec.Elements = domain.NewDeclaredAddressElements(
		labelContentElements(t, domain.SenderPlaceDataGroup(), sender),
		labelContentElements(t, domain.DeliveryPlaceDataGroup(), delivery),
	)
	request, err := domain.SubmitShipmentRequest(spec)
	if err != nil {
		t.Fatalf("建单：%v", err)
	}
	mustInsert(t, transactor, ctx, repository, request)
	accepted, err := mustFind(t, repository, ctx, "req-key-1").Decide(acceptanceDecisionSpec(t))
	if err != nil {
		t.Fatalf("形成接受：%v", err)
	}
	mustSave(t, transactor, ctx, repository, requestIdentity(t, "req-key-1"), accepted)
}

func loadLabelRequestContent(t *testing.T, source ports.LabelRequestContentSource, transaction domain.LabelTransaction) ports.LabelRequestContentAnswer {
	t.Helper()
	answer, err := source.LoadLabelRequestContent(t.Context(), domain.LabelChannelEndpoint{}, transaction)
	if err != nil {
		t.Fatalf("译面单内容：%v", err)
	}
	return answer
}

// Covers: 内容齐——寄收件两方的十格要素各归各位，重量与外廓取客户申报的字面值与单位、不换算。
func TestLabelRequestContentIsReadFromTheAcceptedRequest(t *testing.T) {
	repository, transactor, _ := newShipmentRequests(t)
	sender := map[domain.AddressElementName]string{
		domain.NameElement: "SYN Hub", domain.Street1Element: "1 Hub Rd", domain.CityElement: "Carson", domain.RegionElement: "CA",
		domain.PostalCodeElement: "90745", domain.CountryCodeElement: "US",
	}
	acceptedRequestWithLabelContent(t, repository, transactor, sender, labelContentAddress)

	answer := loadLabelRequestContent(t, repository, establishedLabelTransactionFixture(t, "tenant-1", "lt-1", "parcel-1"))
	if answer.Outcome != ports.LabelRequestContentComplete || len(answer.Missing) != 0 {
		t.Fatalf("outcome = %s missing = %v, want COMPLETE", answer.Outcome, answer.Missing)
	}
	wantRecipient := ports.LabelPartyContent{
		Name: "Ada Lovelace", Company: "SYN Analytical", Street1: "2 Analytical Ave", Street2: "Apt 3", City: "Austin", Region: "TX",
		PostalCode: "73301", Country: "US", Phone: "5125550100", Email: "ada@syn.example",
	}
	wantShipper := ports.LabelPartyContent{Name: "SYN Hub", Street1: "1 Hub Rd", City: "Carson", Region: "CA", PostalCode: "90745", Country: "US"}
	if answer.Content.Recipient != wantRecipient || answer.Content.Shipper != wantShipper {
		t.Fatalf("两方 = %+v / %+v", answer.Content.Shipper, answer.Content.Recipient)
	}
	wantParcels := []ports.LabelParcelContent{{
		Parcel:      mustBuild(t, domain.NewDeclaredParcelID, "parcel-1"),
		WeightValue: "2.5", WeightUnit: "kg", Length: "30", Width: "20", Height: "10", DimensionUnit: "cm",
	}}
	if !reflect.DeepEqual(answer.Content.Parcels, wantParcels) {
		t.Fatalf("逐件 = %+v", answer.Content.Parcels)
	}
}

// Covers: 缺格在这里列出来而不是让渠道去拒——收件缺街道、第二件没申报重量，两格按序都在；已译出的部分仍交回，
// 渠道已给的面单号带在那一件上（作废与查询用）。
func TestLabelRequestContentListsEveryMissingField(t *testing.T) {
	repository, transactor, _ := newShipmentRequests(t)
	withoutStreet := map[domain.AddressElementName]string{}
	for element, value := range labelContentAddress {
		if element != domain.Street1Element {
			withoutStreet[element] = value
		}
	}
	acceptedRequestWithLabelContent(t, repository, transactor, labelContentAddress, withoutStreet)

	answer := loadLabelRequestContent(t, repository, recordedLabelTransactionFixture(t, "tenant-1", "lt-1"))
	if answer.Outcome != ports.LabelRequestContentIncomplete || !reflect.DeepEqual(answer.Missing, []string{"parcel parcel-2 weight", "recipient.street1"}) {
		t.Fatalf("outcome = %s missing = %v", answer.Outcome, answer.Missing)
	}
	if answer.Content.Recipient.City != "Austin" || len(answer.Content.Parcels) != 2 || answer.Content.Parcels[0].ChannelIdentifier != "channel-parcel-1" ||
		answer.Content.Parcels[1].WeightValue != "" {
		t.Fatalf("content = %+v", answer.Content)
	}
}

// Covers: 一段地址要素整段没报按「这一方整段缺」记；覆盖的包裹不属任何已接受委托答读不到，指名是哪一件。
func TestLabelRequestContentAnswersAbsentAddressesAndForeignParcels(t *testing.T) {
	repository, transactor, _ := newShipmentRequests(t)
	acceptedRequestWithLabelContent(t, repository, transactor, nil, nil)

	absent := loadLabelRequestContent(t, repository, establishedLabelTransactionFixture(t, "tenant-1", "lt-1", "parcel-1"))
	if absent.Outcome != ports.LabelRequestContentIncomplete || !reflect.DeepEqual(absent.Missing, []string{"recipient address", "shipper address"}) {
		t.Fatalf("outcome = %s missing = %v", absent.Outcome, absent.Missing)
	}

	foreign := loadLabelRequestContent(t, repository, establishedLabelTransactionFixture(t, "tenant-1", "lt-2", "parcel-9"))
	if foreign.Outcome != ports.LabelRequestContentSourceMissing || !reflect.DeepEqual(foreign.Missing, []string{"parcel parcel-9"}) {
		t.Fatalf("outcome = %s missing = %v", foreign.Outcome, foreign.Missing)
	}
	otherTenant := loadLabelRequestContent(t, repository, establishedLabelTransactionFixture(t, "tenant-b", "lt-3", "parcel-1"))
	if otherTenant.Outcome != ports.LabelRequestContentSourceMissing {
		t.Fatalf("别的租户的交易读到了本租户的委托：%s", otherTenant.Outcome)
	}
}
