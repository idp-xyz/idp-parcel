package commercialhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

type contactBookDouble struct {
	rows  []ports.BusinessPartyContactRow
	err   error
	calls int
}

func (double *contactBookDouble) ListBusinessPartyContacts(
	_ context.Context, _ domain.TenantID, _ int, query cataloguepage.Query,
) (cataloguepage.Result[ports.BusinessPartyContactRow], error) {
	double.calls++
	if double.err != nil {
		return cataloguepage.Result[ports.BusinessPartyContactRow]{}, double.err
	}
	page := cataloguepage.Result[ports.BusinessPartyContactRow]{Rows: double.rows, Total: int64(len(double.rows))}
	if len(double.rows) > 0 {
		last := double.rows[len(double.rows)-1].PartyID
		next, err := query.CursorAfter(cataloguepage.Position{Value: last, Identity: []string{last}})
		if err != nil {
			return page, err
		}
		page.Next = next
	}
	return page, nil
}

func serveContactBook(t *testing.T, reader *contactBookDouble, intake intakeDouble, method, target string) *httptest.ResponseRecorder {
	t.Helper()
	recorder := httptest.NewRecorder()
	commercialhttp.NewQueryBusinessPartyContactsEndpoint(intake, reader).ServeHTTP(recorder, httptest.NewRequest(method, target, nil))
	return recorder
}

// Covers: 一家一行、照资料里的先后交出各位联系人；一位都没有的那家仍在列、集合格是空数组；行上只有找人用的几格；
// 页大小取 Intake 定的那个，游标能原样带回。
func TestBusinessPartyContactsEndpointListsOneRowPerParty(t *testing.T) {
	lead, err := domain.NewLegalEntityContactWithDetails("林悦", "finance@example.invalid", "021-0000-0201", domain.LegalEntityContactDetails{
		Department: "财务部", Position: "主管", Purposes: []domain.ContactPurpose{domain.ContactFinance},
		PrimaryFor:     []domain.ContactPurpose{domain.ContactFinance},
		SocialAccounts: []domain.ContactSocialAccount{{Platform: "微信", Account: "syn-finance"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	other, err := domain.NewLegalEntityContact("周一", "ops@example.invalid", "")
	if err != nil {
		t.Fatal(err)
	}
	reader := &contactBookDouble{rows: []ports.BusinessPartyContactRow{
		{PartyID: "SYN-PARTY-1", ProfileRevision: 3, Names: []domain.LocalizedPartyName{{Language: "en", Name: "SYN One Ltd."}}, Contacts: []domain.LegalEntityContact{lead, other}},
		{PartyID: "SYN-PARTY-2", ProfileRevision: 1},
	}}
	intake := intakeDouble{query: synCatalogueQuery(t)}
	recorder := serveContactBook(t, reader, intake, http.MethodGet, "/commercial-business-party-contacts")
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", recorder.Code, recorder.Body)
	}
	var body struct {
		Outcome string            `json:"outcome"`
		Parties []json.RawMessage `json:"parties"`
		Page    struct {
			Size  int    `json:"size"`
			Next  string `json:"next"`
			Total int    `json:"total"`
		} `json:"page"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Outcome != "BUSINESS_PARTY_CONTACTS_LISTED" || body.Page.Size != 37 || body.Page.Total != 2 || body.Page.Next == "" {
		t.Fatalf("body = %s", recorder.Body)
	}
	want := `{"partyId":"SYN-PARTY-1","profileRevision":3,"names":[{"language":"en","name":"SYN One Ltd."}],"contacts":[` +
		`{"name":"林悦","email":"finance@example.invalid","phone":"021-0000-0201","department":"财务部","position":"主管",` +
		`"purposes":["FINANCE"],"primaryFor":["FINANCE"],"socialAccounts":[{"platform":"微信","account":"syn-finance"}]},` +
		`{"name":"周一","email":"ops@example.invalid"}]}`
	if len(body.Parties) != 2 || string(body.Parties[0]) != want {
		t.Fatalf("第一行 = %s", body.Parties[0])
	}
	if string(body.Parties[1]) != `{"partyId":"SYN-PARTY-2","profileRevision":1,"contacts":[]}` {
		t.Fatalf("第二行 = %s", body.Parties[1])
	}
	if again := serveContactBook(t, reader, intake, http.MethodGet, "/commercial-business-party-contacts?after="+body.Page.Next); again.Code != http.StatusOK {
		t.Fatalf("带着上一页的游标 = %d %s", again.Code, again.Body)
	}
}

// Covers: 空册答空数组；读失败答没形成答案；别的方法与本册没有的参数不进读口；渠道没配置时先答 403，不看参数对不对。
func TestBusinessPartyContactsEndpointRefusals(t *testing.T) {
	configured := intakeDouble{query: synCatalogueQuery(t)}
	empty := serveContactBook(t, &contactBookDouble{}, configured, http.MethodGet, "/commercial-business-party-contacts")
	if empty.Code != http.StatusOK || !json.Valid(empty.Body.Bytes()) {
		t.Fatalf("空册 = %d %s", empty.Code, empty.Body)
	}
	var body map[string]json.RawMessage
	if err := json.Unmarshal(empty.Body.Bytes(), &body); err != nil || string(body["parties"]) != "[]" {
		t.Fatalf("空册的 parties = %s", body["parties"])
	}
	for _, tc := range []struct {
		name, method, target string
		reader               *contactBookDouble
		intake               intakeDouble
		status, calls        int
	}{
		{"读失败", http.MethodGet, "/commercial-business-party-contacts", &contactBookDouble{err: errors.New("SYN 断线")}, configured, http.StatusInternalServerError, 1},
		{"别的方法", http.MethodPost, "/commercial-business-party-contacts", &contactBookDouble{}, configured, http.StatusMethodNotAllowed, 0},
		{"没有的筛选维", http.MethodGet, "/commercial-business-party-contacts?purpose=FINANCE", &contactBookDouble{}, configured, http.StatusBadRequest, 0},
		{"解不开的游标", http.MethodGet, "/commercial-business-party-contacts?after=x", &contactBookDouble{}, configured, http.StatusBadRequest, 0},
		{"渠道没配置", http.MethodGet, "/commercial-business-party-contacts?purpose=FINANCE", &contactBookDouble{}, intakeDouble{err: commercialhttp.ErrAccessChannelNotConfigured}, http.StatusForbidden, 0},
	} {
		if got := serveContactBook(t, tc.reader, tc.intake, tc.method, tc.target); got.Code != tc.status || tc.reader.calls != tc.calls {
			t.Errorf("%s = %d（读了 %d 次）%s，want %d、%d 次", tc.name, got.Code, tc.reader.calls, got.Body, tc.status, tc.calls)
		}
	}
}
