package tfhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// stubStalledObjects 照给定的行作答；unreachable 非空即这一问不该到读口。
type stubStalledObjects struct {
	rows        []ports.StalledObjectRow
	err         error
	unreachable *testing.T
}

func (stub stubStalledObjects) ListStalledObjects(
	_ context.Context, _ domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.StalledObjectRow], error) {
	if stub.unreachable != nil {
		stub.unreachable.Fatal("未配置的渠道不该读到停在路上的货")
	}
	if stub.err != nil {
		return cataloguepage.Result[ports.StalledObjectRow]{}, stub.err
	}
	return cataloguepage.Finish(query, stub.rows, limit, int64(len(stub.rows)), func(row ports.StalledObjectRow, _ string) cataloguepage.Position {
		return cataloguepage.Position{Value: cataloguepage.FormatInstant(row.Since), Identity: []string{row.Kind, row.Segment, row.Object}}
	})
}

func TestStalledObjectsAreTranscribedWithTheAbsentCellsLeftOut(t *testing.T) {
	since := time.Date(2026, 8, 11, 8, 0, 0, 0, time.UTC)
	rows := []ports.StalledObjectRow{
		{Kind: ports.StalledWithoutNews, Object: "SYN-P1", Segment: "SEG-1", Carrier: "SYN-CARRIER", OnwardNode: "SYN-NODE-B", Since: since},
		{Kind: ports.StalledPastDeliveryWindow, Object: "SYN-P2", Task: "TASK-2", Place: "SYN-PLACE", Since: since,
			LastOutcome: "WRONG_ADDRESS", LastAttemptAt: since.Add(-time.Hour)},
	}
	answer := serveGet(tfhttp.NewQueryStalledObjectsEndpoint(pagedIntake(), stubStalledObjects{rows: rows}), "/stalled-transport-objects")
	var body struct {
		Outcome string           `json:"outcome"`
		Objects []map[string]any `json:"objects"`
	}
	if err := json.Unmarshal(answer.Body.Bytes(), &body); err != nil || answer.Code != http.StatusOK || body.Outcome != "STALLED_OBJECTS_LISTED" || len(body.Objects) != 2 {
		t.Fatalf("%d %s（%v）", answer.Code, answer.Body, err)
	}
	first, second := body.Objects[0], body.Objects[1]
	for _, absent := range []string{"task", "place", "missing", "lastOutcome", "lastAttemptAt"} {
		if _, present := first[absent]; present {
			t.Errorf("没有的格要缺席：%s 在 %v", absent, first)
		}
	}
	if first["kind"] != "NO_NEWS_FROM_CARRIER" || first["onwardNode"] != "SYN-NODE-B" || first["since"] != "2026-08-11T08:00:00Z" {
		t.Errorf("第一行 = %v", first)
	}
	if second["kind"] != "DELIVERY_WINDOW_PASSED" || second["lastOutcome"] != "WRONG_ADDRESS" || second["lastAttemptAt"] != "2026-08-11T07:00:00Z" {
		t.Errorf("第二行 = %v", second)
	}
	if broken := serveGet(tfhttp.NewQueryStalledObjectsEndpoint(pagedIntake(), stubStalledObjects{err: errors.New("db down")}), "/stalled-transport-objects"); broken.Code != http.StatusInternalServerError {
		t.Fatalf("读不动要答 500，实得 %d", broken.Code)
	}
}
