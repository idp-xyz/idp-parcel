package domain

import (
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
)

var ErrInvalidLegalEntityProfile = errors.New("party commercial: invalid legal entity profile revision")

// LegalEntityProfileBasisReference 指向一笔法人资料修订所依据的东西（CONTEXT Lifecycles「法人资料」：修订必须
// 携带登记依据）。判据同 IdentityBasisReference，但资料不是身份，两个引用不共用一个类型。
type LegalEntityProfileBasisReference struct{ requiredValue }

func NewLegalEntityProfileBasisReference(value string) (LegalEntityProfileBasisReference, error) {
	required, err := newRequiredValue("legal entity profile basis reference", value)
	return LegalEntityProfileBasisReference{required}, err
}

// RegisteredAddress 是法人资料上的注册地址：国家 / 地区与地址行。国家 / 地区单列一格而不埋进地址行，是因为
// 写入用例要拿它对身份上的注册国家 / 地区（ADR-0145 决定三），埋进行文就只能靠猜。地址行按录入次序保存，
// 次序即内容。
type RegisteredAddress struct {
	country RegistrationCountryCode
	lines   []string
	// parts 是单列的城市、省州与邮编（NewRegisteredAddressWithParts）；零值即没填。
	parts AddressParts
}

func NewRegisteredAddress(country RegistrationCountryCode, lines []string) (RegisteredAddress, error) {
	if !country.valid() {
		return RegisteredAddress{}, fmt.Errorf("%w: registered address needs a country or region", ErrInvalidLegalEntityProfile)
	}
	if len(lines) == 0 {
		return RegisteredAddress{}, fmt.Errorf("%w: registered address needs at least one line", ErrInvalidLegalEntityProfile)
	}
	kept := make([]string, len(lines))
	for index, line := range lines {
		if strings.TrimSpace(line) == "" {
			return RegisteredAddress{}, fmt.Errorf("%w: registered address line %d is blank", ErrInvalidLegalEntityProfile, index+1)
		}
		kept[index] = line
	}
	return RegisteredAddress{country: country, lines: kept}, nil
}

func (address RegisteredAddress) Country() RegistrationCountryCode {
	return address.country
}

// Lines 交回一份拷贝，调用方改它不会改到地址。
func (address RegisteredAddress) Lines() []string {
	lines := make([]string, len(address.lines))
	copy(lines, address.lines)
	return lines
}

func (address RegisteredAddress) valid() bool {
	return address.country.valid() && len(address.lines) > 0
}

// TaxRegistrationNumber 是法人资料上的一个监管登记号：按目录里哪一类登记，以及号本身。它属资料层——税务、海关等
// 监管机关发给法人、可后办、可变的那类（ADR-0145 决定一、三；ADR-0359 决定一把这一组从税务登记号放宽到监管登记号，
// 类型名与线上字段名不改：名窄于义，改名换不来任何判断上的差别，却要让已在册的快照与载荷都换一次字）；号是否属
// 该类型、格式是否合格，由写入用例按注册号类型目录判。
//
// 号可以是别的国家 / 地区的机关发的（中国公司的欧盟 EORI、英国 VAT）：country 点名发号的国家 / 地区，类型就按那一国的
// 目录判。不点名即法人自己的注册国家 / 地区——已在册的修订都没点名，照旧这样读。
type TaxRegistrationNumber struct {
	country  RegistrationCountryCode
	typeCode RegistrationNumberTypeCode
	number   RegistrationNumber
	// validUntil 是有效期的最后一天（WithValidUntil）；空串即长期有效。
	validUntil string
}

func NewTaxRegistrationNumber(
	typeCode RegistrationNumberTypeCode,
	number RegistrationNumber,
) (TaxRegistrationNumber, error) {
	if !typeCode.valid() || !number.valid() {
		return TaxRegistrationNumber{}, fmt.Errorf("%w: tax registration number needs a type and a number", ErrInvalidLegalEntityProfile)
	}
	return TaxRegistrationNumber{typeCode: typeCode, number: number}, nil
}

// NewTaxRegistrationNumberIn 登一个点名了发号国家 / 地区的监管登记号。
func NewTaxRegistrationNumberIn(
	country RegistrationCountryCode,
	typeCode RegistrationNumberTypeCode,
	number RegistrationNumber,
) (TaxRegistrationNumber, error) {
	if !country.valid() {
		return TaxRegistrationNumber{}, fmt.Errorf("%w: tax registration number names no issuing country or region", ErrInvalidLegalEntityProfile)
	}
	tax, err := NewTaxRegistrationNumber(typeCode, number)
	if err != nil {
		return TaxRegistrationNumber{}, err
	}
	tax.country = country
	return tax, nil
}

// IssuingCountry 交回点名的发号国家 / 地区；没点名时第二个值为 false，按法人自己的注册国家 / 地区判。
func (number TaxRegistrationNumber) IssuingCountry() (RegistrationCountryCode, bool) {
	return number.country, number.country.valid()
}

func (number TaxRegistrationNumber) TypeCode() RegistrationNumberTypeCode {
	return number.typeCode
}

func (number TaxRegistrationNumber) Number() RegistrationNumber {
	return number.number
}

// InvoiceTitle 是开票抬头：开票用的法人名称，可以是与参与方名称不同的语言版本（ADR-0145 决定三）。
type InvoiceTitle struct{ requiredValue }

func NewInvoiceTitle(value string) (InvoiceTitle, error) {
	required, err := newRequiredValue("invoice title", value)
	return InvoiceTitle{required}, err
}

// InvoicingDetails 是开票资料。首版只含开票抬头；其余开票项随开立方的实施票按需增列，不预设（ADR-0145
// 决定三）——所以单立一个类型，增列时不必改动法人资料的形状。ADR-0359 决定四增列了主抬头的语言与其余
// 语言版本（NewInvoicingDetailsWithLocalizedTitles）；`资料不全`仍只看主抬头有没有。
type InvoicingDetails struct {
	title           InvoiceTitle
	titleLanguage   string
	localizedTitles []LocalizedInvoiceTitle
}

func NewInvoicingDetails(title InvoiceTitle) (InvoicingDetails, error) {
	if !title.valid() {
		return InvoicingDetails{}, fmt.Errorf("%w: invoicing details need an invoice title", ErrInvalidLegalEntityProfile)
	}
	return InvoicingDetails{title: title}, nil
}

func (details InvoicingDetails) Title() InvoiceTitle {
	return details.title
}

// LegalEntityContact 的姓名必填，其余取值可空；联系用途不构成权限或签署授权。
type LegalEntityContact struct {
	name    string
	email   string
	phone   string
	details LegalEntityContactDetails
}

func NewLegalEntityContact(name, email, phone string) (LegalEntityContact, error) {
	if strings.TrimSpace(name) == "" {
		return LegalEntityContact{}, fmt.Errorf("%w: contact needs a name", ErrInvalidLegalEntityProfile)
	}
	contact := LegalEntityContact{name: name}
	if strings.TrimSpace(email) != "" {
		contact.email = email
	}
	if strings.TrimSpace(phone) != "" {
		contact.phone = phone
	}
	return contact, nil
}

func (contact LegalEntityContact) Name() string {
	return contact.name
}

func (contact LegalEntityContact) Email() string {
	return contact.email
}

func (contact LegalEntityContact) Phone() string {
	return contact.phone
}

// LegalEntityProfileContent 是一笔法人资料修订的正文（ADR-0145 决定三）。注册地址必填；税务登记号可后办、
// 可以为空；开票资料可以缺——缺的后果在解析时才出现（决定六：登记时不拦，开立时答`资料不全`）；联系人可空。
//
// 税务登记号按类型代码、再按号升序存放：同一组号只有一种次序，登记册按内容比对重放时不随录入次序变答案。
// 同一类型可以有多个号，同一类型下同一个号只收一次。联系人照录入次序保存，次序即内容。币种不在这里
// （决定四）。
type LegalEntityProfileContent struct {
	address      RegisteredAddress
	taxNumbers   []TaxRegistrationNumber
	invoicing    InvoicingDetails
	hasInvoicing bool
	contacts     []LegalEntityContact
	supplement   LegalEntityProfileSupplement
}

func NewLegalEntityProfileContent(
	address RegisteredAddress,
	taxNumbers []TaxRegistrationNumber,
	invoicing *InvoicingDetails,
	contacts []LegalEntityContact,
) (LegalEntityProfileContent, error) {
	if !address.valid() {
		return LegalEntityProfileContent{}, fmt.Errorf("%w: registered address is required", ErrInvalidLegalEntityProfile)
	}
	ordered, err := canonicalTaxRegistrationNumbers(taxNumbers)
	if err != nil {
		return LegalEntityProfileContent{}, err
	}
	content := LegalEntityProfileContent{address: address, taxNumbers: ordered}
	if invoicing != nil {
		checked, err := checkedInvoicingDetails(*invoicing)
		if err != nil {
			return LegalEntityProfileContent{}, err
		}
		content.invoicing = checked
		content.hasInvoicing = true
	}
	if content.contacts, err = checkedProfileContacts(contacts); err != nil {
		return LegalEntityProfileContent{}, err
	}
	return content, nil
}

// canonicalTaxRegistrationNumbers 把一组监管登记号按发号国家 / 地区（没点名的在前）、类型代码、再按号升序排好并拒同一类型同一个号出现两次：同一组号
// 只有一种次序，登记册按内容比对重放时不随录入次序变答案。法人资料与参与方资料（ADR-0369）都用它。
func canonicalTaxRegistrationNumbers(taxNumbers []TaxRegistrationNumber) ([]TaxRegistrationNumber, error) {
	ordered := make([]TaxRegistrationNumber, len(taxNumbers))
	copy(ordered, taxNumbers)
	sort.Slice(ordered, func(i, j int) bool {
		if ordered[i].country != ordered[j].country {
			return ordered[i].country.String() < ordered[j].country.String()
		}
		if ordered[i].typeCode != ordered[j].typeCode {
			return ordered[i].typeCode.String() < ordered[j].typeCode.String()
		}
		return ordered[i].number.String() < ordered[j].number.String()
	})
	for index, number := range ordered {
		if !number.typeCode.valid() || !number.number.valid() {
			return nil, fmt.Errorf("%w: tax registration number needs a type and a number", ErrInvalidLegalEntityProfile)
		}
		if index > 0 && ordered[index-1] == number {
			return nil, fmt.Errorf(
				"%w: tax registration number %s %s appears twice", ErrInvalidLegalEntityProfile, number.typeCode, number.number)
		}
	}
	return ordered, nil
}

// checkedInvoicingDetails 把一份外来的开票资料重新过一遍构造门（主抬头必填、语言版本挂在主抬头上），法人资料与参与方资料都用它。
func checkedInvoicingDetails(invoicing InvoicingDetails) (InvoicingDetails, error) {
	if !invoicing.title.valid() {
		return InvoicingDetails{}, fmt.Errorf("%w: invoicing details need an invoice title", ErrInvalidLegalEntityProfile)
	}
	return invoicing.checked()
}

// checkedProfileContacts 逐个复核联系人（姓名必填、用途与社交账号的规则在 NewLegalEntityContactWithDetails），并拒同一用途
// 出现两位主要联系人；联系人照录入次序保存，次序即内容。法人资料与参与方资料都用它。
func checkedProfileContacts(contacts []LegalEntityContact) ([]LegalEntityContact, error) {
	checkedContacts := make([]LegalEntityContact, len(contacts))
	primary := make(map[ContactPurpose]bool)
	for index, contact := range contacts {
		if strings.TrimSpace(contact.name) == "" {
			return nil, fmt.Errorf("%w: contact needs a name", ErrInvalidLegalEntityProfile)
		}
		checked, err := NewLegalEntityContactWithDetails(contact.name, contact.email, contact.phone, contact.Details())
		if err != nil {
			return nil, err
		}
		for _, purpose := range checked.details.PrimaryFor {
			if primary[purpose] {
				return nil, fmt.Errorf("%w: more than one primary contact for %s", ErrInvalidLegalEntityProfile, purpose)
			}
			primary[purpose] = true
		}
		checkedContacts[index] = checked
	}
	return checkedContacts, nil
}

func (content LegalEntityProfileContent) Address() RegisteredAddress {
	return content.address
}

// TaxNumbers 交回一份拷贝。
func (content LegalEntityProfileContent) TaxNumbers() []TaxRegistrationNumber {
	numbers := make([]TaxRegistrationNumber, len(content.taxNumbers))
	copy(numbers, content.taxNumbers)
	return numbers
}

// Invoicing 交回开票资料；第二个返回值为假即这笔修订没带开票资料。
func (content LegalEntityProfileContent) Invoicing() (InvoicingDetails, bool) {
	return content.invoicing, content.hasInvoicing
}

// Contacts 交回一份拷贝。
func (content LegalEntityProfileContent) Contacts() []LegalEntityContact {
	contacts := make([]LegalEntityContact, len(content.contacts))
	copy(contacts, content.contacts)
	return contacts
}

func (content LegalEntityProfileContent) valid() bool {
	return content.address.valid()
}

// LegalEntityProfileReference 是一笔法人资料修订的引用：租户 + 责任法人 + 修订号。开立方把它固定在单据上
// （ADR-0145 决定五）——此后资料再改，包括追溯生效的修订，单据仍指向这一笔。
type LegalEntityProfileReference struct {
	tenant   TenantID
	entity   LegalEntityReference
	revision int
}

func (reference LegalEntityProfileReference) Tenant() TenantID {
	return reference.tenant
}

func (reference LegalEntityProfileReference) LegalEntity() LegalEntityReference {
	return reference.entity
}

func (reference LegalEntityProfileReference) Revision() int {
	return reference.revision
}

// LegalEntityProfileRevision 是法人资料修订链上的一笔（ADR-0145 决定三；CONTEXT Lifecycles「法人资料」）：
// 租户 + 责任法人 + 修订号。修订从 1 起连续递增、不可覆盖；每笔带登记依据与生效时点，可以登记未来生效的
// 修订，也可以登记追溯生效的修订。哪一笔在某个时点有效由 ResolveLegalEntityProfile 回答，不存状态格。
type LegalEntityProfileRevision struct {
	tenant        TenantID
	entity        LegalEntityReference
	revision      int
	basis         LegalEntityProfileBasisReference
	effectiveFrom time.Time
	content       LegalEntityProfileContent
	registrantMark
}

func NewLegalEntityProfileRevision(
	tenant TenantID,
	entity LegalEntityReference,
	revision int,
	basis LegalEntityProfileBasisReference,
	effectiveFrom time.Time,
	content LegalEntityProfileContent,
) (LegalEntityProfileRevision, error) {
	switch {
	case !tenant.valid() || !entity.valid():
		return LegalEntityProfileRevision{}, fmt.Errorf("%w: tenant and legal entity are required", ErrInvalidLegalEntityProfile)
	case revision < 1:
		return LegalEntityProfileRevision{}, fmt.Errorf("%w: revision starts at 1, got %d", ErrInvalidLegalEntityProfile, revision)
	case !basis.valid():
		return LegalEntityProfileRevision{}, fmt.Errorf("%w: basis reference is required", ErrInvalidLegalEntityProfile)
	case effectiveFrom.IsZero():
		return LegalEntityProfileRevision{}, fmt.Errorf("%w: effective-from is required", ErrInvalidLegalEntityProfile)
	case !content.valid():
		return LegalEntityProfileRevision{}, fmt.Errorf("%w: content is incomplete", ErrInvalidLegalEntityProfile)
	case content.supplement.CompanyFacts != nil && content.supplement.CompanyFacts.ParentLegalEntityID == entity.String():
		return LegalEntityProfileRevision{}, fmt.Errorf("%w: a legal entity cannot be its own parent", ErrInvalidLegalEntityProfile)
	}
	return LegalEntityProfileRevision{
		tenant:        tenant,
		entity:        entity,
		revision:      revision,
		basis:         basis,
		effectiveFrom: effectiveFrom.UTC(),
		content:       content,
	}, nil
}

func (revision LegalEntityProfileRevision) Tenant() TenantID {
	return revision.tenant
}

func (revision LegalEntityProfileRevision) LegalEntity() LegalEntityReference {
	return revision.entity
}

func (revision LegalEntityProfileRevision) Revision() int {
	return revision.revision
}

func (revision LegalEntityProfileRevision) Basis() LegalEntityProfileBasisReference {
	return revision.basis
}

func (revision LegalEntityProfileRevision) EffectiveFrom() time.Time {
	return revision.effectiveFrom
}

func (revision LegalEntityProfileRevision) Content() LegalEntityProfileContent {
	return revision.content
}

func (revision LegalEntityProfileRevision) Reference() LegalEntityProfileReference {
	return LegalEntityProfileReference{tenant: revision.tenant, entity: revision.entity, revision: revision.revision}
}
