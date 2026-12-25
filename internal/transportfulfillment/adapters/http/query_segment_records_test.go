package tfhttp_test

import (
	"encoding/json"
	"net/http"
	"reflect"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件证查阅端点上实际履约段那一组四册的逐格转写：派生词照读口给的写、没有的格整键不出现、按 segment 与 object 点名的值原样
// 交到读口。各册共有的门（方法、准入、册名、读库失败、空册答空数组）由 query_transport_fulfillment_records_test.go 的表驱动
// 用例一并覆盖，这里不重证。

func decodeObject(t *testing.T, raw []byte) map[string]any {
	t.Helper()
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("decode %s: %v", raw, err)
	}
	return decoded
}

func onlyItem(t *testing.T, body map[string]any, key string) map[string]any {
	t.Helper()
	items, ok := body[key].([]any)
	if !ok || len(items) != 1 {
		t.Fatalf("%s 应恰有一行：%v", key, body[key])
	}
	return items[0].(map[string]any)
}

func wantKeys(t *testing.T, item map[string]any, present []string, absent []string) {
	t.Helper()
	for _, key := range present {
		if _, ok := item[key]; !ok {
			t.Errorf("缺 %q 键：%v", key, item)
		}
	}
	for _, key := range absent {
		if value, ok := item[key]; ok {
			t.Errorf("%q 键不该出现，得 %v", key, value)
		}
	}
}

// Covers: 段册逐格转写——段状况、服务动作与在场件数照读口给的写；已关段带关段时刻与操作者；承运商判断待确认只带原因、不带主体；
// 最新一代采用连同委托的单据号与解除标志；分面原样透出；segment 维的值原样交到读口。
func TestActualFulfillmentSegmentRegistryTranscribesDerivedStandings(t *testing.T) {
	closedAt := catalogueBaseAt.Add(9 * time.Hour)
	number := domainNumbering(t, "TC-2026-000017")
	register := &stubReviewCatalogue{
		segments: []ports.ActualFulfillmentSegmentCatalogueRow{{
			Segment:          "SYN-SEG-1",
			ServiceAction:    "LINEHAUL",
			Standing:         "CLOSED",
			CarrierStanding:  "PENDING",
			HandedTo:         "SYN-PARTY-CARRIER-1",
			AdoptionStanding: "NOT_ADOPTED",
			EstablishedAt:    catalogueBaseAt,
			ObjectCount:      3,
			InControl:        0,
			ClosedAt:         &closedAt,
			ClosedBy:         "SYN-OPERATOR-1",
			RecordedAt:       catalogueBaseAt.Add(time.Minute),
			Carrier: &ports.SegmentCarrierHead{
				Version: 2, PendingReason: "SOURCE_CONFLICT", BusinessTime: catalogueBaseAt.Add(2 * time.Hour),
			},
			Adoption: &ports.SegmentAdoptionHead{
				Generation: 2, Commission: "SYN-TC-1", Provider: "SYN-PARTY-CARRIER-1",
				StartedAt: catalogueBaseAt, Withdrawn: true, CommissionDocumentNumber: &number,
			},
		}},
		facets: cataloguepage.Facets{"standing": {
			{Value: "IN_CONTROL", Count: 4}, {Value: "AWAITING_CLOSURE", Count: 1}, {Value: "CLOSED", Count: 1},
		}},
	}
	response := serveGet(recordsEndpoint(register),
		"/transport-fulfillment-records?registry=actual-fulfillment-segment&segment=SYN-SEG-1&standing=CLOSED")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	if got := register.gotQuery.Filters; !reflect.DeepEqual(got, map[string][]string{"segment": {"SYN-SEG-1"}, "standing": {"CLOSED"}}) {
		t.Fatalf("读口收到的筛选 = %v", got)
	}
	body := decodeObject(t, response.Body.Bytes())
	if body["outcome"] != "ACTUAL_FULFILLMENT_SEGMENTS_LISTED" {
		t.Fatalf("outcome = %v", body["outcome"])
	}
	segment := onlyItem(t, body, "segments")
	if segment["segment"] != "SYN-SEG-1" || segment["serviceAction"] != "LINEHAUL" || segment["standing"] != "CLOSED" ||
		segment["objectCount"] != float64(3) || segment["inControl"] != float64(0) ||
		segment["closedBy"] != "SYN-OPERATOR-1" || segment["closedAt"] != "2026-08-28T18:00:00Z" ||
		segment["establishedAt"] != "2026-08-28T09:00:00Z" ||
		segment["carrierStanding"] != "PENDING" || segment["handedTo"] != "SYN-PARTY-CARRIER-1" || segment["adoptionStanding"] != "NOT_ADOPTED" {
		t.Fatalf("段头转写 = %v", segment)
	}
	carrier := segment["carrier"].(map[string]any)
	wantKeys(t, carrier, []string{"version", "pendingReason", "businessTime"}, []string{"subject", "subjectKind"})
	adoption := segment["adoption"].(map[string]any)
	if adoption["generation"] != float64(2) || adoption["commission"] != "SYN-TC-1" || adoption["withdrawn"] != true ||
		adoption["commissionDocumentNumber"] != "TC-2026-000017" || adoption["provider"] != "SYN-PARTY-CARRIER-1" {
		t.Fatalf("采用转写 = %v", adoption)
	}
	facets := body["facets"].(map[string]any)["standing"].([]any)
	if len(facets) != 3 || facets[0].(map[string]any)["count"] != float64(4) {
		t.Fatalf("分面转写 = %v", facets)
	}
}

// Covers: 段册的缺席格——在场的段不带关段两键；没有承运商判断、从没采用过的段不带 carrier 与 adoption 两键（不拿空对象兼表没有）。
func TestActualFulfillmentSegmentRegistryLeavesAbsentHeadsOut(t *testing.T) {
	register := &stubReviewCatalogue{
		segments: []ports.ActualFulfillmentSegmentCatalogueRow{{
			Segment: "SYN-SEG-2", ServiceAction: "UNDECLARED", Standing: "IN_CONTROL",
			EstablishedAt: catalogueBaseAt, ObjectCount: 1, InControl: 1, RecordedAt: catalogueBaseAt,
		}},
	}
	response := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=actual-fulfillment-segment")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	body := decodeObject(t, response.Body.Bytes())
	wantKeys(t, onlyItem(t, body, "segments"),
		[]string{"segment", "serviceAction", "standing", "establishedAt", "objectCount", "inControl", "recordedAt"},
		[]string{"closedAt", "closedBy", "carrier", "adoption", "handedTo"})
	if _, present := body["facets"]; present {
		t.Fatalf("读口没给分面时答复不该带 facets：%v", body["facets"])
	}
}

// Covers: 参与册逐格转写——计划段引用、离场三键、明确终止的操作者、替代回指与所在段的服务动作照写；在场的一版不带离场各键。
// 按 object 点名的值原样交到读口。
func TestFulfillmentParticipationRegistryTranscribesVersions(t *testing.T) {
	endedAt := catalogueBaseAt.Add(5 * time.Hour)
	register := &stubReviewCatalogue{
		participations: []ports.FulfillmentParticipationCatalogueRow{
			{
				Segment: "SYN-SEG-1", Object: "SYN-PARCEL-1", EntryKind: "TRANSPORT_HANDOVER", EntryBasis: "SYN-HANDOVER/v2",
				EnteredAt: catalogueBaseAt, Planned: "SYN-ROUTE-PLAN-1#1", EndKind: "CONTROL_TERMINATED",
				EndBasis: "SYN-TERMINATION-1", EndedAt: &endedAt, TerminatedBy: "SYN-OPERATOR-1",
				Supersedes: "SYN-HANDOVER/v1", State: "ENDED", ServiceAction: "LINEHAUL", SegmentClosed: true,
				RecordedAt: catalogueBaseAt.Add(time.Minute),
			},
			{
				Segment: "SYN-SEG-2", Object: "SYN-PARCEL-1", EntryKind: "TRANSPORT_HANDOVER", EntryBasis: "SYN-HANDOVER/v3",
				EnteredAt: endedAt, State: "IN_CONTROL", ServiceAction: "FINAL_DELIVERY", RecordedAt: endedAt,
			},
		},
	}
	response := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=fulfillment-participation&object=SYN-PARCEL-1")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	if got := register.gotQuery.Filters; !reflect.DeepEqual(got, map[string][]string{"object": {"SYN-PARCEL-1"}}) {
		t.Fatalf("读口收到的筛选 = %v", got)
	}
	body := decodeObject(t, response.Body.Bytes())
	if body["outcome"] != "FULFILLMENT_PARTICIPATIONS_LISTED" {
		t.Fatalf("outcome = %v", body["outcome"])
	}
	rows := body["participations"].([]any)
	if len(rows) != 2 {
		t.Fatalf("participations = %v", rows)
	}
	ended := rows[0].(map[string]any)
	if ended["plannedLeg"] != "SYN-ROUTE-PLAN-1#1" || ended["endKind"] != "CONTROL_TERMINATED" ||
		ended["endedAt"] != "2026-08-28T14:00:00Z" || ended["terminatedBy"] != "SYN-OPERATOR-1" ||
		ended["supersedes"] != "SYN-HANDOVER/v1" || ended["state"] != "ENDED" || ended["segmentClosed"] != true {
		t.Fatalf("离场的一版 = %v", ended)
	}
	wantKeys(t, rows[1].(map[string]any),
		[]string{"segment", "object", "entryKind", "entryBasis", "enteredAt", "state", "serviceAction", "segmentClosed"},
		[]string{"plannedLeg", "endKind", "endBasis", "endedAt", "terminatedBy", "supersedes"})
}

// Covers: 判断册逐格转写——已识别带主体两键、不带原因；待确认带原因、不带主体。
func TestActualCarrierJudgmentRegistryTranscribesVersionChain(t *testing.T) {
	register := &stubReviewCatalogue{
		judgments: []ports.ActualCarrierJudgmentVersionRow{
			{Segment: "SYN-SEG-1", Version: 2, SubjectKind: "EXTERNAL_PARTY", Subject: "SYN-PARTY-CARRIER-1",
				BusinessTime: catalogueBaseAt.Add(time.Hour), FormedAt: catalogueBaseAt.Add(time.Hour), RecordedAt: catalogueBaseAt.Add(time.Hour)},
			{Segment: "SYN-SEG-1", Version: 1, PendingReason: "NO_QUALIFIED_EVIDENCE",
				BusinessTime: catalogueBaseAt, FormedAt: catalogueBaseAt, RecordedAt: catalogueBaseAt},
		},
	}
	response := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=actual-carrier-judgment&segment=SYN-SEG-1")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	body := decodeObject(t, response.Body.Bytes())
	if body["outcome"] != "ACTUAL_CARRIER_JUDGMENTS_LISTED" {
		t.Fatalf("outcome = %v", body["outcome"])
	}
	rows := body["judgments"].([]any)
	identified, pending := rows[0].(map[string]any), rows[1].(map[string]any)
	if identified["version"] != float64(2) || identified["subject"] != "SYN-PARTY-CARRIER-1" {
		t.Fatalf("已识别 = %v", identified)
	}
	wantKeys(t, identified, []string{"subjectKind", "subject", "formedAt"}, []string{"pendingReason"})
	wantKeys(t, pending, []string{"pendingReason"}, []string{"subjectKind", "subject"})
}

// Covers: 采用册逐格转写——一代连同委托单据号、开始依据与采用人；被解除的那一代带解除，撤回时没有变后两键；没解除的一代不带
// withdrawal。
func TestSegmentCommissionAdoptionRegistryTranscribesGenerationsAndWithdrawals(t *testing.T) {
	number := domainNumbering(t, "TC-2026-000017")
	register := &stubReviewCatalogue{
		adoptions: []ports.SegmentCommissionAdoptionCatalogueRow{
			{Segment: "SYN-SEG-1", Generation: 2, Commission: "SYN-TC-2", Provider: "SYN-PARTY-CARRIER-2",
				StartBasis: "SYN-HANDOVER/v1", StartedAt: catalogueBaseAt, RecordedAt: catalogueBaseAt.Add(2 * time.Hour)},
			{Segment: "SYN-SEG-1", Generation: 1, Commission: "SYN-TC-1", Provider: "SYN-PARTY-CARRIER-1",
				StartBasis: "SYN-HANDOVER/v1", StartedAt: catalogueBaseAt, AdoptedBy: "SYN-OPERATOR-1",
				RecordedAt: catalogueBaseAt.Add(time.Hour), CommissionDocumentNumber: &number,
				Withdrawal: &ports.SegmentAdoptionWithdrawalRow{
					WithdrawnBy: "SYN-OPERATOR-2", StartChange: "WITHDRAWN", StartBeforeBasis: "SYN-HANDOVER/v1",
					StartBeforeAt: catalogueBaseAt, RecordedAt: catalogueBaseAt.Add(90 * time.Minute),
				}},
		},
	}
	response := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=segment-commission-adoption&segment=SYN-SEG-1")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	body := decodeObject(t, response.Body.Bytes())
	if body["outcome"] != "SEGMENT_COMMISSION_ADOPTIONS_LISTED" {
		t.Fatalf("outcome = %v", body["outcome"])
	}
	rows := body["adoptions"].([]any)
	current, withdrawn := rows[0].(map[string]any), rows[1].(map[string]any)
	wantKeys(t, current, []string{"generation", "commission", "provider", "startBasis", "startedAt", "recordedAt"},
		[]string{"withdrawal", "adoptedBy", "commissionDocumentNumber"})
	if withdrawn["adoptedBy"] != "SYN-OPERATOR-1" || withdrawn["commissionDocumentNumber"] != "TC-2026-000017" {
		t.Fatalf("被解除的一代 = %v", withdrawn)
	}
	withdrawal := withdrawn["withdrawal"].(map[string]any)
	if withdrawal["withdrawnBy"] != "SYN-OPERATOR-2" || withdrawal["startChange"] != "WITHDRAWN" {
		t.Fatalf("解除 = %v", withdrawal)
	}
	wantKeys(t, withdrawal, []string{"startBeforeBasis", "startBeforeAt", "recordedAt"}, []string{"startAfterBasis", "startAfterAt"})
}

// Covers: 四册各自的查询声明——集外的筛选维、词表之外的状况词都答 400，读口不被触到。
func TestSegmentRegistriesRefuseUndeclaredFilters(t *testing.T) {
	for _, target := range []string{
		"/transport-fulfillment-records?registry=actual-fulfillment-segment&standing=OPEN",
		"/transport-fulfillment-records?registry=actual-fulfillment-segment&departure=LEFT",
		"/transport-fulfillment-records?registry=fulfillment-participation&state=ACTIVE",
		"/transport-fulfillment-records?registry=actual-carrier-judgment&object=SYN-PARCEL-1",
		"/transport-fulfillment-records?registry=segment-commission-adoption&standing=CLOSED",
	} {
		t.Run(target, func(t *testing.T) {
			response := serveGet(recordsEndpointRefusing(t), target)
			if response.Code != http.StatusBadRequest {
				t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
			}
		})
	}
}

func recordsEndpointRefusing(t *testing.T) http.Handler {
	return tfhttp.NewQueryTransportFulfillmentRecordsEndpoint(grantedIntake(), unreachableReviewCatalogue{t: t})
}

func domainNumbering(t *testing.T, number string) domain.DocumentNumbering {
	t.Helper()
	value, err := domain.NewDocumentNumber(number)
	if err != nil {
		t.Fatalf("单据号夹具：%v", err)
	}
	return domain.NumberedDocument(value)
}

// Covers: dox/contexts/transport-fulfillment.md「生命周期」——自动关段规则册：最近一版在前，停用的那一版没有时长；段册上按规则关的段
// 带规则版次、不带操作者。
func TestAutoClosureRulesAndRuleClosedSegmentsAreTranscribed(t *testing.T) {
	rule := func(version, hours int) domain.SegmentAutoClosureRule {
		operator, err := domain.NewRegistrantReference("https://id.syn.example/dex#SYN-OPERATOR-01")
		if err != nil {
			t.Fatal(err)
		}
		tenant, err := domain.NewTenantID("SYN-TENANT-01")
		if err != nil {
			t.Fatal(err)
		}
		built, err := domain.NewSegmentAutoClosureRule(tenant, version, hours, operator, catalogueBaseAt)
		if err != nil {
			t.Fatal(err)
		}
		return built
	}
	closedAt := catalogueBaseAt
	register := &stubReviewCatalogue{
		autoClosureRules: []domain.SegmentAutoClosureRule{rule(2, 0), rule(1, 24)},
		segments: []ports.ActualFulfillmentSegmentCatalogueRow{{
			Segment: "SYN-SEG-1", Standing: ports.SegmentStandingClosed, EstablishedAt: catalogueBaseAt, RecordedAt: catalogueBaseAt,
			ClosedAt: &closedAt, ClosedByRule: 1,
		}},
	}
	rules := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=segment-auto-closure-rule")
	var listed struct {
		Rules []map[string]any `json:"rules"`
	}
	if err := json.Unmarshal(rules.Body.Bytes(), &listed); err != nil || len(listed.Rules) != 2 {
		t.Fatalf("规则册：%v %s", err, rules.Body.String())
	}
	if _, has := listed.Rules[0]["quietHours"]; has || listed.Rules[0]["enabled"] != false || listed.Rules[1]["quietHours"] != float64(24) {
		t.Fatalf("规则逐格：%v", listed.Rules)
	}
	segments := serveGet(recordsEndpoint(register), "/transport-fulfillment-records?registry=actual-fulfillment-segment")
	var answered struct {
		Segments []map[string]any `json:"segments"`
	}
	if err := json.Unmarshal(segments.Body.Bytes(), &answered); err != nil || len(answered.Segments) != 1 {
		t.Fatalf("段册：%v %s", err, segments.Body.String())
	}
	if _, has := answered.Segments[0]["closedBy"]; has || answered.Segments[0]["closedByRule"] != float64(1) {
		t.Fatalf("按规则关的段：%v", answered.Segments[0])
	}
}
