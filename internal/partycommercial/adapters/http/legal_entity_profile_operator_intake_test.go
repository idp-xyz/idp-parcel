package commercialhttp_test

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
)

// 资料登记口在操作者渠道上的译法（票 operator-channel/04；载荷形状随票 legal-entity-profile/05）：载荷与受控 CLI
// `register-legal-entity-profiles` 的一项同形、租户取认证结果；形状不对即 MALFORMED_REQUEST，缺不缺交给用例判。

func legalEntityProfileRegistrationRequest(body string) *http.Request {
	return identityRequest("/commercial-legal-entity-profile-registrations", body)
}

const profileItem = `{
	"legalEntityId":"SYN-LE-01","revision":2,"basis":"SYN-PROFILE-BASIS-02","effectiveFrom":"2027-01-01T00:00:00Z",
	"registeredAddress":{"country":"CN","lines":["合成市演示路 1 号"]},
	"taxRegistrationNumbers":[{"typeCode":"SYN-CN-TAX","number":"SYN-CN-TAX-0001"}],
	"invoiceTitle":"合成抬头",
	"contacts":[{"name":"合成联系人","email":"syn@example.invalid"}]
}`

// Covers: 资料登记口译命令——租户取认证结果，各格逐字来自载荷；抬头缺席即不带开票资料，地址缺席照样译出、由用例答`未受理`。
func TestOperatorRegistryIntakeTranslatesALegalEntityProfileRegistration(t *testing.T) {
	intake := operatorIntake(t)
	command, err := intake.IntakeLegalEntityProfileRegistration(context.Background(),
		legalEntityProfileRegistrationRequest(`{"profiles":[`+profileItem+`]}`))
	if err != nil {
		t.Fatalf("intake：%v", err)
	}
	if command.Tenant.String() != operatorAuthenticatedTenant || command.Entity.String() != "SYN-LE-01" || command.Revision != 2 ||
		command.Basis.String() != "SYN-PROFILE-BASIS-02" || !command.EffectiveFrom.Equal(time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("命令头 = %+v", command)
	}
	if command.Address.Country().String() != "CN" || len(command.Address.Lines()) != 1 {
		t.Fatalf("注册地址 = %+v", command.Address)
	}
	if len(command.TaxNumbers) != 1 || command.TaxNumbers[0].TypeCode().String() != "SYN-CN-TAX" ||
		command.TaxNumbers[0].Number().String() != "SYN-CN-TAX-0001" {
		t.Fatalf("税务登记号 = %+v", command.TaxNumbers)
	}
	if command.Invoicing == nil || command.Invoicing.Title().String() != "合成抬头" {
		t.Fatalf("开票资料 = %+v", command.Invoicing)
	}
	if len(command.Contacts) != 1 || command.Contacts[0].Name() != "合成联系人" || command.Contacts[0].Email() != "syn@example.invalid" {
		t.Fatalf("联系人 = %+v", command.Contacts)
	}

	bare, err := intake.IntakeLegalEntityProfileRegistration(context.Background(), legalEntityProfileRegistrationRequest(
		`{"profiles":[{"legalEntityId":"SYN-LE-01","revision":1,"basis":"SYN-PROFILE-BASIS-01","effectiveFrom":"2026-01-02T00:00:00Z"}]}`))
	if err != nil {
		t.Fatalf("只带必需头格：%v", err)
	}
	if bare.Invoicing != nil || len(bare.TaxNumbers) != 0 || len(bare.Contacts) != 0 || len(bare.Address.Lines()) != 0 {
		t.Fatalf("缺席的格不该被补上：%+v", bare)
	}
}

// Covers: 形状错各拒一条、都答 MALFORMED_REQUEST——带 tenantId（值同认证结果也拒）、零项与多项、未知键，以及给了却立不住的格。
func TestOperatorRegistryIntakeRefusesMalformedLegalEntityProfiles(t *testing.T) {
	intake := operatorIntake(t)
	item := func(from, to string) string {
		changed := strings.Replace(profileItem, from, to, 1)
		if changed == profileItem {
			t.Fatalf("用例自身写错：%q 不在基准项里", from)
		}
		return `{"profiles":[` + changed + `]}`
	}
	cases := map[string]string{
		"带 tenantId": `{"tenantId":"` + operatorAuthenticatedTenant + `","profiles":[` + profileItem + `]}`,
		"零项":         `{"profiles":[]}`,
		"两项":         `{"profiles":[` + profileItem + `,` + profileItem + `]}`,
		"未知键":        `{"profiles":[` + profileItem + `],"extra":1}`,
		"法人标识空":      item(`"legalEntityId":"SYN-LE-01"`, `"legalEntityId":""`),
		"依据空":        item(`"basis":"SYN-PROFILE-BASIS-02"`, `"basis":""`),
		"小写国家":       item(`"country":"CN"`, `"country":"cn"`),
		"空地址行":       item(`"lines":["合成市演示路 1 号"]`, `"lines":[]`),
		"税号缺类型":      item(`"typeCode":"SYN-CN-TAX",`, ``),
		"空抬头":        item(`"invoiceTitle":"合成抬头"`, `"invoiceTitle":""`),
		"联系人没名字":     item(`"name":"合成联系人",`, ``),
	}
	for name, body := range cases {
		if _, err := intake.IntakeLegalEntityProfileRegistration(context.Background(),
			legalEntityProfileRegistrationRequest(body)); !errors.Is(err, commercialhttp.ErrMalformedRequest) {
			t.Fatalf("%s：err = %v, want ErrMalformedRequest", name, err)
		}
	}
}

// Covers: 监管登记号上的 countryCode 译成点名的发号国家 / 地区，缺席即不点名；channels 译成公司自己的联系方式，三格都空即不带；
// 国家码不是两位大写、邮箱没有「@」都答 MALFORMED_REQUEST。
func TestOperatorRegistryIntakeTranslatesIssuingCountriesAndChannels(t *testing.T) {
	intake := operatorIntake(t)
	item := func(from, to string) string {
		changed := strings.Replace(profileItem, from, to, 1)
		if changed == profileItem {
			t.Fatalf("用例自身写错：%q 不在基准项里", from)
		}
		return `{"profiles":[` + changed + `]}`
	}
	foreign := `"taxRegistrationNumbers":[{"typeCode":"SYN-CN-TAX","number":"SYN-CN-TAX-0001"},{"countryCode":"DE","typeCode":"SYN-DE-EORI","number":"SYN-DE-EORI-0001"}],"channels":{"phone":" +86 000 0000 0000 ","email":"syn@example.invalid"}`
	command, err := intake.IntakeLegalEntityProfileRegistration(context.Background(), legalEntityProfileRegistrationRequest(
		item(`"taxRegistrationNumbers":[{"typeCode":"SYN-CN-TAX","number":"SYN-CN-TAX-0001"}]`, foreign)))
	if err != nil {
		t.Fatalf("intake：%v", err)
	}
	if len(command.TaxNumbers) != 2 {
		t.Fatalf("监管登记号 = %+v", command.TaxNumbers)
	}
	if _, named := command.TaxNumbers[0].IssuingCountry(); named {
		t.Fatal("没给 countryCode 的号被点了名")
	}
	if country, named := command.TaxNumbers[1].IssuingCountry(); !named || country.String() != "DE" {
		t.Fatalf("发号国家 = %v %v", country, named)
	}
	if channels := command.Supplement.Channels; channels == nil || channels.Phone != "+86 000 0000 0000" || channels.Email != "syn@example.invalid" || channels.Website != "" {
		t.Fatalf("公司联系方式 = %+v", channels)
	}

	empty, err := intake.IntakeLegalEntityProfileRegistration(context.Background(), legalEntityProfileRegistrationRequest(
		item(`"invoiceTitle":"合成抬头"`, `"invoiceTitle":"合成抬头","channels":{"phone":"  "}`)))
	if err != nil || empty.Supplement.Channels != nil {
		t.Fatalf("三格都空该是不带：%+v %v", empty.Supplement.Channels, err)
	}

	for name, body := range map[string]string{
		"发号国家小写":  item(`{"typeCode":"SYN-CN-TAX"`, `{"countryCode":"de","typeCode":"SYN-CN-TAX"`),
		"邮箱没有 @":  item(`"invoiceTitle":"合成抬头"`, `"invoiceTitle":"合成抬头","channels":{"email":"syn.example.invalid"}`),
		"联系方式未知键": item(`"invoiceTitle":"合成抬头"`, `"invoiceTitle":"合成抬头","channels":{"fax":"0"}`),
	} {
		if _, err := intake.IntakeLegalEntityProfileRegistration(context.Background(),
			legalEntityProfileRegistrationRequest(body)); !errors.Is(err, commercialhttp.ErrMalformedRequest) {
			t.Fatalf("%s：err = %v, want ErrMalformedRequest", name, err)
		}
	}
}
