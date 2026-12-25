package postgres_test

import (
	"net/url"
	"reflect"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// caseStage 是造一张清关单用的几格：编到第几步由播的事实定，不写在这里。
type caseStage struct {
	fixture *viewFixture
	t       *testing.T
	ref     string
	members string
}

func newCaseStage(t *testing.T, fixture *viewFixture, ref, members, parcels string) caseStage {
	t.Helper()
	fixture.seed(t,
		`INSERT INTO customs_compliance.customs_case
			(tenant_id, jurisdiction_ref, direction, procedure_ref, obligation_ref, case_id, parcels, roles, established_at)
		 VALUES ('SYN-TENANT-01', 'CN', 'EXPORT', 'proc-1', 'oblig/' || $1, 'CASE-' || $1, $2::jsonb, '[]', $3)`, ref, parcels, viewBaseAt)
	return caseStage{fixture: fixture, t: t, ref: ref, members: members}
}

func (stage caseStage) unit(suffix, replaces string) {
	stage.t.Helper()
	stage.fixture.seed(stage.t,
		`INSERT INTO customs_compliance.declaration_unit (tenant_id, unit_id, case_id, procedure_ref, members, formed_at, replaces_unit_id)
		 VALUES ('SYN-TENANT-01', $1, 'CASE-' || $2, 'proc-1', $3::jsonb, $4, NULLIF($5, ''))`,
		stage.ref+suffix, stage.ref, stage.members, viewBaseAt, replaces)
}

func (stage caseStage) version(suffix, version string, current bool, attempt string) {
	stage.t.Helper()
	stage.fixture.seed(stage.t,
		`INSERT INTO customs_compliance.declaration_submission
			(tenant_id, unit_id, procedure_ref, version_id, content_digest, members, dossier_ref, roles_ref,
			 readiness_basis, authority_ref, fixed_at, recorded_at, is_current)
		 VALUES ('SYN-TENANT-01', $1, 'proc-1', $2, 'dg', $3::jsonb, 'dossier-1', 'roles-1', 'basis-1', 'auth-1', $4, $4, $5)`,
		stage.ref+suffix, version, stage.members, viewBaseAt.Add(time.Minute), current)
	if attempt == "REGISTERED_PENDING_SEND" {
		stage.fixture.seed(stage.t,
			`INSERT INTO customs_compliance.submission_attempt (tenant_id, version_id, sequence, target, result, sent_at)
			 VALUES ('SYN-TENANT-01', $1, 1, 'channel-A', $2, NULL)`, version, attempt)
		return
	}
	stage.fixture.seed(stage.t,
		`INSERT INTO customs_compliance.submission_attempt (tenant_id, version_id, sequence, target, result, sent_at)
		 VALUES ('SYN-TENANT-01', $1, 1, 'channel-A', $2, $3)`, version, attempt, viewBaseAt.Add(time.Minute))
}

// answer 播一份海关结果；kind 非空时连同放行事实。minute 是海关那边发生的先后。
func (stage caseStage) answer(version, source, layer, words, scope, kind string, minute int, conflict bool, corrects string) {
	stage.t.Helper()
	at := viewBaseAt.Add(time.Duration(minute) * time.Minute)
	stage.fixture.seed(stage.t,
		`INSERT INTO customs_compliance.external_result
			(tenant_id, source_id, content_digest, unattributable, layer_conflict, result, submission_version, recorded_at,
			 corrects_source_id, correction_in_force)
		 VALUES ('SYN-TENANT-01', $1, 'dg', false, $2,
		         jsonb_build_object('layer', $3::text, 'sourceId', $1::text, 'role', 'CUSTOMS', 'rawSemantics', $4::text, 'rule', 'r/v1',
		                            'version', $5::text, 'attempt', 1, 'scope', $6::text, 'occurredAt', $7::timestamptz, 'receivedAt', $7::timestamptz),
		         $5, $7, NULLIF($8, ''), $8 <> '')`, source, conflict, layer, words, version, scope, at, corrects)
	if kind != "" {
		stage.fixture.seed(stage.t,
			`INSERT INTO customs_compliance.release_outcome (tenant_id, source_id, kind, authority_ref, scope_ref, condition, received_at)
			 VALUES ('SYN-TENANT-01', $1, $2, 'CUSTOMS', $3, CASE WHEN $2 = 'CONDITIONAL' THEN '补交单证' ELSE '' END, $4)`,
			source, kind, scope, at)
	}
}

const (
	onePiece  = `["PCL-1"]`
	twoPieces = `["PCL-1","PCL-2"]`
	oneParcel = `[{"parcel":"PCL-1","customer":"CUST-1","sourceRef":"s"}]`
	twoParcel = `[{"parcel":"PCL-1","customer":"CUST-1","sourceRef":"s"},{"parcel":"PCL-2","customer":"CUST-1","sourceRef":"s"}]`
)

// 每张清关单轮到哪一步，由库里已有的事实定；一张单几批落在不同步上时取要人动手的那一步。
func TestEachCustomsCaseIsOnOneStep(t *testing.T) {
	views, fixture := newOperationsRecordViews(t)
	want := map[string]ports.CaseStep{}
	stage := func(ref string, step ports.CaseStep, members, parcels string) caseStage {
		want["CASE-"+ref] = step
		return newCaseStage(t, fixture, ref, members, parcels)
	}

	stage("NO-UNIT", ports.CaseDeclare, onePiece, oneParcel)
	stage("UNIT-ONLY", ports.CaseDeclare, onePiece, oneParcel).unit("", "")
	sent := stage("NOT-SENT", ports.CaseLodge, onePiece, oneParcel)
	sent.unit("", "")
	sent.version("", "V-NOT-SENT", true, "REGISTERED_PENDING_SEND")
	failed := stage("FAILED", ports.CaseReview, onePiece, oneParcel)
	failed.unit("", "")
	failed.version("", "V-FAILED", true, "FAILED")
	waiting := stage("WAITING", ports.CaseAwaitReceipt, onePiece, oneParcel)
	waiting.unit("", "")
	waiting.version("", "V-WAITING", true, "PENDING_CONFIRMATION")

	// 查验之后又受理了，就不再要人看；停在查验上的要人看。
	inspected := stage("INSPECTED", ports.CaseReview, onePiece, oneParcel)
	inspected.unit("", "")
	inspected.version("", "V-INSPECTED", true, "ACKNOWLEDGED")
	inspected.answer("V-INSPECTED", "INS-1", "BUSINESS_ACCEPTANCE", "已受理", "INSPECTED", "", 2, false, "")
	inspected.answer("V-INSPECTED", "INS-2", "PROCESS_DECISION", "查验", "INSPECTED", "", 3, false, "")
	passed := stage("PASSED", ports.CaseAwaitReceipt, onePiece, oneParcel)
	passed.unit("", "")
	passed.version("", "V-PASSED", true, "ACKNOWLEDGED")
	passed.answer("V-PASSED", "PAS-1", "PROCESS_DECISION", "查验", "PASSED", "", 2, false, "")
	passed.answer("V-PASSED", "PAS-2", "BUSINESS_ACCEPTANCE", "已受理", "PASSED", "", 3, false, "")

	// 两份放行对不上，双方都不算；来源更正掉带标记的那一份之后，另一份照算。
	torn := stage("TORN", ports.CaseReview, onePiece, oneParcel)
	torn.unit("", "")
	torn.version("", "V-TORN", true, "ACKNOWLEDGED")
	torn.answer("V-TORN", "TOR-1", "RELEASE_RESULT", "放行", "TORN", "FULL", 2, false, "")
	torn.answer("V-TORN", "TOR-2", "RELEASE_RESULT", "部分放行", "TORN", "PARTIAL", 3, true, "")
	settled := stage("SETTLED", ports.CaseClose, onePiece, oneParcel)
	settled.unit("", "")
	settled.version("", "V-SETTLED", true, "ACKNOWLEDGED")
	settled.answer("V-SETTLED", "SET-1", "RELEASE_RESULT", "放行", "SETTLED", "FULL", 2, false, "")
	settled.answer("V-SETTLED", "SET-2", "RELEASE_RESULT", "部分放行", "SETTLED", "PARTIAL", 3, true, "")
	settled.answer("V-SETTLED", "SET-3", "RELEASE_RESULT", "放行", "SETTLED", "FULL", 4, false, "SET-2")

	conditional := stage("CONDITIONAL", ports.CaseReview, onePiece, oneParcel)
	conditional.unit("", "")
	conditional.version("", "V-CONDITIONAL", true, "ACKNOWLEDGED")
	conditional.answer("V-CONDITIONAL", "CON-1", "RELEASE_RESULT", "附条件放行", "CONDITIONAL", "CONDITIONAL", 2, false, "")

	// 部分之后来了附条件，两份对不上；再来全部放行是往前走了，不与谁矛盾。
	forward := stage("FORWARD", ports.CaseClose, onePiece, oneParcel)
	forward.unit("", "")
	forward.version("", "V-FORWARD", true, "ACKNOWLEDGED")
	forward.answer("V-FORWARD", "FOR-1", "RELEASE_RESULT", "部分放行", "FORWARD", "PARTIAL", 2, false, "")
	forward.answer("V-FORWARD", "FOR-2", "RELEASE_RESULT", "附条件放行", "FORWARD", "CONDITIONAL", 3, true, "")
	forward.answer("V-FORWARD", "FOR-3", "RELEASE_RESULT", "放行", "FORWARD", "FULL", 4, false, "")

	// 甲乙两份受理对不上，来源把甲更正成与乙一样：不再有谁与乙矛盾。
	agreed := stage("AGREED", ports.CaseAwaitReceipt, onePiece, oneParcel)
	agreed.unit("", "")
	agreed.version("", "V-AGREED", true, "ACKNOWLEDGED")
	agreed.answer("V-AGREED", "AGR-1", "BUSINESS_ACCEPTANCE", "待补单", "AGREED", "", 2, false, "")
	agreed.answer("V-AGREED", "AGR-2", "BUSINESS_ACCEPTANCE", "已受理", "AGREED", "", 3, true, "")
	agreed.answer("V-AGREED", "AGR-3", "BUSINESS_ACCEPTANCE", "已受理", "AGREED", "", 4, false, "AGR-1")

	// 放行认范围：挂在甲那一版上、说的是乙的放行，算乙的。
	crossed := stage("CROSSED", ports.CaseLodge, onePiece, twoParcel)
	crossed.unit("-A", "")
	crossed.version("-A", "V-CROSSED-A", true, "REGISTERED_PENDING_SEND")
	other := crossed
	other.members = `["PCL-2"]`
	other.unit("-B", "")
	other.version("-B", "V-CROSSED-B", true, "ACKNOWLEDGED")
	crossed.answer("V-CROSSED-A", "CRO-1", "RELEASE_RESULT", "放行", "CROSSED-B", "FULL", 2, false, "")

	// 单上有一件没进任何一批：报了的那一批放行了，也还轮到申报。
	left := stage("LEFT-OUT", ports.CaseDeclare, onePiece, twoParcel)
	left.unit("", "")
	left.version("", "V-LEFT-OUT", true, "ACKNOWLEDGED")
	left.answer("V-LEFT-OUT", "LEF-1", "RELEASE_RESULT", "放行", "LEFT-OUT", "FULL", 2, false, "")

	// 提交了没递出去就撤销了就绪：这个批次再也递不出去，要换一个批次重报。
	lapsed := stage("LAPSED", ports.CaseDeclare, onePiece, oneParcel)
	lapsed.unit("", "")
	lapsed.version("", "V-LAPSED", true, "REGISTERED_PENDING_SEND")
	fixture.seed(t,
		`INSERT INTO customs_compliance.readiness_judgment (tenant_id, unit_id, basis_ref, judged_at, revoked_by, revoked_at)
		 VALUES ('SYN-TENANT-01', 'LAPSED', 'basis-1', $1, 'SYN-OPERATOR', $2)`, viewBaseAt, viewBaseAt.Add(time.Minute))

	// 退回以后重报：旧版上的处置不再要人看。
	again := stage("AGAIN", ports.CaseAwaitReceipt, onePiece, oneParcel)
	again.unit("", "")
	again.version("", "V-AGAIN-1", false, "ACKNOWLEDGED")
	again.answer("V-AGAIN-1", "AGA-1", "DISPOSITION_DECISION", "退单", "AGAIN", "", 2, false, "")
	again.version("", "V-AGAIN-2", true, "ACKNOWLEDGED")

	// 被替代的那一批不算；两批一个放行了、一个还没报，轮到报的那一批。
	replaced := stage("REPLACED", ports.CaseClose, onePiece, oneParcel)
	replaced.unit("-A", "")
	replaced.unit("-B", "REPLACED-A")
	replaced.version("-B", "V-REPLACED", true, "ACKNOWLEDGED")
	replaced.answer("V-REPLACED", "REP-1", "RELEASE_RESULT", "放行", "REPLACED-B", "FULL", 2, false, "")
	mixed := stage("MIXED", ports.CaseDeclare, onePiece, oneParcel)
	mixed.unit("-A", "")
	mixed.version("-A", "V-MIXED", true, "ACKNOWLEDGED")
	mixed.answer("V-MIXED", "MIX-1", "RELEASE_RESULT", "放行", "MIXED-A", "FULL", 2, false, "")
	mixed.unit("-B", "")

	closed := stage("CLOSED", ports.CaseClosed, onePiece, oneParcel)
	closed.unit("", "")
	fixture.seed(t,
		`INSERT INTO customs_compliance.case_closure (tenant_id, case_ref, cutoff_at, verified_at, decided_by, closed_at, items)
		 VALUES ('SYN-TENANT-01', 'CASE-CLOSED', $1, $1, 'ROLE-CLOSER', $1, '[{"obligation":"o"}]')`, viewBaseAt.Add(time.Hour))

	page, err := views.ListCustomsCases(t.Context(), recordTenant(t, "SYN-TENANT-01"), customerscope.All(), 50, firstPage(t, ports.CustomsCasePages))
	if err != nil {
		t.Fatal(err)
	}
	got, counts := map[string]ports.CaseStep{}, map[string]int64{}
	for _, record := range page.Rows {
		got[record.Case] = record.NextStep
		counts[string(record.NextStep)]++
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("各张的步：\n得 %v\n要 %v", got, want)
	}
	for _, facet := range page.Facets["nextStep"] {
		if facet.Count != counts[facet.Value] {
			t.Errorf("%s 的件数 = %d，要 %d", facet.Value, facet.Count, counts[facet.Value])
		}
	}

	review, err := views.ListCustomsCases(t.Context(), recordTenant(t, "SYN-TENANT-01"), customerscope.All(), 50,
		pageQuery(t, ports.CustomsCasePages, url.Values{"nextStep": {"REVIEW"}, "jurisdiction": {"CN"}, "procedure": {"proc-1"}}))
	if err != nil || review.Total != counts["REVIEW"] || int64(len(review.Rows)) != counts["REVIEW"] {
		t.Fatalf("按步收窄：%v，%d 行、总数 %d，要 %d", err, len(review.Rows), review.Total, counts["REVIEW"])
	}
	if len(review.Facets["nextStep"]) != len(ports.CaseSteps()) {
		t.Fatalf("分面要列全各步：%+v", review.Facets)
	}

	// 点名包裹与 q 一起给时命中哪一个都算。
	byParcel, err := views.ListCustomsCases(t.Context(), recordTenant(t, "SYN-TENANT-01"), customerscope.All(), 50,
		pageQuery(t, ports.CustomsCasePages, url.Values{"parcel": {"PCL-2"}, "q": {"CASE-TORN"}}))
	if err != nil || byParcel.Total != 3 {
		t.Fatalf("按包裹或单号找：%v，总数 %d，要 3（两张带那一件的，一张按号）", err, byParcel.Total)
	}

	// 最近动过的在前，翻页不丢不重。
	var walked []string
	values := url.Values{"sort": {"-lastMovedAt"}}
	for {
		part, err := views.ListCustomsCases(t.Context(), recordTenant(t, "SYN-TENANT-01"), customerscope.All(), 4, pageQuery(t, ports.CustomsCasePages, values))
		if err != nil {
			t.Fatal(err)
		}
		for index, record := range part.Rows {
			walked = append(walked, record.Case)
			if index > 0 && record.LastMovedAt.After(part.Rows[index-1].LastMovedAt) {
				t.Errorf("%s 排在更早的后面", record.Case)
			}
		}
		if part.Next == "" {
			break
		}
		values.Set("after", part.Next)
	}
	if len(walked) != len(want) || walked[0] != "CASE-CLOSED" {
		t.Fatalf("翻完 %d 张（要 %d），第一张 %v", len(walked), len(want), walked)
	}
}

// 一行带齐右栏要的：两道陈述（撤销了的也在）、当前那一版、各份海关结果的站位、关闭核对清单。
func TestACustomsCaseRowCarriesItsWholeCourse(t *testing.T) {
	views, fixture := newOperationsRecordViews(t)
	stage := newCaseStage(t, fixture, "ROW", onePiece, oneParcel)
	stage.unit("", "")
	fixture.seed(t, `INSERT INTO customs_compliance.readiness_judgment (tenant_id, unit_id, basis_ref, judged_at) VALUES ('SYN-TENANT-01', 'ROW', 'basis-1', $1)`, viewBaseAt)
	fixture.seed(t,
		`INSERT INTO customs_compliance.submission_authority (tenant_id, unit_id, authority_ref, granted_at, revoked_by, revoked_at)
		 VALUES ('SYN-TENANT-01', 'ROW', 'auth-1', $1, 'SYN-OPERATOR', $2)`, viewBaseAt, viewBaseAt.Add(2*time.Hour))
	stage.version("", "V-ROW-1", false, "ACKNOWLEDGED")
	stage.version("", "V-ROW-2", true, "ACKNOWLEDGED")
	stage.answer("V-ROW-1", "ROW-OLD", "BUSINESS_ACCEPTANCE", "已受理", "ROW", "", 2, false, "")
	stage.answer("V-ROW-2", "ROW-A", "RELEASE_RESULT", "放行", "ROW", "FULL", 3, false, "")
	stage.answer("V-ROW-2", "ROW-B", "RELEASE_RESULT", "放行", "ROW", "FULL", 4, false, "ROW-A")
	fixture.seed(t, `INSERT INTO customs_compliance.closure_obligation_catalog (tenant_id, case_ref, registered_at) VALUES ('SYN-TENANT-01', 'CASE-ROW', $1)`, viewBaseAt)
	fixture.seed(t,
		`INSERT INTO customs_compliance.closure_obligation_item (tenant_id, case_ref, obligation, scope, item_state, basis, applies_from)
		 VALUES ('SYN-TENANT-01', 'CASE-ROW', '申报', 'ROW', 'CONCLUDED', '放行通知', $1)`, viewBaseAt)

	rows, err := rowsOf(views.ListCustomsCases(t.Context(), recordTenant(t, "SYN-TENANT-01"), customerscope.All(), 10, firstPage(t, ports.CustomsCasePages)))
	if err != nil || len(rows) != 1 {
		t.Fatalf("上列：%v，%d 行", err, len(rows))
	}
	record, unit := rows[0], rows[0].Units[0]
	if record.NextStep != ports.CaseClose || !record.LastMovedAt.Equal(viewBaseAt.Add(2*time.Hour)) {
		t.Errorf("步 %s、最近动过 %s", record.NextStep, record.LastMovedAt)
	}
	if unit.Readiness == nil || unit.Readiness.Reference != "basis-1" || !unit.Readiness.RevokedAt.IsZero() ||
		unit.Authority == nil || unit.Authority.RevokedBy != "SYN-OPERATOR" {
		t.Errorf("两道陈述：%+v %+v", unit.Readiness, unit.Authority)
	}
	if unit.Versions != 2 || unit.Submission == nil || unit.Submission.Version != "V-ROW-2" || len(unit.Submission.Attempts) != 1 {
		t.Errorf("当前那一版：%d 版，%+v", unit.Versions, unit.Submission)
	}
	standings := map[string]ports.ResultStanding{}
	for _, result := range unit.Results {
		standings[result.Source] = result.Standing
	}
	wanted := map[string]ports.ResultStanding{"ROW-OLD": ports.ResultInForce, "ROW-A": ports.ResultSuperseded, "ROW-B": ports.ResultInForce}
	if !reflect.DeepEqual(standings, wanted) {
		t.Errorf("海关结果的站位：%v，要 %v", standings, wanted)
	}
	if record.Checklist == nil || len(record.Checklist.Items) != 1 || record.Checklist.Items[0].State != "CONCLUDED" {
		t.Errorf("关闭核对清单：%+v", record.Checklist)
	}
	if hidden, err := rowsOf(views.ListCustomsCases(t.Context(), recordTenant(t, "SYN-TENANT-02"), customerscope.All(), 10, firstPage(t, ports.CustomsCasePages))); err != nil || len(hidden) != 0 {
		t.Errorf("别的租户看见了 %d 张（%v）", len(hidden), err)
	}

	versions, err := rowsOf(views.ListSubmissionVersions(t.Context(), recordTenant(t, "SYN-TENANT-01"), customerscope.All(), 10,
		pageQuery(t, ports.SubmissionVersionPages, url.Values{"unit": {"ROW"}})))
	if err != nil || len(versions) != 2 {
		t.Errorf("按单元看历来各版：%v，%d 版", err, len(versions))
	}
}

// 海关回执按站位收窄并各有件数，行上认得出是哪张清关单。
func TestCustomsResultsAreListedByStanding(t *testing.T) {
	views, fixture := newOperationsRecordViews(t)
	stage := newCaseStage(t, fixture, "RES", onePiece, oneParcel)
	stage.unit("", "")
	stage.unit("-LATER", "")
	stage.version("", "V-RES", true, "ACKNOWLEDGED")
	stage.answer("V-RES", "RES-1", "BUSINESS_ACCEPTANCE", "已受理", "RES", "", 2, false, "")
	stage.answer("V-RES", "RES-2", "BUSINESS_ACCEPTANCE", "不予受理", "RES", "", 3, true, "")
	fixture.seed(t,
		`INSERT INTO customs_compliance.external_result (tenant_id, source_id, content_digest, unattributable, layer_conflict, raw_semantics, recorded_at)
		 VALUES ('SYN-TENANT-01', 'RES-LOST', 'dg', true, false, '不知道是谁的', $1)`, viewBaseAt)

	list := func(values url.Values) cataloguepage.Result[ports.ExternalResultViewRecord] {
		t.Helper()
		page, err := views.ListExternalResults(t.Context(), recordTenant(t, "SYN-TENANT-01"), customerscope.All(), "", 10, pageQuery(t, ports.ExternalResultPages, values))
		if err != nil {
			t.Fatal(err)
		}
		return page
	}
	torn := list(url.Values{"standing": {"CONFLICTING"}})
	if torn.Total != 2 || torn.Rows[0].Case != "CASE-RES" || torn.Rows[0].Unit != "RES" {
		t.Errorf("对不上的两份：总数 %d，%+v", torn.Total, torn.Rows)
	}
	lost := list(url.Values{"standing": {"UNATTRIBUTABLE"}})
	if lost.Total != 1 || lost.Rows[0].Case != "" {
		t.Errorf("归不上的：总数 %d，%+v", lost.Total, lost.Rows)
	}
	want := map[string]int64{"IN_FORCE": 0, "SUPERSEDED": 0, "CONFLICTING": 2, "UNATTRIBUTABLE": 1}
	for _, facet := range lost.Facets["standing"] {
		if facet.Count != want[facet.Value] {
			t.Errorf("%s 的件数 = %d，要 %d", facet.Value, facet.Count, want[facet.Value])
		}
	}
	if found := list(url.Values{"q": {"CASE-RES"}}); found.Total != 2 {
		t.Errorf("按清关单号找回执：%d 份，要 2", found.Total)
	}
	if found := list(url.Values{"q": {"不予受理"}}); found.Total != 1 || found.Rows[0].Source != "RES-2" {
		t.Errorf("按回执原文找：%d 份，要 1", found.Total)
	}
	cases, err := rowsOf(views.ListCustomsCases(t.Context(), recordTenant(t, "SYN-TENANT-01"), customerscope.All(), 10, pageQuery(t, ports.CustomsCasePages, url.Values{"q": {"RES-LATER"}})))
	if err != nil || len(cases) != 1 {
		t.Errorf("按报关批次找清关单：%v，%d 张", err, len(cases))
	}
}
