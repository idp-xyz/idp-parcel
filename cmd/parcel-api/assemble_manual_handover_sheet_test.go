package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	aipg "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// Covers: dox/decisions.md「产品形态」——一张交接单在真库上经生产装配走一遍：表头写一次、三件货进同一段，交接册上一件一行，每一行各有
// 录入人与所凭原件的留痕；整张单原样重送全部认成已有版本，不多落一行；段关了之后补录的单照登交接，逐件答段已关、没进段。持别的授予的人
// 答未授予。合成租户与标识只记 `S`。
func TestAManualHandoverSheetRegistersEveryItemIntoOneSegment(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	const tenant = customsDecisionTenant
	operators, err := aipg.NewOperatorRegistry(db)
	if err != nil {
		t.Fatal(err)
	}
	interval, err := accessidentity.NewEffectiveInterval(time.Now().Add(-time.Hour), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	const clerk, outsider = "SYN-HANDOVER-CLERK", "SYN-HANDOVER-OUTSIDER"
	registerOperatorIn(t, db, operators, tenant, clerk, interval, accessidentity.DecisionManualTransportFactEntry)
	registerOperatorIn(t, db, operators, tenant, outsider, interval, accessidentity.DecisionEffectiveTimeJudgment)
	minter, err := buildOperatorMinter(tokenSubjectVerifier{}, operators, admitAll{})
	if err != nil {
		t.Fatal(err)
	}
	decisions, err := buildOperatorDecisionIntakes(minter, unwiredDecisionTargets{}, unwiredDecisionTargets{})
	if err != nil {
		t.Fatal(err)
	}
	const face = "/transport-fulfillment-handover-manual-entries"
	var endpoint http.Handler
	for _, feature := range endpointRegistry {
		if feature.wiringKey != any((*controlFactsWiring)(nil)) {
			continue
		}
		mounted, err := feature.production(endpointSources{db: db}, endpointChannels{operatorDecisions: decisions})
		if err != nil {
			t.Fatalf("装配：%v", err)
		}
		for _, candidate := range mounted {
			if candidate.Pattern == face {
				endpoint = candidate.Handler
			}
		}
	}
	if endpoint == nil {
		t.Fatalf("%s 没按登记处挂上", face)
	}
	type answer struct {
		Outcome string
		Counts  map[string]int
		Entries []struct{ Outcome, Object, SegmentEntryRefusal string }
	}
	judgedAt := time.Now().UTC().Add(-3 * time.Hour).Truncate(time.Second)
	sheet := func(version, segment string, objects ...string) string {
		listed, err := json.Marshal(objects)
		if err != nil {
			t.Fatal(err)
		}
		return `{"objects":` + string(listed) + `,"scope":"SYN-HO-SCOPE","version":"` + version + `","releasedBy":"SYN-NODE-1","receivedBy":"SYN-CARRIER-1",` +
			`"verdict":"HANDED_OVER","releasingEvidence":"SYN-NOTE-1","receivingEvidence":"SYN-NOTE-1","rule":"SYN-RULE-1","judgedAt":"` +
			judgedAt.Format(time.RFC3339) + `","segment":"` + segment + `","segmentServiceAction":"LINEHAUL","originalDocument":"SYN-NOTE-1"}`
	}
	post := func(operator, body string) (int, answer) {
		t.Helper()
		request := httptest.NewRequest(http.MethodPost, face, strings.NewReader(body))
		request.Header.Set("Authorization", "Bearer "+operator)
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, request)
		var got answer
		if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil {
			t.Fatalf("答复不是 JSON：%s", response.Body.String())
		}
		return response.Code, got
	}
	count := func(query string) (n int) {
		t.Helper()
		if err := pool.QueryRow(t.Context(), query, tenant).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	first := sheet("SYN-HOV-1", "SYN-SEG-SHEET", "SYN-PARCEL-S1", "SYN-PARCEL-S2", "SYN-UNIT-S3")
	if status, _ := post(outsider, first); status != http.StatusForbidden {
		t.Fatalf("持别的授予的人录入 = %d，想要 403", status)
	}
	status, got := post(clerk, first)
	if status != http.StatusCreated || got.Outcome != "ENTRIES_PROCESSED" || got.Counts["HANDOVER_REGISTERED"] != 3 ||
		len(got.Entries) != 3 || got.Entries[2].Object != "SYN-UNIT-S3" {
		t.Fatalf("整张单 = %d %+v", status, got)
	}
	const onSegment = `SELECT count(*) FROM transport_fulfillment.fulfillment_participation
	                    WHERE tenant_id = $1 AND segment_ref = 'SYN-SEG-SHEET' AND ended_at IS NULL`
	const trail = `SELECT count(*) FROM transport_fulfillment.transport_handover_manual_entry
	                WHERE tenant_id = $1 AND original_ref = 'SYN-NOTE-1' AND entered_by = '` + customsDecisionIssuer + `#` + clerk + `'`
	if n := count(onSegment); n != 3 {
		t.Fatalf("段上 %d 件，想要 3", n)
	}
	if n := count(trail); n != 3 {
		t.Fatalf("人工录入留痕 %d 条，想要一件一条", n)
	}

	if status, got = post(clerk, first); status != http.StatusOK || got.Counts["EXISTING_VERSION"] != 3 || count(onSegment) != 3 || count(trail) != 3 {
		t.Fatalf("整张单重送 = %d %+v", status, got.Counts)
	}

	operations, err := buildSegmentOperations(db)
	if err != nil {
		t.Fatal(err)
	}
	for _, object := range []string{"SYN-PARCEL-S1", "SYN-PARCEL-S2", "SYN-UNIT-S3"} {
		if ended, err := operations.enderOf.End(t.Context(), tfapp.EndFulfillmentParticipationCommand{
			TenantID: mustValue(t, tfdomain.NewTenantID, tenant), Segment: "SYN-SEG-SHEET", Object: object,
			Source: tfapp.ParticipationEndedByTermination, Basis: "SYN-TERMINATION", EndedAt: judgedAt.Add(time.Hour),
		}); err != nil || ended.Outcome() != tfapp.ParticipationEndedNow {
			t.Fatalf("离段 %s：%v %v", object, ended.Outcome(), err)
		}
	}
	if closed, err := operations.closer.Close(t.Context(), tfapp.CloseFulfillmentSegmentCommand{
		TenantID: mustValue(t, tfdomain.NewTenantID, tenant), Segment: "SYN-SEG-SHEET", ClosedAt: judgedAt.Add(2 * time.Hour),
	}); err != nil || closed.Outcome() != tfapp.SegmentClosedNow {
		t.Fatalf("关段：%v %v", closed.Outcome(), err)
	}
	status, got = post(clerk, sheet("SYN-HOV-2", "SYN-SEG-SHEET", "SYN-PARCEL-S4", "SYN-PARCEL-S5"))
	if status != http.StatusCreated || got.Counts["HANDOVER_REGISTERED"] != 2 || got.Entries[0].SegmentEntryRefusal != "SEGMENT_CLOSED" ||
		got.Entries[1].SegmentEntryRefusal != "SEGMENT_CLOSED" {
		t.Fatalf("段关了之后补录 = %d %+v", status, got)
	}
}
