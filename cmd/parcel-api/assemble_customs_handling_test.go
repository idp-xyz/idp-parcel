package main

import (
	"net/http"
	"testing"
	"time"
)

const customsHandlingFace = "/customs-declaration-handlings"

// submitCustomsDeclaration 经生产端点把演示那件包裹建案、确认授权、固定一版提交，交回时申报单元在册。
func submitCustomsDeclaration(t *testing.T, fixture *customsDecisionFixture) {
	t.Helper()
	saveAcceptedLabelChannelRequest(t, fixture.db)
	fixture.registerCaseRequirement(t)
	fixture.registerReadiness(t, customsDecisionUnit)
	status, established := fixture.post(t, "/customs-cases", customsCaseOfficer, customsCaseBody)
	caseID, _ := established["caseId"].(string)
	if status != http.StatusCreated || caseID == "" {
		t.Fatalf("建案：%d %v", status, established)
	}
	if status, answer := fixture.post(t, "/customs-submission-authorizations", customsApprover, `{"unitId":"`+customsDecisionUnit+`"}`); status != http.StatusCreated {
		t.Fatalf("授权确认：%d %v", status, answer)
	}
	if status, answer := fixture.post(t, "/customs-declaration-submissions", customsSubmitter, customsSubmissionBody(caseID)); status != http.StatusCreated {
		t.Fatalf("提交执行：%d %v", status, answer)
	}
}

// Covers: dox/contexts/customs-compliance.md「报关费」——由谁报关这一口凭申报提交那一种授予开。写下委托哪一家，没放行时答「还没放行」；
// 同一句话再说一遍不另落一条，但照样重判；改写不给原因不受理、不写；放行了而那份协议没有在用的版本，答得出是协议那一格。没有的报关
// 批次、自己报带着协议也不受理。
func TestWhoHandlesADeclarationIsStatedThroughTheProductionFace(t *testing.T) {
	fixture := newCustomsDecisionFixture(t)
	submitCustomsDeclaration(t, fixture)
	state := func(handling, agreement, reason string) (int, map[string]any) {
		t.Helper()
		return fixture.post(t, customsHandlingFace, customsSubmitter, `{"unitId":"`+customsDecisionUnit+`","handling":"`+handling+
			`","agreement":"`+agreement+`","reason":"`+reason+`"}`)
	}
	expect := func(what string, wantStatus int, wantOutcome, wantStanding string, status int, answer map[string]any) {
		t.Helper()
		charge, _ := answer["charge"].(map[string]any)
		standing, _ := charge["standing"].(string)
		if status != wantStatus || answer["outcome"] != wantOutcome || standing != wantStanding {
			t.Fatalf("%s = %d %v，want %d %s %s", what, status, answer, wantStatus, wantOutcome, wantStanding)
		}
	}
	status, answer := state("ENTRUSTED", "SYN-BROKER-01", "")
	expect("第一次写下", http.StatusCreated, "HANDLING_STATED", "AWAITING_RELEASE", status, answer)
	status, answer = state("ENTRUSTED", "SYN-BROKER-01", "")
	expect("同一句话再说", http.StatusOK, "HANDLING_UNCHANGED", "AWAITING_RELEASE", status, answer)
	status, answer = state("OWN", "", "")
	expect("改写不给原因", http.StatusOK, "HANDLING_NOT_ACCEPTED", "", status, answer)
	if answer["field"] != "reason" {
		t.Fatalf("没指出是原因那一格：%v", answer)
	}
	status, answer = state("OWN", "SYN-BROKER-01", "SYN-REASON")
	expect("自己报带着协议", http.StatusOK, "HANDLING_NOT_ACCEPTED", "", status, answer)
	status, answer = fixture.post(t, customsHandlingFace, customsSubmitter, `{"unitId":"SYN-UNIT-MISSING","handling":"OWN"}`)
	expect("没有的报关批次", http.StatusOK, "HANDLING_NOT_ACCEPTED", "", status, answer)
	if n := fixture.count(t, `SELECT count(*) FROM customs_compliance.declaration_handling WHERE tenant_id = $1`, customsDecisionTenant); n != 1 {
		t.Fatalf("在册陈述 = %d，want 1", n)
	}

	released := time.Now().UTC().Add(-time.Minute)
	for _, statement := range []string{
		`INSERT INTO customs_compliance.external_result
			(tenant_id, source_id, content_digest, unattributable, layer_conflict, result, submission_version, recorded_at)
		 VALUES ($1, 'SYN-REL-PSB18', 'dg', false, false, jsonb_build_object('layer', 'RELEASE_RESULT', 'sourceId', 'SYN-REL-PSB18', 'role', 'CUSTOMS',
			'rawSemantics', 'released', 'rule', 'r/v1', 'version', 'SUBV-1', 'attempt', 1, 'scope', $2::text, 'occurredAt', $3::timestamptz,
			'receivedAt', $3::timestamptz), 'SUBV-1', $3)`,
		`INSERT INTO customs_compliance.release_outcome (tenant_id, source_id, kind, authority_ref, scope_ref, received_at)
		 VALUES ($1, 'SYN-REL-PSB18', 'FULL', 'CUSTOMS', $2, $3)`,
	} {
		if _, err := fixture.pool.Exec(t.Context(), statement, customsDecisionTenant, customsDecisionUnit, released); err != nil {
			t.Fatalf("播放行：%v", err)
		}
	}
	status, answer = state("ENTRUSTED", "SYN-BROKER-01", "")
	expect("放行之后再判一次", http.StatusOK, "HANDLING_UNCHANGED", "AGREEMENT_NOT_IN_FORCE", status, answer)
	status, answer = state("OWN", "", "SYN-REASON-OWN")
	expect("改成自己报", http.StatusCreated, "HANDLING_STATED", "OWN_HANDLED", status, answer)
	if n := fixture.count(t, `SELECT count(*) FROM customs_compliance.customs_charge_occurrence WHERE tenant_id = $1`, customsDecisionTenant); n != 0 {
		t.Fatalf("没有协议可依却记了 %d 条报关费", n)
	}
}
