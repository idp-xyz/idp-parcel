package main

// 本文件承载法人资料的受控登记入口（票 legal-entity-profile/03）：register-legal-entity-profiles 子命令，与在线口
// /commercial-legal-entity-profile-registrations 消费同一个登记用例。
//
// 批内各项独立成败、逐项各起事务（AT-PC-011 同款纪律）：某项被拒不撤已落的前项，重跑同一批已落项以重放回答。批文
// 一格不代填：invoiceTitle 缺席就是这笔修订不带开票资料，开立时答`资料不全`（ADR-0145 决定六），不拿法人名称去补
// 抬头；给了空串照样拒收，不当缺席。税务登记号与联系人可缺，给了就逐项过领域构造门。

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"time"

	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

type legalEntityProfileBatchDocument struct {
	TenantID string                           `json:"tenantId"`
	Profiles []legalEntityProfileItemDocument `json:"profiles"`
}

// taxRegistrationNumbers 收监管登记号（税务、海关等，ADR-0359 决定一），键名不改。invoiceTitleLanguage 与 invoiceTitles 挂在
// 主抬头上，没带 invoiceTitle 却带了它们即拒收；bankAccounts 缺席即这一版不带收款账户，币种要在产品内置目录里（ADR-0345 决定五）。
type legalEntityProfileItemDocument struct {
	LegalEntityID          string                                `json:"legalEntityId"`
	Revision               int                                   `json:"revision"`
	Basis                  string                                `json:"basis"`
	EffectiveFrom          time.Time                             `json:"effectiveFrom"`
	RegisteredAddress      *legalEntityProfileAddressDocument    `json:"registeredAddress"`
	TaxRegistrationNumbers []legalEntityProfileTaxNumberDocument `json:"taxRegistrationNumbers,omitempty"`
	InvoiceTitle           *string                               `json:"invoiceTitle,omitempty"`
	InvoiceTitleLanguage   *string                               `json:"invoiceTitleLanguage,omitempty"`
	InvoiceTitles          []pcdomain.LocalizedInvoiceTitle      `json:"invoiceTitles,omitempty"`
	Contacts               []legalEntityProfileContactDocument   `json:"contacts,omitempty"`
	Representative         *legalEntityRepresentativeDocument    `json:"representative,omitempty"`
	OfficeAddress          *legalEntityProfileAddressDocument    `json:"officeAddress,omitempty"`
	CorrespondenceAddress  *legalEntityProfileAddressDocument    `json:"correspondenceAddress,omitempty"`
	BankAccounts           []pcdomain.LegalEntityBankAccount     `json:"bankAccounts,omitempty"`
	Channels               *pcdomain.ProfileChannels             `json:"channels,omitempty"`
	CompanyFacts           *pcdomain.LegalEntityCompanyFacts     `json:"companyFacts,omitempty"`
	Logo                   *pcdomain.ProfileLogo                 `json:"logo,omitempty"`
}

// city、subdivision、postalCode 三格内嵌，都可缺。
type legalEntityProfileAddressDocument struct {
	Country string   `json:"country"`
	Lines   []string `json:"lines"`
	pcdomain.AddressParts
}

// CountryCode 点名发号的国家 / 地区；缺席即法人自己的注册国家 / 地区。
type legalEntityProfileTaxNumberDocument struct {
	CountryCode string `json:"countryCode,omitempty"`
	TypeCode    string `json:"typeCode"`
	Number      string `json:"number"`
	// ValidUntil 是有效期的最后一天（YYYY-MM-DD）；缺席即长期有效。
	ValidUntil string `json:"validUntil,omitempty"`
}

type legalEntityProfileContactDocument struct {
	Name           string                          `json:"name"`
	Email          string                          `json:"email,omitempty"`
	Phone          string                          `json:"phone,omitempty"`
	Department     string                          `json:"department,omitempty"`
	Position       string                          `json:"position,omitempty"`
	Purposes       []pcdomain.ContactPurpose       `json:"purposes,omitempty"`
	PrimaryFor     []pcdomain.ContactPurpose       `json:"primaryFor,omitempty"`
	SocialAccounts []pcdomain.ContactSocialAccount `json:"socialAccounts,omitempty"`
}

type legalEntityRepresentativeDocument struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
}

// legalEntityProfileBatchCommand 是翻译产物里的一项：标签供回显。
type legalEntityProfileBatchCommand struct {
	label   string
	command pcapplication.RegisterLegalEntityProfileCommand
}

func legalEntityProfileBatchFromJSON(raw []byte) ([]legalEntityProfileBatchCommand, error) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var document legalEntityProfileBatchDocument
	if err := decoder.Decode(&document); err != nil {
		return nil, fmt.Errorf("法人资料登记批不是本入口的形状：%w", err)
	}
	tenant, err := pcdomain.NewTenantID(document.TenantID)
	if err != nil {
		return nil, err
	}
	if len(document.Profiles) == 0 {
		return nil, fmt.Errorf("法人资料登记批没有任何项")
	}

	commands := make([]legalEntityProfileBatchCommand, 0, len(document.Profiles))
	for _, item := range document.Profiles {
		command, err := legalEntityProfileCommandFrom(tenant, item)
		if err != nil {
			return nil, fmt.Errorf("profiles/%s/r%d：%w", item.LegalEntityID, item.Revision, err)
		}
		commands = append(commands, legalEntityProfileBatchCommand{
			label:   fmt.Sprintf("法人资料 %s r%d", item.LegalEntityID, item.Revision),
			command: command,
		})
	}
	return commands, nil
}

func legalEntityProfileCommandFrom(
	tenant pcdomain.TenantID,
	item legalEntityProfileItemDocument,
) (pcapplication.RegisterLegalEntityProfileCommand, error) {
	none := pcapplication.RegisterLegalEntityProfileCommand{}
	entity, err := pcdomain.NewLegalEntityReference(item.LegalEntityID)
	if err != nil {
		return none, err
	}
	basis, err := pcdomain.NewLegalEntityProfileBasisReference(item.Basis)
	if err != nil {
		return none, err
	}
	if item.EffectiveFrom.IsZero() {
		return none, fmt.Errorf("effectiveFrom 缺席：生效时点不代填")
	}
	if item.RegisteredAddress == nil {
		return none, fmt.Errorf("registeredAddress 缺席：注册地址是每笔资料修订必带的一格")
	}
	country, err := pcdomain.NewRegistrationCountryCode(item.RegisteredAddress.Country)
	if err != nil {
		return none, err
	}
	address, err := pcdomain.NewRegisteredAddressWithParts(country, item.RegisteredAddress.Lines, item.RegisteredAddress.AddressParts)
	if err != nil {
		return none, err
	}

	taxNumbers := make([]pcdomain.TaxRegistrationNumber, 0, len(item.TaxRegistrationNumbers))
	for _, number := range item.TaxRegistrationNumbers {
		typeCode, err := pcdomain.NewRegistrationNumberTypeCode(number.TypeCode)
		if err != nil {
			return none, err
		}
		value, err := pcdomain.NewRegistrationNumber(number.Number)
		if err != nil {
			return none, err
		}
		tax, err := pcdomain.NewTaxRegistrationNumber(typeCode, value)
		if err == nil && number.CountryCode != "" {
			var issuing pcdomain.RegistrationCountryCode
			if issuing, err = pcdomain.NewRegistrationCountryCode(number.CountryCode); err == nil {
				tax, err = pcdomain.NewTaxRegistrationNumberIn(issuing, typeCode, value)
			}
		}
		if err == nil && number.ValidUntil != "" {
			tax, err = tax.WithValidUntil(number.ValidUntil)
		}
		if err != nil {
			return none, err
		}
		taxNumbers = append(taxNumbers, tax)
	}

	var invoicing *pcdomain.InvoicingDetails
	if item.InvoiceTitle != nil {
		title, err := pcdomain.NewInvoiceTitle(*item.InvoiceTitle)
		if err != nil {
			return none, err
		}
		language := ""
		if item.InvoiceTitleLanguage != nil {
			language = *item.InvoiceTitleLanguage
		}
		details, err := pcdomain.NewInvoicingDetailsWithLocalizedTitles(title, language, item.InvoiceTitles)
		if err != nil {
			return none, err
		}
		invoicing = &details
	} else if item.InvoiceTitleLanguage != nil || len(item.InvoiceTitles) > 0 {
		return none, fmt.Errorf("invoiceTitleLanguage 与 invoiceTitles 挂在主抬头 invoiceTitle 上：没带主抬头就没有开票资料，这两格无处可挂")
	}

	contacts := make([]pcdomain.LegalEntityContact, 0, len(item.Contacts))
	for _, contact := range item.Contacts {
		built, err := pcdomain.NewLegalEntityContactWithDetails(contact.Name, contact.Email, contact.Phone, pcdomain.LegalEntityContactDetails{Department: contact.Department, Position: contact.Position, Purposes: contact.Purposes, PrimaryFor: contact.PrimaryFor, SocialAccounts: contact.SocialAccounts})
		if err != nil {
			return none, err
		}
		contacts = append(contacts, built)
	}

	var supplement pcdomain.LegalEntityProfileSupplement
	if value := item.Representative; value != nil {
		representative, err := pcdomain.NewLegalEntityRepresentative(value.Kind, value.Name)
		if err != nil {
			return none, err
		}
		supplement.Representative = &representative
	}
	for _, entry := range []struct {
		raw    *legalEntityProfileAddressDocument
		target **pcdomain.RegisteredAddress
	}{
		{item.OfficeAddress, &supplement.OfficeAddress}, {item.CorrespondenceAddress, &supplement.CorrespondenceAddress},
	} {
		if entry.raw == nil {
			continue
		}
		country, err := pcdomain.NewRegistrationCountryCode(entry.raw.Country)
		if err != nil {
			return none, err
		}
		address, err := pcdomain.NewRegisteredAddressWithParts(country, entry.raw.Lines, entry.raw.AddressParts)
		if err != nil {
			return none, err
		}
		*entry.target = &address
	}
	accounts, err := pcdomain.NewLegalEntityBankAccounts(item.BankAccounts)
	if err != nil {
		return none, err
	}
	if err := pcdomain.BankAccountCurrenciesInCatalogue(accounts); err != nil {
		return none, fmt.Errorf("bankAccounts：%w", err)
	}
	supplement.BankAccounts = accounts
	supplement.Channels = item.Channels
	if supplement.CompanyFacts, err = pcdomain.NewLegalEntityCompanyFacts(item.CompanyFacts); err != nil {
		return none, err
	}
	if err := pcdomain.RegisteredCapitalCurrencyInCatalogue(supplement.CompanyFacts); err != nil {
		return none, fmt.Errorf("companyFacts.registeredCapital：%w", err)
	}
	supplement.Logo = item.Logo
	return pcapplication.RegisterLegalEntityProfileCommand{
		Tenant:        tenant,
		Entity:        entity,
		Revision:      item.Revision,
		Basis:         basis,
		EffectiveFrom: item.EffectiveFrom,
		Address:       address,
		TaxNumbers:    taxNumbers,
		Invoicing:     invoicing,
		Contacts:      contacts,
		Supplement:    supplement,
	}, nil
}

func runRegisterLegalEntityProfiles(ctx context.Context, args []string, getenv func(string) string, out, errOut io.Writer) int {
	flags := flag.NewFlagSet("register-legal-entity-profiles", flag.ContinueOnError)
	flags.SetOutput(errOut)
	input := flags.String("input", "", "法人资料登记批 JSON 文件路径")
	if err := flags.Parse(args); err != nil {
		return exitTechnical
	}
	if *input == "" {
		fmt.Fprintln(errOut, "register-legal-entity-profiles 需要 -input <file>")
		return exitTechnical
	}
	raw, err := os.ReadFile(*input)
	if err != nil {
		fmt.Fprintf(errOut, "读登记批：%v\n", err)
		return exitTechnical
	}
	commands, err := legalEntityProfileBatchFromJSON(raw)
	if err != nil {
		fmt.Fprintf(errOut, "%v\n", err)
		return exitTechnical
	}

	db, cleanup, err := openDatabase(ctx, getenv)
	if err != nil {
		fmt.Fprintf(errOut, "%v\n", err)
		return exitTechnical
	}
	defer cleanup()

	profiles, err := pcpostgres.NewLegalEntityProfiles(db)
	if err != nil {
		fmt.Fprintf(errOut, "构造法人资料登记册：%v\n", err)
		return exitTechnical
	}
	identities, err := pcpostgres.NewPartyIdentityRegistrations(db)
	if err != nil {
		fmt.Fprintf(errOut, "构造身份登记册：%v\n", err)
		return exitTechnical
	}
	numberTypes, err := pcpostgres.NewRegistrationNumberTypes(db)
	if err != nil {
		fmt.Fprintf(errOut, "构造注册号类型目录：%v\n", err)
		return exitTechnical
	}
	enabled, err := enabledReferencesOn(db)
	if err != nil {
		fmt.Fprintf(errOut, "%v\n", err)
		return exitTechnical
	}
	handler := pcapplication.NewRegisterLegalEntityProfileHandler(profiles, identities, numberTypes).WithEnabledReferences(enabled)

	attention := false
	for index, item := range commands {
		var result pcapplication.LegalEntityProfileResult
		err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
			var handleErr error
			result, handleErr = handler.Register(txCtx, item.command)
			return handleErr
		})
		label := fmt.Sprintf("第 %d/%d 项 %s", index+1, len(commands), item.label)
		if err != nil {
			fmt.Fprintf(errOut, "%s：技术失败，批在此停下：%v\n", label, err)
			return exitTechnical
		}
		fmt.Fprintf(out, "%s：%s%s\n", label, result.Outcome(), legalEntityProfileCauseDetail(result))
		switch result.Outcome() {
		case pcapplication.LegalEntityProfileContentConflict,
			pcapplication.LegalEntityProfileNotAccepted:
			attention = true
		}
	}
	if attention {
		return exitAttention
	}
	return exitLanded
}

func legalEntityProfileCauseDetail(result pcapplication.LegalEntityProfileResult) string {
	if cause := result.Cause(); cause != nil {
		return fmt.Sprintf("（原因：%v）", cause)
	}
	return ""
}
