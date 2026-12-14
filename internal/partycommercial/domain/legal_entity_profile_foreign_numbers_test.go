package domain_test

import (
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

func foreignTax(t *testing.T, country, typeCode, number string) domain.TaxRegistrationNumber {
	t.Helper()
	code, err := domain.NewRegistrationNumberTypeCode(typeCode)
	if err != nil {
		t.Fatal(err)
	}
	value, err := domain.NewRegistrationNumber(number)
	if err != nil {
		t.Fatal(err)
	}
	if country == "" {
		tax, err := domain.NewTaxRegistrationNumber(code, value)
		if err != nil {
			t.Fatal(err)
		}
		return tax
	}
	issuing, err := domain.NewRegistrationCountryCode(country)
	if err != nil {
		t.Fatal(err)
	}
	tax, err := domain.NewTaxRegistrationNumberIn(issuing, code, value)
	if err != nil {
		t.Fatal(err)
	}
	return tax
}

// Covers: 监管登记号可以点名发号的国家 / 地区——同一类型代码在两国各登一个不算重复；同国同类型同号才算；存放次序只有一种
// （没点名的在前，其后按国家、类型、号）。
func TestTaxRegistrationNumbersMayNameTheirIssuingCountry(t *testing.T) {
	country, err := domain.NewRegistrationCountryCode("CN")
	if err != nil {
		t.Fatal(err)
	}
	address, err := domain.NewRegisteredAddress(country, []string{"SYN 一号路"})
	if err != nil {
		t.Fatal(err)
	}
	numbers := []domain.TaxRegistrationNumber{
		foreignTax(t, "GB", "VAT", "SYN-GB-1"), foreignTax(t, "DE", "VAT", "SYN-DE-1"),
		foreignTax(t, "", "SYN-XA-TAX", "SYN-XA-TAX-0001"), foreignTax(t, "DE", "EORI", "SYN-DE-1"),
	}
	content, err := domain.NewLegalEntityProfileContent(address, numbers, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, number := range content.TaxNumbers() {
		issuing, _ := number.IssuingCountry()
		got = append(got, issuing.String()+"/"+number.TypeCode().String())
	}
	if want := "/SYN-XA-TAX DE/EORI DE/VAT GB/VAT"; strings.Join(got, " ") != want {
		t.Fatalf("存放次序 = %v, want %s", got, want)
	}
	reversed := []domain.TaxRegistrationNumber{numbers[3], numbers[2], numbers[1], numbers[0]}
	again, err := domain.NewLegalEntityProfileContent(address, reversed, nil, nil)
	if err != nil || len(again.TaxNumbers()) != 4 || again.TaxNumbers()[1] != content.TaxNumbers()[1] {
		t.Fatalf("换个录入次序存放次序变了：%v %v", again.TaxNumbers(), err)
	}
	if _, err := domain.NewLegalEntityProfileContent(address, append(numbers, foreignTax(t, "DE", "VAT", "SYN-DE-1")), nil, nil); err == nil {
		t.Fatal("同国同类型同号登两次该拒")
	}
	if _, err := domain.NewTaxRegistrationNumberIn(domain.RegistrationCountryCode{}, numbers[0].TypeCode(), numbers[0].Number()); err == nil {
		t.Fatal("点名却没给国家该拒")
	}
}

// Covers: 公司自己的联系方式——各格去首尾空白，三格都空即不带；邮箱没有「@」、网址带空白、任一格过长都拒。
func TestProfileChannelsGuardTheirShape(t *testing.T) {
	channels, err := domain.NewProfileChannels(&domain.ProfileChannels{Phone: " +86 000 0000 0000 ", Email: "syn@example.invalid", Website: " example.invalid "})
	if err != nil || channels == nil || *channels != (domain.ProfileChannels{Phone: "+86 000 0000 0000", Email: "syn@example.invalid", Website: "example.invalid"}) {
		t.Fatalf("channels = %+v, %v", channels, err)
	}
	for _, empty := range []*domain.ProfileChannels{nil, {}, {Phone: "  ", Website: "\t"}} {
		if got, err := domain.NewProfileChannels(empty); err != nil || got != nil {
			t.Fatalf("三格都空该是不带：%+v %v", got, err)
		}
	}
	for name, bad := range map[string]domain.ProfileChannels{
		"邮箱没有 @": {Email: "syn.example.invalid"},
		"邮箱带空格":  {Email: "syn @example.invalid"},
		"网址带空白":  {Website: "example .invalid"},
		"电话过长":   {Phone: strings.Repeat("0", 201)},
	} {
		if _, err := domain.NewProfileChannels(&bad); err == nil {
			t.Errorf("%s：该拒", name)
		}
	}
}
