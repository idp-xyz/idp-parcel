package domain_test

import (
	"encoding/base64"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// must 给只会在用例自身写错时才失败的构造用：多值函数的结果可以直接传进来，失败即 panic。
func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

// Covers: 地址上单列的城市、省州、邮编去首尾空白后保存；没填的地址读回是零值；带换行或超长的拒。
func TestAddressPartsAreTrimmedAndBounded(t *testing.T) {
	country := must(domain.NewRegistrationCountryCode("CN"))
	address, err := domain.NewRegisteredAddressWithParts(country, []string{"SYN 路 1 号"}, domain.AddressParts{City: " SYN 市 ", Subdivision: "广东省", PostalCode: " 518000"})
	if err != nil {
		t.Fatal(err)
	}
	if got := address.Parts(); got != (domain.AddressParts{City: "SYN 市", Subdivision: "广东省", PostalCode: "518000"}) {
		t.Fatalf("parts = %+v", got)
	}
	plain := must(domain.NewRegisteredAddress(country, []string{"SYN 路 1 号"}))
	if !plain.Parts().Empty() {
		t.Fatalf("没填的地址读出了 %+v", plain.Parts())
	}
	for name, parts := range map[string]domain.AddressParts{
		"城市带换行": {City: "SYN\n市"},
		"邮编超长":  {PostalCode: strings.Repeat("9", 21)},
		"省州超长":  {Subdivision: strings.Repeat("省", 101)},
	} {
		if _, err := domain.NewRegisteredAddressWithParts(country, []string{"SYN 路 1 号"}, parts); err == nil {
			t.Errorf("%s：该拒却收了", name)
		}
	}
}

// Covers: 监管登记号的有效期是一个日历日；不标即长期有效；不是日历日的拒。
func TestTaxRegistrationNumbersMayCarryAValidUntilDate(t *testing.T) {
	number := must(domain.NewTaxRegistrationNumber(
		must(domain.NewRegistrationNumberTypeCode("SYN-AEO")), must(domain.NewRegistrationNumber("SYN-AEO-0001"))))
	if _, has := number.ValidUntil(); has {
		t.Fatal("没标有效期的号读出了有效期")
	}
	dated := must(number.WithValidUntil(" 2027-03-31 "))
	if date, has := dated.ValidUntil(); !has || date != "2027-03-31" {
		t.Fatalf("validUntil = %q %v", date, has)
	}
	for _, bad := range []string{"2027-02-30", "2027/03/31", "2027-3-31", "明年"} {
		if _, err := number.WithValidUntil(bad); err == nil {
			t.Errorf("%q：该拒却收了", bad)
		}
	}
}

// Covers: 公司概况各格规范化；全部为空即不带；金额、币种、日期、上级公司的形状不对都拒。
func TestCompanyFactsAreCanonicalised(t *testing.T) {
	facts := must(domain.NewLegalEntityCompanyFacts(&domain.LegalEntityCompanyFacts{
		CommonName: "  SYN Co  ", EnglishName: " SYN Company ", LegalForm: " 有限责任公司 ", IncorporationDate: "2019-07-01",
		RegisteredCapital: &domain.RegisteredCapital{Amount: " 5000000.00 ", Currency: "CNY"}, ParentLegalEntityID: " SYN-LE-HQ ",
	}))
	if facts.CommonName != "SYN Co" || facts.EnglishName != "SYN Company" || facts.LegalForm != "有限责任公司" || facts.IncorporationDate != "2019-07-01" || *facts.RegisteredCapital != (domain.RegisteredCapital{Amount: "5000000.00", Currency: "CNY"}) || facts.ParentLegalEntityID != "SYN-LE-HQ" {
		t.Fatalf("facts = %+v %+v", facts, facts.RegisteredCapital)
	}
	if empty := must(domain.NewLegalEntityCompanyFacts(&domain.LegalEntityCompanyFacts{CommonName: " ", EnglishName: " ", LegalForm: "  "})); empty != nil {
		t.Fatalf("全部为空该是不带：%+v", empty)
	}
	for name, bad := range map[string]domain.LegalEntityCompanyFacts{
		"金额带千分位":  {RegisteredCapital: &domain.RegisteredCapital{Amount: "5,000,000", Currency: "CNY"}},
		"金额为负":    {RegisteredCapital: &domain.RegisteredCapital{Amount: "-1", Currency: "CNY"}},
		"金额前导零":   {RegisteredCapital: &domain.RegisteredCapital{Amount: "0500", Currency: "CNY"}},
		"币种小写":    {RegisteredCapital: &domain.RegisteredCapital{Amount: "1", Currency: "cny"}},
		"日期不存在":   {IncorporationDate: "2019-02-30"},
		"常用名换行":   {CommonName: "A\nB"},
		"英文名含空字符": {EnglishName: "A\x00B"},
		"法律形式换行":  {LegalForm: "有限\n公司"},
	} {
		if _, err := domain.NewLegalEntityCompanyFacts(&bad); err == nil {
			t.Errorf("%s：该拒却收了", name)
		}
	}
	if err := domain.RegisteredCapitalCurrencyInCatalogue(&domain.LegalEntityCompanyFacts{RegisteredCapital: &domain.RegisteredCapital{Amount: "1", Currency: "ZZZ"}}); err == nil {
		t.Error("目录外的币种过了目录门")
	}
	if err := domain.RegisteredCapitalCurrencyInCatalogue(facts); err != nil {
		t.Errorf("CNY 没过目录门：%v", err)
	}
}

// Covers: 公司标志只收 PNG 与 JPEG，文件头要对得上媒体类型，大小有上限，base64 要是规范写法。
func TestProfileLogoGuardsTypeSizeAndSignature(t *testing.T) {
	png := append([]byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A}, make([]byte, 64)...)
	encode := base64.StdEncoding.EncodeToString
	if _, err := domain.NewProfileLogo(&domain.ProfileLogo{MediaType: "image/png", Data: encode(png)}); err != nil {
		t.Fatal(err)
	}
	if logo, err := domain.NewProfileLogo(nil); logo != nil || err != nil {
		t.Fatalf("nil = %+v %v", logo, err)
	}
	tooBig := append([]byte{0xFF, 0xD8, 0xFF}, make([]byte, domain.ProfileLogoByteLimit)...)
	for name, bad := range map[string]domain.ProfileLogo{
		"SVG":           {MediaType: "image/svg+xml", Data: encode([]byte("<svg/>"))},
		"自称 PNG 的 JPEG": {MediaType: "image/png", Data: encode([]byte{0xFF, 0xD8, 0xFF, 0xE0})},
		"超过上限":          {MediaType: "image/jpeg", Data: encode(tooBig)},
		"空图":            {MediaType: "image/png", Data: ""},
		"不是 base64":     {MediaType: "image/png", Data: "不是图"},
		"base64 带换行":    {MediaType: "image/png", Data: encode(png)[:20] + "\n" + encode(png)[20:]},
	} {
		if _, err := domain.NewProfileLogo(&bad); err == nil {
			t.Errorf("%s：该拒却收了", name)
		}
	}
}

// Covers: 收款账户的清算行号与中间行去空白后保存；一个币种至多一个默认账户；公司不能是自己的上级。
func TestBankAccountDefaultsAndSelfParentAreRefused(t *testing.T) {
	accounts := []domain.LegalEntityBankAccount{
		{HolderName: "SYN 户名", BankName: "SYN 银行", AccountNumber: "SYN-0001", Currency: "USD", ClearingCode: " 000000000 ", IntermediaryBankName: " SYN 代理行 ", IntermediarySwiftCode: " SYNBUS33 ", DefaultForCurrency: true},
		{HolderName: "SYN 户名", BankName: "SYN 银行", AccountNumber: "SYN-0002", Currency: "USD"},
		{HolderName: "SYN 户名", BankName: "SYN 银行", AccountNumber: "SYN-0003", Currency: "CNY", DefaultForCurrency: true},
	}
	kept := must(domain.NewLegalEntityBankAccounts(accounts))
	if kept[0].ClearingCode != "000000000" || kept[0].IntermediaryBankName != "SYN 代理行" || kept[0].IntermediarySwiftCode != "SYNBUS33" || !kept[0].DefaultForCurrency || !kept[2].DefaultForCurrency {
		t.Fatalf("accounts = %+v", kept)
	}
	accounts[1].DefaultForCurrency = true
	if _, err := domain.NewLegalEntityBankAccounts(accounts); err == nil {
		t.Fatal("同一币种两个默认账户该拒")
	}

	country := must(domain.NewRegistrationCountryCode("CN"))
	address := must(domain.NewRegisteredAddress(country, []string{"SYN 路 1 号"}))
	content := must(domain.NewLegalEntityProfileContentWithSupplement(address, nil, nil, nil, domain.LegalEntityProfileSupplement{
		CompanyFacts: &domain.LegalEntityCompanyFacts{ParentLegalEntityID: "SYN-LE-01"},
	}))
	tenant, basis := must(domain.NewTenantID("SYN-TENANT-01")), must(domain.NewLegalEntityProfileBasisReference("SYN-BASIS"))
	at := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	if _, err := domain.NewLegalEntityProfileRevision(tenant, must(domain.NewLegalEntityReference("SYN-LE-01")), 1, basis, at, content); err == nil {
		t.Fatal("自己当自己的上级该拒")
	}
	if _, err := domain.NewLegalEntityProfileRevision(tenant, must(domain.NewLegalEntityReference("SYN-LE-02")), 1, basis, at, content); err != nil {
		t.Fatal(err)
	}
}
