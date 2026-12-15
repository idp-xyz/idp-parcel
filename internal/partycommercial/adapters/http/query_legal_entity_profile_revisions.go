package commercialhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// LegalEntityProfileRevisionHistoryReader 是法人资料修订历史端点消费的读口，只声明端点用到的那一个方法。
type LegalEntityProfileRevisionHistoryReader interface {
	ListLegalEntityProfileRevisions(
		ctx context.Context,
		tenant domain.TenantID,
		entity domain.LegalEntityReference,
	) ([]ports.LegalEntityProfileRevisionRow, error)
}

// 编译期锁缝：读口形状与端口保持一致。
var _ LegalEntityProfileRevisionHistoryReader = ports.LegalEntityProfileRevisionHistoryRead(nil)

const outcomeLegalEntityProfileRevisionsListed = "LEGAL_ENTITY_PROFILE_REVISIONS_LISTED"

// NewQueryLegalEntityProfileRevisionsEndpoint 交回法人资料修订历史查阅的 HTTP 入口
// （GET /commercial-group-legal-entities/{legalEntityId}/profile-revisions）。
//
// 形同法人修订历史口（NewQueryLegalEntityRevisionsEndpoint），判据逐条照搬：法人标识从路径取、在 Intake 之后读；
// 不在册与跨租户都答 200 + 空数组；读失败答没形成答案；Intake 与其余目录查阅口同一个。这一口只交修订事实，
// 不答「此刻有效的是哪一笔」——那是按时点解析的事，追溯修订会让它随时点变。
func NewQueryLegalEntityProfileRevisionsEndpoint(
	intake CommercialCatalogueIntake,
	reader LegalEntityProfileRevisionHistoryReader,
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}

		query, err := intake.IntakeCatalogueQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}

		entity, err := domain.NewLegalEntityReference(request.PathValue(legalEntityIDPathValue))
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}

		rows, err := reader.ListLegalEntityProfileRevisions(request.Context(), query.Scope.Tenant(), entity)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}

		bodies := make([]legalEntityProfileRevisionBody, 0, len(rows))
		for _, row := range rows {
			bodies = append(bodies, legalEntityProfileRevisionBodyOf(row))
		}
		writeJSON(response, http.StatusOK, legalEntityProfileRevisionListResponse{
			Outcome:       outcomeLegalEntityProfileRevisionsListed,
			LegalEntityID: entity.String(),
			Revisions:     bodies,
		})
	})
}

// legalEntityProfileRevisionListResponse 顶层回显法人标识，理由同 legalEntityRevisionListResponse。
type legalEntityProfileRevisionListResponse struct {
	Outcome       string                           `json:"outcome"`
	LegalEntityID string                           `json:"legalEntityId"`
	Revisions     []legalEntityProfileRevisionBody `json:"revisions"`
}

// legalEntityProfileRevisionBody 逐字段透出一笔资料修订。集合格总是数组（空即 []）；开票资料在不在用显式布尔
// invoicingRegistered 说，不拿空抬头去推——缺开票资料是开立时答`资料不全`的成因之一，页面要能如实标出来。
type legalEntityProfileRevisionBody struct {
	TenantID               string                         `json:"tenantId"`
	LegalEntityID          string                         `json:"legalEntityId"`
	Revision               int                            `json:"revision"`
	Basis                  string                         `json:"basis"`
	EffectiveFrom          string                         `json:"effectiveFrom"`
	RegisteredAddress      registeredAddressBody          `json:"registeredAddress"`
	TaxRegistrationNumbers []taxRegistrationNumberBody    `json:"taxRegistrationNumbers"`
	InvoicingRegistered    bool                           `json:"invoicingRegistered"`
	InvoiceTitle           string                         `json:"invoiceTitle,omitempty"`
	InvoiceTitleLanguage   string                         `json:"invoiceTitleLanguage,omitempty"`
	InvoiceTitles          []domain.LocalizedInvoiceTitle `json:"invoiceTitles,omitempty"`
	Contacts               []legalEntityContactBody       `json:"contacts"`
	RegisteredAt           string                         `json:"registeredAt"`
	// RegisteredBy 是登记这一笔的操作者引用；册上没记（本格落地之前的行、受控命令登记的行）就缺席，不编一个出来。
	RegisteredBy          string                          `json:"registeredBy,omitempty"`
	Representative        *legalEntityRepresentativeBody  `json:"representative,omitempty"`
	OfficeAddress         *registeredAddressBody          `json:"officeAddress,omitempty"`
	CorrespondenceAddress *registeredAddressBody          `json:"correspondenceAddress,omitempty"`
	BankAccounts          []domain.LegalEntityBankAccount `json:"bankAccounts,omitempty"`
	Channels              *domain.ProfileChannels         `json:"channels,omitempty"`
	CompanyFacts          *domain.LegalEntityCompanyFacts `json:"companyFacts,omitempty"`
	Logo                  *domain.ProfileLogo             `json:"logo,omitempty"`
}

// city、subdivision、postalCode 三格内嵌：没填的缺席，地址照旧只有国家与各行。
type registeredAddressBody struct {
	Country string   `json:"country"`
	Lines   []string `json:"lines"`
	domain.AddressParts
}

// CountryCode 是点名的发号国家 / 地区；缺席即法人或往来单位自己的注册国家 / 地区。
type taxRegistrationNumberBody struct {
	CountryCode string `json:"countryCode,omitempty"`
	TypeCode    string `json:"typeCode"`
	Number      string `json:"number"`
	// ValidUntil 是有效期的最后一天（YYYY-MM-DD）；缺席即长期有效。
	ValidUntil string `json:"validUntil,omitempty"`
}

func taxRegistrationNumberBodyOf(number domain.TaxRegistrationNumber) taxRegistrationNumberBody {
	body := taxRegistrationNumberBody{TypeCode: number.TypeCode().String(), Number: number.Number().String()}
	if country, named := number.IssuingCountry(); named {
		body.CountryCode = country.String()
	}
	body.ValidUntil, _ = number.ValidUntil()
	return body
}

type legalEntityContactBody struct {
	Name           string                        `json:"name"`
	Email          string                        `json:"email,omitempty"`
	Phone          string                        `json:"phone,omitempty"`
	Department     string                        `json:"department,omitempty"`
	Position       string                        `json:"position,omitempty"`
	Purposes       []domain.ContactPurpose       `json:"purposes,omitempty"`
	PrimaryFor     []domain.ContactPurpose       `json:"primaryFor,omitempty"`
	SocialAccounts []domain.ContactSocialAccount `json:"socialAccounts,omitempty"`
}

type legalEntityRepresentativeBody struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
}

func legalEntityProfileRevisionBodyOf(row ports.LegalEntityProfileRevisionRow) legalEntityProfileRevisionBody {
	lines := row.AddressLines
	if lines == nil {
		lines = []string{}
	}
	body := legalEntityProfileRevisionBody{
		TenantID:               row.TenantID,
		LegalEntityID:          row.LegalEntityID,
		Revision:               row.Revision,
		Basis:                  row.Basis,
		EffectiveFrom:          rfc3339(row.EffectiveFrom),
		RegisteredAddress:      registeredAddressBody{Country: row.AddressCountry, Lines: lines, AddressParts: row.AddressParts},
		TaxRegistrationNumbers: make([]taxRegistrationNumberBody, 0, len(row.TaxNumbers)),
		InvoicingRegistered:    row.HasInvoicing,
		Contacts:               make([]legalEntityContactBody, 0, len(row.Contacts)),
		RegisteredAt:           rfc3339(row.RegisteredAt),
		RegisteredBy:           row.RegisteredBy,
	}
	for _, number := range row.TaxNumbers {
		body.TaxRegistrationNumbers = append(body.TaxRegistrationNumbers, taxRegistrationNumberBody{CountryCode: number.CountryCode, TypeCode: number.TypeCode, Number: number.Number, ValidUntil: number.ValidUntil})
	}
	if row.HasInvoicing {
		body.InvoiceTitle = row.InvoiceTitle
		body.InvoiceTitleLanguage = row.InvoiceTitleLanguage
		body.InvoiceTitles = row.InvoiceTitles
	}
	for _, contact := range row.Contacts {
		body.Contacts = append(body.Contacts, legalEntityContactBody{Name: contact.Name, Email: contact.Email, Phone: contact.Phone, Department: contact.Department, Position: contact.Position, Purposes: toContactPurposes(contact.Purposes), PrimaryFor: toContactPurposes(contact.PrimaryFor), SocialAccounts: contact.SocialAccounts})
	}
	if value := row.Representative; value != nil {
		body.Representative = &legalEntityRepresentativeBody{Kind: value.Kind, Name: value.Name}
	}
	if value := row.OfficeAddress; value != nil {
		body.OfficeAddress = &registeredAddressBody{Country: value.Country, Lines: value.Lines, AddressParts: value.Parts}
	}
	if value := row.CorrespondenceAddress; value != nil {
		body.CorrespondenceAddress = &registeredAddressBody{Country: value.Country, Lines: value.Lines, AddressParts: value.Parts}
	}
	body.BankAccounts = row.BankAccounts
	body.Channels = row.Channels
	body.CompanyFacts = row.CompanyFacts
	body.Logo = row.Logo
	return body
}

func toContactPurposes(values []string) []domain.ContactPurpose {
	result := make([]domain.ContactPurpose, len(values))
	for i, value := range values {
		result[i] = domain.ContactPurpose(value)
	}
	return result
}
