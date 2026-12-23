package commercialhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

type acceptanceCheckReaderDouble struct {
	at      *time.Time
	account *string
	records []commercialhttp.AcceptanceCheckRecord
	err     error
}

func (double acceptanceCheckReaderDouble) CheckAcceptance(_ context.Context, _ domain.TenantID, account string, at time.Time) ([]commercialhttp.AcceptanceCheckRecord, error) {
	if double.at != nil {
		*double.at = at
	}
	if double.account != nil {
		*double.account = account
	}
	return double.records, double.err
}

// 核对的时刻随答复交回；缺的依据用类别原词点名，几个清单没有内容时是空数组不是 null。读不到时答 500，不答成「什么都缺」。
func TestAcceptanceChecksNameWhatIsMissing(t *testing.T) {
	at := time.Date(2026, 8, 1, 0, 0, 0, 0, time.UTC)
	anchor, err := domain.NewSelectionAnchor(at, catValue(t, domain.NewAnchorPolicyVersion, "SYN-ANCHOR@1"))
	if err != nil {
		t.Fatal(err)
	}
	closure := domain.ResolveCommercialClosure(domain.NewCommercialRegistry(), domain.ClosureResolutionKey{
		TenantID:             catValue(t, domain.NewTenantID, "SYN-TENANT-01"),
		CustomerAccountID:    catValue(t, domain.NewCustomerAccountID, "SYN-ACCT-01"),
		LegalEntityCandidate: catValue(t, domain.NewLegalEntityReference, "SYN-LE-01"),
		Scope:                catValue(t, domain.NewCommercialScopeReference, "SYN-SCOPE"),
		Purpose:              domain.AcceptanceControlPurpose,
		Anchor:               anchor,
		RequiredBases:        []domain.CommercialObjectKind{domain.CustomerContractObject, domain.AcceptanceRulePackageObject},
	}, nil)
	var asked time.Time
	get := func(reader commercialhttp.AcceptanceCheckReader, method string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		commercialhttp.NewQueryAcceptanceChecksEndpoint(intakeDouble{query: catalogueQuery(t)}, reader, func() time.Time { return at }).
			ServeHTTP(recorder, httptest.NewRequest(method, "/commercial-acceptance-checks", nil))
		return recorder
	}
	recorder := get(acceptanceCheckReaderDouble{at: &asked, records: []commercialhttp.AcceptanceCheckRecord{
		{CustomerAccountID: "SYN-ACCT-01", KeyVersion: 2, Results: []commercialhttp.AcceptanceCheckResult{{ServiceProduct: "SYN-PRODUCT-A", Closure: closure}}},
	}}, http.MethodGet)
	var body map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil || recorder.Code != http.StatusOK {
		t.Fatalf("list = %d %s", recorder.Code, recorder.Body.String())
	}
	want := `{"checkedAt":"2026-08-01T00:00:00Z","checks":[{"customerAccountId":"SYN-ACCT-01","keyVersion":2,"results":[` +
		`{"adopted":[],"awaitingContract":["ACCEPTANCE_RULE_PACKAGE"],"conflicting":[],"missing":["CUSTOMER_CONTRACT"],` +
		`"resolution":"NO_APPLICABLE_BASIS","serviceProduct":"SYN-PRODUCT-A"}]}],"outcome":"ACCEPTANCE_CHECKS_LISTED"}`
	if got, _ := json.Marshal(body); string(got) != want || !asked.Equal(at) {
		t.Fatalf("body = %s asked at %s", got, asked)
	}
	var account string
	commercialhttp.NewQueryAcceptanceChecksEndpoint(intakeDouble{query: catalogueQuery(t)}, acceptanceCheckReaderDouble{account: &account}, func() time.Time { return at }).
		ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/commercial-acceptance-checks?customerAccountId=SYN-ACCT-01", nil))
	if account != "SYN-ACCT-01" {
		t.Fatalf("点名一个账户时只核它，读口收到 %q", account)
	}
	if broken := get(acceptanceCheckReaderDouble{err: errors.New("db down")}, http.MethodGet); broken.Code != http.StatusInternalServerError {
		t.Fatalf("broken = %d", broken.Code)
	}
	if post := get(acceptanceCheckReaderDouble{}, http.MethodPost); post.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST = %d", post.Code)
	}
}
