package commercialhttp_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

type quotationListReader struct {
	asked int
	limit int
	now   time.Time
	rows  []ports.QuotationSendRow
}

func (reader *quotationListReader) List(_ context.Context, _ domain.TenantID, limit int, _ cataloguepage.Query, now time.Time) (application.QuotationSendList, error) {
	reader.asked++
	reader.limit, reader.now = limit, now
	return application.QuotationSendList{Result: cataloguepage.Result[ports.QuotationSendRow]{
		Rows: reader.rows, Total: int64(len(reader.rows)),
		Facets: cataloguepage.Facets{"status": {{Value: "REJECTED", Count: 1}}},
	}}, nil
}

func TestQuotationListCarriesTheReadingAndRefusesUnknownKeys(t *testing.T) {
	now := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	tenant, _ := domain.NewTenantID("SYN-TENANT-01")
	id, _ := domain.NewQuotationID("QTS-1")
	party, _ := domain.NewPartyID("SYN-PARTY-01")
	partyName, _ := domain.NewPartyName("合成货主一号")
	entity, _ := domain.NewLegalEntityReference("SYN-LE-01")
	operator, _ := domain.NewOperatorSubjectReference("https://id.syn.example/dex#SYN-OPERATOR-01")
	send, err := domain.NewQuotationSend(domain.QuotationSendSpec{
		ID: id, Tenant: tenant, Lane: domain.QuotationPriceFromApprovedDraft, PlanID: "PLAN", PlanVersion: "v1",
		Canonicalization: "PPC-5", ContentDigest: "digest", Counterparty: party, CounterpartyName: partyName,
		LegalEntity: entity, LegalEntityName: partyName, StartsAt: now.Add(-time.Hour), EndsAt: now.Add(time.Hour),
		Sender: operator, SentAt: now.Add(-time.Hour), Method: domain.QuotationSendByWorkbookExport,
	})
	if err != nil {
		t.Fatal(err)
	}
	reply, err := domain.NewQuotationReply(domain.QuotationReplySpec{
		QuotationID: id, Tenant: tenant, Decision: domain.QuotationReplyRejected, RepliedAt: now, EvidenceIndex: "SYN-EVIDENCE-01",
		RejectionReason: "价格偏高", RecordedBy: operator, RecordedAt: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	reader := &quotationListReader{rows: []ports.QuotationSendRow{{
		Send: send, Reading: domain.QuotationReading{Status: domain.QuotationReadingRejected}, Reply: reply, HasReply: true,
	}}}
	intake, err := commercialhttp.NewIsolatedOperationsReadIntake("SYN-SCOPE-ISOLATED-READ", "SYN-TENANT-01", 25)
	if err != nil {
		t.Fatal(err)
	}
	endpoint := commercialhttp.NewQueryQuotationSendsEndpoint(intake, reader, func() time.Time { return now })
	ask := func(target string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, httptest.NewRequest(http.MethodGet, target, nil))
		return response
	}

	response := ask("/commercial-quotation-sends?pageSize=20&status=REJECTED")
	var answer struct {
		AsOf  string `json:"asOf"`
		Items []struct {
			QuotationID string `json:"quotationId"`
			Reading     string `json:"reading"`
			Reply       struct {
				RejectionReason string `json:"rejectionReason"`
			} `json:"reply"`
		} `json:"items"`
		Page   cataloguepage.Page   `json:"page"`
		Facets cataloguepage.Facets `json:"facets"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil || response.Code != http.StatusOK {
		t.Fatalf("应答 %d %s", response.Code, response.Body)
	}
	if len(answer.Items) != 1 || answer.Items[0].QuotationID != "QTS-1" || answer.Items[0].Reading != "REJECTED" ||
		answer.Items[0].Reply.RejectionReason != "价格偏高" || answer.AsOf != "2026-12-01T00:00:00Z" {
		t.Fatalf("行 = %+v", answer)
	}
	if answer.Page.Size != 20 || *answer.Page.Total != 1 || answer.Facets["status"][0].Count != 1 || reader.limit != 20 || !reader.now.Equal(now) {
		t.Fatalf("页 = %+v，读口收到 limit %d now %s", answer, reader.limit, reader.now)
	}

	for _, target := range []string{"/commercial-quotation-sends?status=SENT", "/commercial-quotation-sends?sentAt=2026-12-01T00:00:00Z"} {
		if refused := ask(target); refused.Code != http.StatusBadRequest || reader.asked != 1 {
			t.Fatalf("%s = %d，读口被问了 %d 次", target, refused.Code, reader.asked)
		}
	}
}
