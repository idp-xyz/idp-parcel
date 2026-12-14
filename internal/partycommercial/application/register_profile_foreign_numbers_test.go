package application_test

import (
	"context"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

func issuedIn(t *testing.T, country, typeCode, number string) domain.TaxRegistrationNumber {
	t.Helper()
	tax, err := domain.NewTaxRegistrationNumberIn(
		identityValue(t, domain.NewRegistrationCountryCode, country),
		identityValue(t, domain.NewRegistrationNumberTypeCode, typeCode),
		identityValue(t, domain.NewRegistrationNumber, number),
	)
	if err != nil {
		t.Fatal(err)
	}
	return tax
}

// Covers: 法人资料上点名了发号国家 / 地区的监管登记号按那一国的目录判——中国公司登得上德国的 EORI；那一国没有这一类、
// 号不合那一国的格式、拿那一国的身份层类型来登都拒；不点名的照旧按注册国家判，注册国家的类型代码拿到别国去用登不上。
func TestLegalEntityProfileJudgesANumberByItsIssuingCountry(t *testing.T) {
	types := newFakeNumberTypes(t)
	types.byCountry["DE"] = []domain.RegistrationNumberTypeRegistration{
		numberType(t, "DE", "SYN-XB-EORI", domain.RegistrationNumberProfileLayer, `SYN-XB-EORI-[0-9]{4}`),
		numberType(t, "DE", "SYN-XB-LIFETIME", domain.RegistrationNumberIdentityLayer, `SYN-XB-[0-9]{6}`),
	}
	entities := &fakeLegalEntities{registration: profileLegalEntity(t, "CN"), found: true}
	for name, testCase := range map[string]struct {
		numbers []domain.TaxRegistrationNumber
		refusal string
	}{
		"别国发的号按别国的目录判":   {[]domain.TaxRegistrationNumber{issuedIn(t, "DE", "SYN-XB-EORI", "SYN-XB-EORI-0001")}, ""},
		"本国的与别国的可以同登":    {[]domain.TaxRegistrationNumber{issuedIn(t, "DE", "SYN-XB-EORI", "SYN-XB-EORI-0001"), issuedIn(t, "CN", "SYN-XA-TAX", "SYN-XA-TAX-0001")}, ""},
		"别国没有这一类":        {[]domain.TaxRegistrationNumber{issuedIn(t, "DE", "SYN-XA-TAX", "SYN-XA-TAX-0001")}, "未登记"},
		"不合别国的格式":        {[]domain.TaxRegistrationNumber{issuedIn(t, "DE", "SYN-XB-EORI", "SYN-XB-EORI-1")}, "格式"},
		"别国的身份层类型不当资料号登": {[]domain.TaxRegistrationNumber{issuedIn(t, "DE", "SYN-XB-LIFETIME", "SYN-XB-000001")}, "资料层只收税务登记号"},
		"目录里没有那一国":       {[]domain.TaxRegistrationNumber{issuedIn(t, "FR", "SYN-XB-EORI", "SYN-XB-EORI-0001")}, "未登记"},
	} {
		t.Run(name, func(t *testing.T) {
			profiles := newFakeProfiles()
			handler := application.NewRegisterLegalEntityProfileHandler(profiles, entities, types)
			command := profileCommand(t, 1, "CN", "", "", "SYN 抬头")
			command.TaxNumbers = testCase.numbers
			got := registerProfile(t, handler, command)
			if testCase.refusal == "" {
				if got.Outcome() != application.LegalEntityProfileRegistered {
					t.Fatalf("outcome = %s（%v），要 REGISTERED", got.Outcome(), got.Cause())
				}
				return
			}
			if got.Outcome() != application.LegalEntityProfileNotAccepted || !strings.Contains(got.Cause().Error(), testCase.refusal) {
				t.Fatalf("outcome = %s（%v），要未受理并说 %q", got.Outcome(), got.Cause(), testCase.refusal)
			}
		})
	}
}

// Covers: 点名的发号国家 / 地区本公司得启用着；注册国家自己的号不为此多判一遍。
func TestAForeignNumberNeedsItsIssuingCountryEnabled(t *testing.T) {
	types := newFakeNumberTypes(t)
	types.byCountry["DE"] = []domain.RegistrationNumberTypeRegistration{
		numberType(t, "DE", "SYN-XB-EORI", domain.RegistrationNumberProfileLayer, `SYN-XB-EORI-[0-9]{4}`),
	}
	book := newEnablementBook()
	book.enable(t, domain.ReferenceKindCountry, "CN")
	handler := application.NewRegisterLegalEntityProfileHandler(
		newFakeProfiles(), &fakeLegalEntities{registration: profileLegalEntity(t, "CN"), found: true}, types,
	).WithEnabledReferences(book.gate)
	command := profileCommand(t, 1, "CN", "", "", "SYN 抬头")
	command.TaxNumbers = []domain.TaxRegistrationNumber{issuedIn(t, "DE", "SYN-XB-EORI", "SYN-XB-EORI-0001")}

	got := registerProfile(t, handler, command)
	if got.Outcome() != application.LegalEntityProfileNotAccepted || !strings.Contains(got.Cause().Error(), "发号国家 / 地区：国家 / 地区 DE 本公司还没有启用") {
		t.Fatalf("outcome = %s（%v），要说 DE 没启用", got.Outcome(), got.Cause())
	}
	book.enable(t, domain.ReferenceKindCountry, "DE")
	if got := registerProfile(t, handler, command); got.Outcome() != application.LegalEntityProfileRegistered {
		t.Fatalf("启用之后 = %s（%v），要 REGISTERED", got.Outcome(), got.Cause())
	}
}

// Covers: 往来单位资料同此——没登注册地的单位，号点名了发号国家 / 地区就判得了；有一个没点名的仍答没有可判的国家。
func TestBusinessPartyProfileJudgesANumberByItsIssuingCountry(t *testing.T) {
	fixture := newProfileFixture(t)
	ctx := context.Background()
	registerParty(t, fixture.identity, "tenant-1", "party-plain", "无号单位")

	named := issuedIn(t, "CN", "SYN-XA-VAT", "SYN-XA-VAT-0001")
	result, err := fixture.handler.Register(ctx, partyProfileCommand(t, "party-plain", 1, domain.BusinessPartyProfileParts{
		TaxNumbers: []domain.TaxRegistrationNumber{named, vat(t, "SYN-XA-VAT-0002")},
	}))
	expectProfileOutcome(t, result, err, application.BusinessPartyProfileNotAccepted, "没有可判的国家")
	result, err = fixture.handler.Register(ctx, partyProfileCommand(t, "party-plain", 1, domain.BusinessPartyProfileParts{
		TaxNumbers: []domain.TaxRegistrationNumber{named},
	}))
	expectProfileOutcome(t, result, err, application.BusinessPartyProfileRegistered, "")
	result, err = fixture.handler.Register(ctx, partyProfileCommand(t, "party-plain", 2, domain.BusinessPartyProfileParts{
		TaxNumbers: []domain.TaxRegistrationNumber{issuedIn(t, "CN", "SYN-XA-VAT", "SYN-XA-VAT-12")},
	}))
	expectProfileOutcome(t, result, err, application.BusinessPartyProfileNotAccepted, "不合类型")
}
