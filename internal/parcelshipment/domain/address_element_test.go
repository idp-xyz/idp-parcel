package domain_test

import (
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// Covers: PS CONTEXT「地址要素」——封闭要素集里最早的两个，名字面 POSTAL_CODE / COUNTRY_CODE；条目名由资料范围原词与要素名
// 两段组成（既有 name/value 条目的点号命名法），寄件与收件各有各的条目，同名要素在两个范围里是两条不同的内容。
func TestAddressElementEntryNamesAreScopedByDataGroup(t *testing.T) {
	cases := map[string]string{
		domain.AddressElementEntryName(domain.DeliveryPlaceDataGroup(), domain.PostalCodeElement):  "DELIVERY_PLACE.POSTAL_CODE",
		domain.AddressElementEntryName(domain.DeliveryPlaceDataGroup(), domain.CountryCodeElement): "DELIVERY_PLACE.COUNTRY_CODE",
		domain.AddressElementEntryName(domain.SenderPlaceDataGroup(), domain.PostalCodeElement):    "SENDER_PLACE.POSTAL_CODE",
		domain.AddressElementEntryName(domain.SenderPlaceDataGroup(), domain.CountryCodeElement):   "SENDER_PLACE.COUNTRY_CODE",
	}
	for got, want := range cases {
		if got != want {
			t.Fatalf("entry name = %q, want %q", got, want)
		}
	}
	if domain.PostalCodeElement.String() != "POSTAL_CODE" || domain.CountryCodeElement.String() != "COUNTRY_CODE" {
		t.Fatalf("element names = %q / %q", domain.PostalCodeElement, domain.CountryCodeElement)
	}
	if (domain.AddressElementName(0)).String() != "" {
		t.Fatal("the zero element name has a word")
	}
}

// Covers: 裁决 1「读口按要素名取值」与「既有快照缺这两个要素即未提供，如实答缺」——从一段范围条目里只认本上下文
// 定名的条目，别的条目（租户约定的名字、别的范围的同名要素）一律不认；值原样交，不规范化；缺席如实。
func TestAddressElementsAreReadByClosedEntryNameOnly(t *testing.T) {
	entries := []domain.CanonicalContentEntry{
		contentEntry(t, "recipient.address", "1 Example Street, Berlin"),
		contentEntry(t, "DELIVERY_PLACE.POSTAL_CODE", " SYN-100115 "),
		contentEntry(t, "SENDER_PLACE.POSTAL_CODE", "SYN-200001"),
		contentEntry(t, "SENDER_PLACE.COUNTRY_CODE", "SYN-CC2"),
		contentEntry(t, "postal_code", "99999"),
	}

	destination := domain.AddressElementsOf(domain.DeliveryPlaceDataGroup(), entries)
	postal, declared := destination.PostalCode()
	if !declared || postal != " SYN-100115 " {
		t.Fatalf("destination postal = %q declared = %v; 值要原样，不去空白不规范化", postal, declared)
	}
	if country, declared := destination.CountryCode(); declared || country != "" {
		t.Fatalf("destination country = %q declared = %v; 收件范围上没报国家 / 地区码，不拿寄件的顶", country, declared)
	}

	origin := domain.AddressElementsOf(domain.SenderPlaceDataGroup(), entries)
	if postal, declared := origin.PostalCode(); !declared || postal != "SYN-200001" {
		t.Fatalf("origin postal = %q declared = %v", postal, declared)
	}
	if country, declared := origin.CountryCode(); !declared || country != "SYN-CC2" {
		t.Fatalf("origin country = %q declared = %v", country, declared)
	}

	if !domain.AddressElementsOf(domain.DeliveryPlaceDataGroup(), nil).Empty() {
		t.Fatal("没有任何条目却报告有要素")
	}

	// 全是空白的值不是空串：它不是 CanonicalContentEntry 定义的「显式清空」，原样在场——为判在场先去空白也是一次规范化。
	blank := domain.AddressElementsOf(domain.DeliveryPlaceDataGroup(), []domain.CanonicalContentEntry{
		contentEntry(t, "DELIVERY_PLACE.COUNTRY_CODE", "   "),
	})
	if country, declared := blank.CountryCode(); !declared || country != "   " {
		t.Fatalf("blank country = %q declared = %v; 全空白的值要原样在场，与「没报」分得开", country, declared)
	}
}

// Covers: 封闭集扩到人、街道与地址性质（dox/decisions.md「寄收件人资料」）——各要素有自己的名字面与条目名，按名读值、原样交；
// 寄件与收件的同名格互不相顶；只报了联系人的一段不算缺席。
func TestTheClosedSetCarriesContactAndStreetCells(t *testing.T) {
	want := map[domain.AddressElementName]string{
		domain.PostalCodeElement: "POSTAL_CODE", domain.CountryCodeElement: "COUNTRY_CODE", domain.RegionElement: "REGION",
		domain.CityElement: "CITY", domain.AddressLineElement: "ADDRESS_LINE",
		domain.ContactNameElement: "CONTACT_NAME", domain.ContactPhoneElement: "CONTACT_PHONE",
		domain.AddressNatureElement: "ADDRESS_NATURE",
	}
	names := domain.AddressElementNames()
	if len(names) != len(want) {
		t.Fatalf("封闭集有 %d 个要素, want %d", len(names), len(want))
	}
	var entries []domain.CanonicalContentEntry
	for _, name := range names {
		if name.String() != want[name] {
			t.Fatalf("要素名 = %q, want %q", name, want[name])
		}
		entries = append(entries,
			contentEntry(t, "DELIVERY_PLACE."+want[name], " 收 "+want[name]),
			contentEntry(t, "SENDER_PLACE."+want[name], "寄 "+want[name]))
	}
	destination := domain.AddressElementsOf(domain.DeliveryPlaceDataGroup(), entries)
	origin := domain.AddressElementsOf(domain.SenderPlaceDataGroup(), entries)
	for _, name := range names {
		if value, declared := destination.Value(name); !declared || value != " 收 "+want[name] {
			t.Fatalf("收件 %s = %q declared = %v; 值要原样", name, value, declared)
		}
		if value, declared := origin.Value(name); !declared || value != "寄 "+want[name] {
			t.Fatalf("寄件 %s = %q declared = %v", name, value, declared)
		}
	}
	if value, declared := destination.Value(domain.AddressElementName(0)); declared || value != "" {
		t.Fatal("集外的名字读出了值")
	}

	contactOnly := domain.AddressElementsOf(domain.DeliveryPlaceDataGroup(), []domain.CanonicalContentEntry{
		contentEntry(t, "DELIVERY_PLACE.CONTACT_NAME", "合成收件人"),
	})
	if contactOnly.Empty() {
		t.Fatal("只报了联系人的一段被读成缺席")
	}
	if _, declared := contactOnly.PostalCode(); declared {
		t.Fatal("没报的邮编在场")
	}
}

// Covers: CanonicalContentEntry 把「显式清空」定为一条值为空的条目——对地址要素而言清空后的值不是一个邮编，读口按
// 缺席答（消费方拿到空串无处可用），但同名多条时不挑一条：那是坏内容，两条都不认。
func TestAnExplicitlyClearedOrDuplicatedAddressElementReadsAsAbsent(t *testing.T) {
	cleared := domain.AddressElementsOf(domain.DeliveryPlaceDataGroup(), []domain.CanonicalContentEntry{
		contentEntry(t, "DELIVERY_PLACE.POSTAL_CODE", ""),
	})
	if _, declared := cleared.PostalCode(); declared {
		t.Fatal("显式清空的邮编被读成了在场")
	}

	duplicated := domain.AddressElementsOf(domain.DeliveryPlaceDataGroup(), []domain.CanonicalContentEntry{
		contentEntry(t, "DELIVERY_PLACE.POSTAL_CODE", "SYN-100115"),
		contentEntry(t, "DELIVERY_PLACE.POSTAL_CODE", "SYN-100117"),
	})
	if postal, declared := duplicated.PostalCode(); declared {
		t.Fatalf("同名两条矛盾的邮编被挑了一条 %q", postal)
	}
}

// Covers: 地址性质只收 COMMERCIAL / RESIDENTIAL——提交、补充与修订三道规范化门都拒词表外的值；没报与显式清空照旧放行，
// 收件那一段报了的词按名读得出来。
func TestTheAddressNatureIsAClosedVocabularyAtEveryCanonicalizationGate(t *testing.T) {
	spec := func(value string) domain.SubmissionPayloadSpec {
		return domain.SubmissionPayloadSpec{
			RequestReference:  mustAddressID(t, domain.NewShipmentRequestID, "request-nature-1"),
			DeclaredParcelIDs: []domain.DeclaredParcelID{mustAddressID(t, domain.NewDeclaredParcelID, "parcel-nature-1")},
			Scope:             []domain.CanonicalContentEntry{contentEntry(t, "DELIVERY_PLACE.ADDRESS_NATURE", value)},
		}
	}
	canonical, err := domain.CanonicalizeSubmission(spec("RESIDENTIAL"))
	if err != nil {
		t.Fatalf("RESIDENTIAL 该收：%v", err)
	}
	if nature, declared := canonical.DeclaredElements().InGroup(domain.DeliveryPlaceDataGroup()).AddressNature(); !declared || nature != "RESIDENTIAL" {
		t.Fatalf("收件地址性质 = %q/%v", nature, declared)
	}
	if _, err := domain.CanonicalizeSubmission(spec("")); err != nil {
		t.Fatalf("显式清空该放行：%v", err)
	}
	for _, bad := range []string{"residential", "HOUSE", " RESIDENTIAL"} {
		if _, err := domain.CanonicalizeSubmission(spec(bad)); !errors.Is(err, domain.ErrAddressNatureMalformed) {
			t.Fatalf("提交 %q：err=%v，想要 ErrAddressNatureMalformed", bad, err)
		}
		supplement := spec(bad)
		supplement.BasisVersion = mustAddressID(t, domain.NewSubmissionVersionID, "SUBV-BASIS-1")
		if _, err := domain.CanonicalizeCustomerSupplement(supplement); !errors.Is(err, domain.ErrAddressNatureMalformed) {
			t.Fatalf("补充 %q：err=%v，想要 ErrAddressNatureMalformed", bad, err)
		}
	}
}

func mustAddressID[T any](t *testing.T, build func(string) (T, error), value string) T {
	t.Helper()
	built, err := build(value)
	if err != nil {
		t.Fatalf("构造 %q：%v", value, err)
	}
	return built
}

// Covers: 过界的地理投影只在收件一侧带地址性质，寄件一侧不带；人与街道照旧不过界。
func TestTheCarriedGeoProjectionTakesOnlyTheRecipientAddressNature(t *testing.T) {
	elements := domain.NewDeclaredAddressElements(
		domain.AddressElementsOf(domain.SenderPlaceDataGroup(), []domain.CanonicalContentEntry{
			contentEntry(t, "SENDER_PLACE.POSTAL_CODE", "518000"),
			contentEntry(t, "SENDER_PLACE.ADDRESS_NATURE", "COMMERCIAL"),
		}),
		domain.AddressElementsOf(domain.DeliveryPlaceDataGroup(), []domain.CanonicalContentEntry{
			contentEntry(t, "DELIVERY_PLACE.POSTAL_CODE", "90001"),
			contentEntry(t, "DELIVERY_PLACE.ADDRESS_NATURE", "RESIDENTIAL"),
		}),
	)
	geo := domain.GeoProjectionOf(elements)
	if nature, declared := geo.Delivery().AddressNature(); !declared || nature != "RESIDENTIAL" {
		t.Fatalf("收件地址性质 = %q/%v", nature, declared)
	}
	if _, declared := geo.Sender().AddressNature(); declared {
		t.Fatal("寄件一侧带了地址性质")
	}
	if _, declared := domain.GeoProjectionOf(domain.NewDeclaredAddressElements(
		domain.AddressElementsOf(domain.SenderPlaceDataGroup(), nil),
		domain.AddressElementsOf(domain.DeliveryPlaceDataGroup(), []domain.CanonicalContentEntry{contentEntry(t, "DELIVERY_PLACE.POSTAL_CODE", "90001")}),
	)).Delivery().AddressNature(); declared {
		t.Fatal("没报却带了地址性质")
	}
}
