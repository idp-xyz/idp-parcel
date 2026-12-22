package networkhttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	networkhttp "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

type notJudgedReader struct {
	rows   []ports.ReassessmentNotJudgedRow
	next   string
	total  int64
	err    error
	called bool
	query  cataloguepage.Query
}

func (reader *notJudgedReader) ListReassessmentsNotJudged(
	_ context.Context, _ domain.TenantID, _ customerscope.Visibility, _ int, query cataloguepage.Query,
) (cataloguepage.Result[ports.ReassessmentNotJudgedRow], error) {
	reader.called, reader.query = true, query
	return cataloguepage.Result[ports.ReassessmentNotJudgedRow]{Rows: reader.rows, Next: reader.next, Total: reader.total}, reader.err
}

// Covers: 「复核没判成」读面逐行透出判断键与原因原词，没有的缺口不出键；空册答空数组；读不回答 500。
func TestTheNotJudgedReadFaceListsTriggersWithTheirReason(t *testing.T) {
	at := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	serve := func(reader *notJudgedReader) *httptest.ResponseRecorder {
		return serveRoute(networkhttp.NewQueryReassessmentsNotJudgedEndpoint(readIntake{}, reader), "/route-reassessments-not-judged")
	}
	text := serve(&notJudgedReader{rows: []ports.ReassessmentNotJudgedRow{{
		CorrelationID: "SYN-CORR-1", DeclaredParcelID: "SYN-PARCEL-1", Reason: "FREEZE_FORM_UNCONFIGURED", TriggerOccurredAt: at, SettledAt: at,
	}}}).Body.String()
	for _, want := range []string{
		`"outcome":"REASSESSMENTS_NOT_JUDGED_LISTED"`, `"declaredParcelId":"SYN-PARCEL-1"`, `"reason":"FREEZE_FORM_UNCONFIGURED"`,
		`"triggerOccurredAt":"2026-12-10T09:00:00Z"`,
	} {
		if !strings.Contains(text, want) {
			t.Errorf("响应缺 %s：%s", want, text)
		}
	}
	if strings.Contains(text, "evidenceGap") {
		t.Errorf("没有缺口却出了键：%s", text)
	}
	if empty := serve(&notJudgedReader{}).Body.String(); !strings.Contains(empty, `"notJudged":[]`) {
		t.Errorf("空册 = %s", empty)
	}
	if failing := serve(&notJudgedReader{err: errors.New("boom")}); failing.Code != http.StatusInternalServerError {
		t.Errorf("读不回 = %d", failing.Code)
	}
}
