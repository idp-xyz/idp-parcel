package commercialhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// BusinessPartyContactBookReader 是往来单位通讯录端点消费的读口。
type BusinessPartyContactBookReader interface {
	ListBusinessPartyContacts(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.BusinessPartyContactRow], error)
}

var _ BusinessPartyContactBookReader = ports.BusinessPartyContactBookRead(nil)

const outcomeBusinessPartyContactsListed = "BUSINESS_PARTY_CONTACTS_LISTED"

// NewQueryBusinessPartyContactsEndpoint 交回往来单位通讯录查阅的 HTTP 入口（GET /commercial-business-party-contacts）。
//
// 与逐家的资料修订历史分立：那一口答一家的全部修订，这一口跨单位只答此刻生效那一版里的人。没有生效资料的单位不在列，页面
// 据此说「还没有联系人」；行上不带开票资料与收款账户（ports.BusinessPartyContactBookRead）。
func NewQueryBusinessPartyContactsEndpoint(
	intake CommercialCatalogueIntake,
	reader BusinessPartyContactBookReader,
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
		pageQuery, err := ports.BusinessPartyContactPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		page, err := reader.ListBusinessPartyContacts(request.Context(), query.Scope.Tenant(), query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]businessPartyContactsBody, 0, len(page.Rows))
		for _, row := range page.Rows {
			bodies = append(bodies, businessPartyContactsBody{
				PartyID: row.PartyID, ProfileRevision: row.ProfileRevision, Names: row.Names, Contacts: contactBodiesOf(row.Contacts),
			})
		}
		writeJSON(response, http.StatusOK, businessPartyContactListResponse{
			Outcome: outcomeBusinessPartyContactsListed, Parties: bodies, Page: page.Page(query.Limit),
		})
	})
}

type businessPartyContactListResponse struct {
	Outcome string                      `json:"outcome"`
	Parties []businessPartyContactsBody `json:"parties"`
	Page    cataloguepage.Page          `json:"page"`
}

type businessPartyContactsBody struct {
	PartyID         string                      `json:"partyId"`
	ProfileRevision int                         `json:"profileRevision"`
	Names           []domain.LocalizedPartyName `json:"names,omitempty"`
	Contacts        []legalEntityContactBody    `json:"contacts"`
}

func contactBodiesOf(contacts []domain.LegalEntityContact) []legalEntityContactBody {
	bodies := make([]legalEntityContactBody, 0, len(contacts))
	for _, contact := range contacts {
		details := contact.Details()
		bodies = append(bodies, legalEntityContactBody{
			Name: contact.Name(), Email: contact.Email(), Phone: contact.Phone(), Department: details.Department,
			Position: details.Position, Purposes: details.Purposes, PrimaryFor: details.PrimaryFor, SocialAccounts: details.SocialAccounts,
		})
	}
	return bodies
}
