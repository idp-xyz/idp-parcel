package domain

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"regexp"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/refdata"
)

// AddressParts 是地址上单列出来的三格：城市、省州、邮编。街道门牌仍在地址的各行里；这三格单列，是因为面单、报关单与
// 对账单的版式各有各的位置放它们，揉在行里的开单方拆不出来。三格都可缺，已在册的地址都没有，照旧只印各行。
//
// 省州收的是地址上的写法（基础数据省州目录里的 key，目录没收的国家 / 地区手填），邮编不按国家的写法判：目录随发版变，
// 判了会让已在册的地址读不回；写法对不对由录入界面按目录提醒。
type AddressParts struct {
	City        string `json:"city,omitempty"`
	Subdivision string `json:"subdivision,omitempty"`
	PostalCode  string `json:"postalCode,omitempty"`
}

const (
	addressPartLengthLimit = 100
	postalCodeLengthLimit  = 20
)

// NewAddressParts 去首尾空白后交回规范写法；格里不许换行，换行是地址各行的事。
func NewAddressParts(value AddressParts) (AddressParts, error) {
	parts := AddressParts{
		City:        strings.TrimSpace(value.City),
		Subdivision: strings.TrimSpace(value.Subdivision),
		PostalCode:  strings.TrimSpace(value.PostalCode),
	}
	for _, entry := range []struct {
		name  string
		text  string
		limit int
	}{{"city", parts.City, addressPartLengthLimit}, {"subdivision", parts.Subdivision, addressPartLengthLimit}, {"postal code", parts.PostalCode, postalCodeLengthLimit}} {
		if len([]rune(entry.text)) > entry.limit || strings.ContainsAny(entry.text, "\r\n") {
			return AddressParts{}, fmt.Errorf("%w: address %s is too long or spans lines", ErrInvalidLegalEntityProfile, entry.name)
		}
	}
	return parts, nil
}

// Empty 回答三格是不是都没填。
func (parts AddressParts) Empty() bool {
	return parts == AddressParts{}
}

// NewRegisteredAddressWithParts 造带城市、省州、邮编的地址。
func NewRegisteredAddressWithParts(country RegistrationCountryCode, lines []string, parts AddressParts) (RegisteredAddress, error) {
	address, err := NewRegisteredAddress(country, lines)
	if err != nil {
		return RegisteredAddress{}, err
	}
	canonical, err := NewAddressParts(parts)
	if err != nil {
		return RegisteredAddress{}, err
	}
	address.parts = canonical
	return address, nil
}

// Parts 交回地址上单列的城市、省州与邮编；都没填是零值。
func (address RegisteredAddress) Parts() AddressParts {
	return address.parts
}

// 日历日一律写成 YYYY-MM-DD：成立日期与证照有效期说的是登记机关所在地的那一天，不是一个时刻，带上时区反而会在
// 换算时差出一天。
const calendarDateLayout = "2006-01-02"

func newCalendarDate(name, value string) (string, error) {
	date := strings.TrimSpace(value)
	parsed, err := time.Parse(calendarDateLayout, date)
	if err != nil || parsed.Format(calendarDateLayout) != date {
		return "", fmt.Errorf("%w: %s %q is not a calendar date (YYYY-MM-DD)", ErrInvalidLegalEntityProfile, name, value)
	}
	return date, nil
}

// WithValidUntil 给监管登记号标上有效期的最后一天（AEO 认证、海关注册、进出口许可这类要续的证）。长期有效的号不标。
// 过期不拦登记也不拦用：号过没过期是提醒操作者去续，拿它拒单据会把一次忘了改资料变成停工。
func (number TaxRegistrationNumber) WithValidUntil(date string) (TaxRegistrationNumber, error) {
	canonical, err := newCalendarDate("valid-until date", date)
	if err != nil {
		return TaxRegistrationNumber{}, err
	}
	number.validUntil = canonical
	return number, nil
}

// ValidUntil 交回有效期的最后一天；没标时第二个值为 false，即长期有效。
func (number TaxRegistrationNumber) ValidUntil() (string, bool) {
	return number.validUntil, number.validUntil != ""
}

// RegisteredCapital 是注册资本：金额是十进制字面量（不带千分位，至多四位小数），币种只锁 ISO 4217 的形状，
// 理由同收款账户的币种（bankAccountCurrencyShape）。
type RegisteredCapital struct {
	Amount   string `json:"amount"`
	Currency string `json:"currency"`
}

var registeredCapitalAmountShape = regexp.MustCompile(`^(0|[1-9][0-9]{0,17})(\.[0-9]{1,4})?$`)

// LegalEntityCompanyFacts 是公司概况：法律形式、成立日期、注册资本与上级公司。合同与报关资料上要印这几格，
// 集团里几家公司之间的归属也靠上级公司这一格说。它们随资料修订：注册资本会增减，法律形式会改制，股权会转让。
//
// ParentLegalEntityID 指向同一租户里的另一个责任法人。它只说归属，不带持股比例，也不改任何单据上谁是开立方。
type LegalEntityCompanyFacts struct {
	// 仅用于识别与检索，不替代法定名称或任何语言的开票抬头。
	CommonName          string             `json:"commonName,omitempty"`
	EnglishName         string             `json:"englishName,omitempty"`
	LegalForm           string             `json:"legalForm,omitempty"`
	IncorporationDate   string             `json:"incorporationDate,omitempty"`
	RegisteredCapital   *RegisteredCapital `json:"registeredCapital,omitempty"`
	ParentLegalEntityID string             `json:"parentLegalEntityId,omitempty"`
}

const legalFormLengthLimit = 100

// NewLegalEntityCompanyFacts 交回规范写法；nil 或全部为空交回 nil，即这一版不带公司概况。
func NewLegalEntityCompanyFacts(value *LegalEntityCompanyFacts) (*LegalEntityCompanyFacts, error) {
	if value == nil {
		return nil, nil
	}
	facts := LegalEntityCompanyFacts{
		CommonName:          strings.TrimSpace(value.CommonName),
		EnglishName:         strings.TrimSpace(value.EnglishName),
		LegalForm:           strings.TrimSpace(value.LegalForm),
		ParentLegalEntityID: strings.TrimSpace(value.ParentLegalEntityID),
	}
	for _, name := range []string{facts.CommonName, facts.EnglishName} {
		if strings.ContainsAny(name, "\r\n\x00") {
			return nil, fmt.Errorf("%w: company name must be single-line text", ErrInvalidLegalEntityProfile)
		}
	}
	if len([]rune(facts.LegalForm)) > legalFormLengthLimit || strings.ContainsAny(facts.LegalForm, "\r\n") {
		return nil, fmt.Errorf("%w: legal form is too long or spans lines", ErrInvalidLegalEntityProfile)
	}
	if strings.TrimSpace(value.IncorporationDate) != "" {
		date, err := newCalendarDate("incorporation date", value.IncorporationDate)
		if err != nil {
			return nil, err
		}
		facts.IncorporationDate = date
	}
	if capital := value.RegisteredCapital; capital != nil {
		amount, currency := strings.TrimSpace(capital.Amount), strings.TrimSpace(capital.Currency)
		if !registeredCapitalAmountShape.MatchString(amount) {
			return nil, fmt.Errorf("%w: registered capital amount %q is not a plain decimal", ErrInvalidLegalEntityProfile, capital.Amount)
		}
		if !bankAccountCurrencyShape.MatchString(currency) {
			return nil, fmt.Errorf("%w: registered capital currency %q is not an ISO 4217 code", ErrInvalidLegalEntityProfile, capital.Currency)
		}
		facts.RegisteredCapital = &RegisteredCapital{Amount: amount, Currency: currency}
	}
	if facts.ParentLegalEntityID != "" {
		if _, err := NewLegalEntityReference(facts.ParentLegalEntityID); err != nil {
			return nil, err
		}
	}
	if facts == (LegalEntityCompanyFacts{}) {
		return nil, nil
	}
	return &facts, nil
}

// RegisteredCapitalCurrencyInCatalogue 是新登记入口的币种目录门，取舍同 BankAccountCurrenciesInCatalogue。
func RegisteredCapitalCurrencyInCatalogue(facts *LegalEntityCompanyFacts) error {
	if facts == nil || facts.RegisteredCapital == nil {
		return nil
	}
	return refdata.CheckCurrency(facts.RegisteredCapital.Currency)
}

func (facts *LegalEntityCompanyFacts) clone() *LegalEntityCompanyFacts {
	if facts == nil {
		return nil
	}
	copied := *facts
	if facts.RegisteredCapital != nil {
		capital := *facts.RegisteredCapital
		copied.RegisteredCapital = &capital
	}
	return &copied
}

// ProfileLogo 是印在单据抬头与显示在界面上的公司标志。图就存在资料修订里：换标志是一次资料更新，已开单据引用的
// 那一版资料带的仍是当时的标志。所以它必须小——上限按抬头区用的一两百像素的图定，录入界面先缩再送。
// 只收 PNG 与 JPEG：SVG 能带脚本，收进来再原样显示就是把租户里一个人写的东西执行给另一个人看。
type ProfileLogo struct {
	MediaType string `json:"mediaType"`
	// Data 是图的字节的标准 base64。
	Data string `json:"data"`
}

// ProfileLogoByteLimit 是标志图字节数的上限。
const ProfileLogoByteLimit = 48 * 1024

var profileLogoSignatures = map[string][]byte{
	"image/png":  {0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A},
	"image/jpeg": {0xFF, 0xD8, 0xFF},
}

// NewProfileLogo 核媒体类型、大小与文件头；文件头对不上媒体类型的拒——自称 PNG 的未必是图。nil 交回 nil。
func NewProfileLogo(value *ProfileLogo) (*ProfileLogo, error) {
	if value == nil {
		return nil, nil
	}
	signature, known := profileLogoSignatures[value.MediaType]
	if !known {
		return nil, fmt.Errorf("%w: logo must be a PNG or JPEG image, got %q", ErrInvalidLegalEntityProfile, value.MediaType)
	}
	raw, err := base64.StdEncoding.Strict().DecodeString(value.Data)
	if err != nil || base64.StdEncoding.EncodeToString(raw) != value.Data {
		return nil, fmt.Errorf("%w: logo data is not canonical base64", ErrInvalidLegalEntityProfile)
	}
	if len(raw) == 0 || len(raw) > ProfileLogoByteLimit {
		return nil, fmt.Errorf("%w: logo is %d bytes, the limit is %d", ErrInvalidLegalEntityProfile, len(raw), ProfileLogoByteLimit)
	}
	if !bytes.HasPrefix(raw, signature) {
		return nil, fmt.Errorf("%w: logo bytes are not a %s image", ErrInvalidLegalEntityProfile, value.MediaType)
	}
	logo := *value
	return &logo, nil
}
