package commercialhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 目录查阅只给租户；仓与商品汇总还须取得当前凭据对应的仓和客户范围，默认均不可见。
type ReferenceVisibility struct {
	AllWarehouses, AllCustomers bool
	Warehouses, Customers       []string
}

type scopedReferenceReader interface {
	ReadReferenceVisibility(context.Context, string) (domain.TenantID, ReferenceVisibility, error)
}

type CountryUsage struct {
	Outcome     string                   `json:"outcome"`
	Companies   map[string]int           `json:"companies"`
	Parties     map[string]int           `json:"parties"`
	Types       map[string]int           `json:"types"`
	Areas       map[string]int           `json:"areas"`
	Fulfillment *FulfillmentCountryUsage `json:"fulfillment,omitempty"`
}

type FulfillmentCountryUsage struct {
	Warehouses    map[string]int `json:"warehouses"`
	Goods         map[string]int `json:"goods"`
	AllWarehouses bool           `json:"allWarehouses"`
	AllCustomers  bool           `json:"allCustomers"`
}

type CountryUsageReader func(context.Context, domain.TenantID, ReferenceVisibility) (CountryUsage, error)

func NewCountryUsageEndpoint(intake CommercialCatalogueIntake, read CountryUsageReader) http.Handler {
	return newReferenceUsageEndpoint(intake, read, func(usage *CountryUsage) { usage.Outcome = "COUNTRY_USAGE_LISTED" })
}

type CurrencyUsage struct {
	Outcome      string                    `json:"outcome"`
	Counts       map[string]map[string]int `json:"counts"`
	Rates        map[string][]CurrencyRate `json:"rates"`
	AllCustomers bool                      `json:"allCustomers"`
}

type CurrencyRate struct {
	Series    string `json:"series"`
	From      string `json:"from"`
	To        string `json:"to,omitempty"`
	Available bool   `json:"available"`
}

type CurrencyUsageReader func(context.Context, domain.TenantID, ReferenceVisibility) (CurrencyUsage, error)

func NewCurrencyUsageEndpoint(intake CommercialCatalogueIntake, read CurrencyUsageReader) http.Handler {
	return newReferenceUsageEndpoint(intake, read, func(usage *CurrencyUsage) { usage.Outcome = "CURRENCY_USAGE_LISTED" })
}

func newReferenceUsageEndpoint[T any](intake CommercialCatalogueIntake, read func(context.Context, domain.TenantID, ReferenceVisibility) (T, error), label func(*T)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", http.MethodGet)
			writeProblem(w, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		tenant, scope, err := referenceScope(intake, r)
		if err != nil {
			writeCatalogueIntakeProblem(w, err)
			return
		}
		if read == nil {
			writeProblem(w, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		usage, err := read(r.Context(), tenant, scope)
		if err != nil {
			writeProblem(w, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		label(&usage)
		writeJSON(w, http.StatusOK, usage)
	})
}

func referenceScope(intake CommercialCatalogueIntake, r *http.Request) (domain.TenantID, ReferenceVisibility, error) {
	if operator, ok := intake.(*OperatorOperationsReadIntake); ok {
		if scoped, ok := operator.authenticator.(scopedReferenceReader); ok {
			return scoped.ReadReferenceVisibility(r.Context(), httpapi.BearerToken(r))
		}
	}
	query, err := intake.IntakeCatalogueQuery(r.Context(), r)
	return query.Scope.Tenant(), ReferenceVisibility{}, err
}
