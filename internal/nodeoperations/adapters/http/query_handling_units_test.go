package nodeopshttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	nodeopshttp "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/http"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

type handlingUnitReader struct {
	page   cataloguepage.Result[ports.HandlingUnitStandingRow]
	err    error
	called bool
}

func (reader *handlingUnitReader) ListHandlingUnitStandings(
	_ context.Context, _ domain.TenantID, _ customerscope.Visibility, _ int, _ cataloguepage.Query,
) (cataloguepage.Result[ports.HandlingUnitStandingRow], error) {
	reader.called = true
	return reader.page, reader.err
}

// Covers: 网点收到的每件货逐字段透出——认得出还没称的、称过又交出去的、补录过号仍认不出的、指定过一次又冲突的；没有的格整个缺席。
// 答复体与契约夹具逐字节一致。
func TestTheHandlingUnitsEndpointTranscribesEachUnit(t *testing.T) {
	at := time.Date(2026, 8, 20, 2, 0, 0, 0, time.UTC)
	head := func(unit, kind, association string) ports.HandlingUnitHead {
		return ports.HandlingUnitHead{
			UnidentifiedItemCatalogueRow: ports.UnidentifiedItemCatalogueRow{
				SourceID: "SYN-SRC-" + unit, Unit: unit, Node: "SYN-NODE-1", Candidates: []string{}, ReceivedAt: at, Association: association,
				RecordedAt: at.Add(time.Minute), JudgmentVersion: "SYN-INTAKEV-" + unit, SourcePreserved: true, Mark: "SYN-MARK-" + unit,
			},
			Kind: kind, DeliveredBy: "SYN-DP-1", ServiceMarkers: []string{},
		}
	}
	row := func(step ports.HandlingUnitNextStep, parcel string, heads ...ports.HandlingUnitHead) ports.HandlingUnitStandingRow {
		return ports.HandlingUnitStandingRow{
			Unit: heads[0].Unit, NextStep: step, WaitingSince: at, ReceivedAt: at, Parcel: parcel, Heads: heads,
			Control: ports.HandlingUnitControlRow{Node: "SYN-NODE-1", Kind: "NODE_INTAKE", EstablishedAt: at},
		}
	}
	entered := head("SYN-HU-1", "INTAKE_FORMED", "SYN-PARCEL-1")
	entered.ServiceResultCheck, entered.EnteredBy, entered.OriginalDocument = ports.ServiceResultsChecked, "OPERATOR/https://id.syn.example#SYN-OPERATOR-1", "SYN-SHEET-1"
	toWeigh := row(ports.HandlingUnitWeigh, "SYN-PARCEL-1", entered)

	weight, err := domain.NewGrossWeight("1.250", "KG")
	if err != nil {
		t.Fatal(err)
	}
	outer, err := domain.NewOuterDimensions("20", "15", "10", "CM")
	if err != nil {
		t.Fatal(err)
	}
	weighed := row(ports.HandlingUnitNone, "SYN-PARCEL-2", head("SYN-HU-2", "INTAKE_FORMED", "SYN-PARCEL-2"))
	left := at.Add(6 * time.Hour)
	weighed.Control.ReleasedAt, weighed.Control.ReleasedBy = &left, "TRANSPORT-HANDOVER/SYN-HV-1"
	weighed.ContainedIn, weighed.Measured, weighed.ServiceEnded = "SYN-BAG-1", 2, "FINAL"
	weighed.Measurement = &ports.ActualMeasurementCatalogueRow{
		SourceID: "SYN-W-1", ObjectKind: "HANDLING_UNIT", ObjectID: "SYN-HU-2", Weight: weight, Dimensions: outer, OccurredAt: at.Add(time.Hour),
		RecordedAt: at.Add(time.Hour), Location: "SYN-BENCH-1", Basis: "SYN-SRC-SYN-HU-2", PerformedBy: "SYN-DP-1",
	}

	unknown := head("SYN-HU-3", "PENDING_IDENTIFICATION", "")
	unknown.IdentityCheck = ports.IdentityChecked
	unknown.SupplementaryMark, unknown.SupplementRecordedBy, unknown.SupplementBasis = "SYN-MARK-FIXED", "OPERATOR/https://id.syn.example#SYN-OPERATOR-1", "SYN-PHOTO-1"

	disposedVersion := scopeMust(t, domain.NewIntakeResultVersion, "SYN-INTAKEV-EARLIER")
	disposition, err := domain.FormIdentityDisposition(domain.IdentityDisposition{
		Disposed: disposedVersion, Unit: scopeMust(t, domain.NewHandlingUnitID, "SYN-HU-4"), Result: domain.DispositionDesignatesParcel,
		Parcel: scopeMust(t, domain.NewParcelAssociationReference, "SYN-PARCEL-4"), Basis: "SYN-BASIS-1",
		Operator: "OPERATOR/https://id.syn.example#SYN-OPERATOR-2", DisposedAt: at.Add(2 * time.Hour),
	})
	if err != nil {
		t.Fatal(err)
	}
	clash := head("SYN-HU-4", "PENDING_IDENTIFICATION", "")
	clash.IdentityConflict, clash.IdentityCheck, clash.Candidates = true, ports.IdentityChecked, []string{"SYN-PARCEL-4", "SYN-PARCEL-5"}
	appointed := head("SYN-HU-4", "INTAKE_FORMED", "SYN-PARCEL-4")
	appointed.SourceID, appointed.JudgmentVersion, appointed.Disposition = "SYN-SRC-SYN-HU-4-B", "SYN-INTAKEV-SYN-HU-4-B", disposition

	reader := &handlingUnitReader{page: cataloguepage.Result[ports.HandlingUnitStandingRow]{
		Rows: []ports.HandlingUnitStandingRow{toWeigh, weighed, row(ports.HandlingUnitIdentify, "", unknown), row(ports.HandlingUnitDesignate, "", clash, appointed)},
		Next: "SYN-CURSOR", Total: 4,
		Facets: cataloguepage.Facets{"nextStep": {{Value: "DESIGNATE", Count: 1}, {Value: "IDENTIFY", Count: 1}, {Value: "WEIGH", Count: 1}, {Value: "NONE", Count: 1}}},
	}}
	answer := serveGet(nodeopshttp.NewQueryHandlingUnitsEndpoint(grantedCatalogueIntake{tenant: "tenant-1", limit: 25}, reader), "/node-handling-units")
	if answer.Code != http.StatusOK {
		t.Fatalf("答 %d %s", answer.Code, answer.Body.String())
	}
	assertContractFixture(t, "node_handling_units.json", answer.Body.Bytes())

	var body struct {
		Units []struct {
			Control map[string]any
			Heads   []map[string]any
		}
	}
	if err := json.Unmarshal(answer.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if _, released := body.Units[0].Control["releasedAt"]; released {
		t.Error("还在网点的带了转出时刻")
	}
	for _, absent := range []string{"disposition", "enteredBy", "markSupplement", "association"} {
		if _, present := body.Units[3].Heads[0][absent]; present {
			t.Errorf("没有的格 %s 出现在答复里", absent)
		}
	}
}

func TestTheHandlingUnitsEndpointAnswersMethodQueryAndReadFailures(t *testing.T) {
	serve := func(method, target string, reader *handlingUnitReader) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		nodeopshttp.NewQueryHandlingUnitsEndpoint(grantedCatalogueIntake{tenant: "tenant-1", limit: 25}, reader).
			ServeHTTP(response, httptest.NewRequest(method, target, nil))
		return response
	}
	if posted := (&handlingUnitReader{}); serve(http.MethodPost, "/node-handling-units", posted).Code != http.StatusMethodNotAllowed || posted.called {
		t.Error("POST 没被拒，或触到了读口")
	}
	if wrong := (&handlingUnitReader{}); serve(http.MethodGet, "/node-handling-units?nextStep=SYN-NO-SUCH", wrong).Code != http.StatusBadRequest || wrong.called {
		t.Error("词表外的一步没被拒，或触到了读口")
	}
	if code := serve(http.MethodGet, "/node-handling-units", &handlingUnitReader{err: errors.New("寄了")}).Code; code != http.StatusInternalServerError {
		t.Errorf("读失败答 %d，应为 500", code)
	}
	var empty struct {
		Units []json.RawMessage `json:"units"`
	}
	if err := json.Unmarshal(serve(http.MethodGet, "/node-handling-units", &handlingUnitReader{}).Body.Bytes(), &empty); err != nil || empty.Units == nil || len(empty.Units) != 0 {
		t.Error("空册没答空数组")
	}
}
