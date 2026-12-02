package domain_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// Covers: PS CONTEXT「地址要素」——邮编与国家 / 地区码两要素名字面 POSTAL_CODE / COUNTRY_CODE；条目名由资料范围原词与要素名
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

// Covers: dox/contexts/parcel-shipment.md「地址要素」——封闭十要素：邮编、国家 / 地区码之外的八格是向渠道买面单要的。每格
// 各有名字面与条目名，按名取值各归各位，没报的那格如实缺席；两组内容相同的要素相等（提交命令的重放比对靠它）。
func TestTheAddressElementSetCoversWhatALabelNeeds(t *testing.T) {
	words := map[domain.AddressElementName]string{
		domain.PostalCodeElement: "POSTAL_CODE", domain.CountryCodeElement: "COUNTRY_CODE", domain.NameElement: "NAME",
		domain.CompanyElement: "COMPANY", domain.Street1Element: "STREET_1", domain.Street2Element: "STREET_2",
		domain.CityElement: "CITY", domain.RegionElement: "REGION", domain.PhoneElement: "PHONE", domain.EmailElement: "EMAIL",
	}
	names := domain.AddressElementNames()
	if len(names) != len(words) {
		t.Fatalf("要素 %d 个，want %d", len(names), len(words))
	}
	var entries []domain.CanonicalContentEntry
	for _, name := range names {
		if name.String() != words[name] {
			t.Fatalf("要素名 = %q, want %q", name, words[name])
		}
		if name == domain.Street2Element {
			continue // 这一格故意不报
		}
		entries = append(entries, contentEntry(t, "DELIVERY_PLACE."+words[name], "SYN-"+words[name]))
	}

	elements := domain.AddressElementsOf(domain.DeliveryPlaceDataGroup(), entries)
	for _, name := range names {
		value, declared := elements.Value(name)
		if name == domain.Street2Element {
			if declared {
				t.Fatalf("没报的街道二读成了在场：%q", value)
			}
			continue
		}
		if !declared || value != "SYN-"+words[name] {
			t.Fatalf("%s = %q declared = %v", name, value, declared)
		}
	}
	if _, declared := elements.Value(domain.AddressElementName(0)); declared {
		t.Fatal("集外的要素名读出了值")
	}
	if again := domain.AddressElementsOf(domain.DeliveryPlaceDataGroup(), entries); again != elements {
		t.Fatal("内容相同的两组要素不相等")
	}
	if domain.AddressElementsOf(domain.SenderPlaceDataGroup(), entries) != (domain.AddressElements{}) {
		t.Fatal("收件范围的条目被读进了寄件范围")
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
