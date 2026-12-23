package postgres_test

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// 「税费付款」那一道的三件真库往返（0019，票 sa-cc/06）：规则行写读、付款核对「当前版」读口、门禁记录
// 带读数各列。做法承 case_config_registry_test.go 头注：断言穿读口取回、写入一律进环境事务；新表与新列
// 的约束和 SQL 是新写的，先例的绿证不了它们，逐格钉。

func synGateKey(t *testing.T) (domain.TenantID, domain.DecisionScopeReference, domain.CustomsProcedureReference) {
	t.Helper()
	return viewValue(t, domain.NewTenantID, "tenant-a"),
		viewValue(t, domain.NewDecisionScopeReference, "SYN-UNIT-01"),
		viewValue(t, domain.NewCustomsProcedureReference, "SYN-PROC-IMPORT")
}

func registerSynGateCatalog(t *testing.T, fixture *viewFixture, registry *adapter.GateConditionRegistrations) {
	t.Helper()
	tenant, scope, boundary := synGateKey(t)
	if _, err := register(t, fixture, func(ctx context.Context) (ports.CaseConfigurationSaveOutcome, error) {
		return registry.RegisterGateCatalog(ctx, tenant, scope, domain.OutboundRelease, boundary, false, registryBaseAt)
	}); err != nil {
		t.Fatalf("登记门禁目录：%v", err)
	}
}

func synAcceptRule(t *testing.T) domain.DutyPaymentGateRule {
	t.Helper()
	rule, err := domain.AcceptDutyPaymentWhen(
		[]domain.DutyCoverage{domain.CoverageFull},
		[]domain.DutyDelta{domain.DeltaNone, domain.DeltaExcess},
		[]domain.DutyFactValidity{domain.FundsFactValid})
	if err != nil {
		t.Fatalf("构造接受集合规则：%v", err)
	}
	return rule
}

func registerDutyRule(t *testing.T, fixture *viewFixture, registry *adapter.GateConditionRegistrations, rule domain.DutyPaymentGateRule) (ports.CaseConfigurationSaveOutcome, error) {
	t.Helper()
	tenant, scope, boundary := synGateKey(t)
	return register(t, fixture, func(ctx context.Context) (ports.CaseConfigurationSaveOutcome, error) {
		return registry.RegisterDutyPaymentGateRule(ctx, tenant, scope, domain.OutboundRelease, boundary, rule)
	})
}

// Covers: 两形各自往返——接受集合逐格读回（去重排序后的形）、「不构成前置条件」读回为那一形；同键重登
// 交回`已登记`且不顶替；未登规则的目录读口答 found=false（门禁编排据以答「规则未配置」）。
func TestBothDutyPaymentGateRuleShapesRoundTripAndNeverReplace(t *testing.T) {
	registry, view, fixture := newGateRegistry(t)
	registerSynGateCatalog(t, fixture, registry)
	tenant, scope, boundary := synGateKey(t)

	if _, found, err := view.LoadDutyPaymentGateRule(t.Context(), tenant, scope, domain.OutboundRelease, boundary); err != nil || found {
		t.Fatalf("未登规则该 found=false：err=%v found=%v", err, found)
	}

	outcome, err := registerDutyRule(t, fixture, registry, synAcceptRule(t))
	if err != nil || outcome != ports.CaseConfigurationRegistered {
		t.Fatalf("首次登记：err=%v outcome=%v", err, outcome)
	}
	loaded, found, err := view.LoadDutyPaymentGateRule(t.Context(), tenant, scope, domain.OutboundRelease, boundary)
	if err != nil || !found || loaded.NotAPrecondition() {
		t.Fatalf("读不回接受集合规则：err=%v found=%v rule=%+v", err, found, loaded)
	}
	coverage, delta, validity := loaded.Accepts()
	if len(coverage) != 1 || coverage[0] != domain.CoverageFull ||
		len(delta) != 2 || delta[0] != domain.DeltaNone || delta[1] != domain.DeltaExcess ||
		len(validity) != 1 || validity[0] != domain.FundsFactValid {
		t.Fatalf("接受集合走样：%v %v %v", coverage, delta, validity)
	}

	outcome, err = registerDutyRule(t, fixture, registry, domain.DutyPaymentNotAPrecondition())
	if err != nil || outcome != ports.CaseConfigurationAlreadyRegistered {
		t.Fatalf("同键重登该交回`已登记`：err=%v outcome=%v", err, outcome)
	}
	loaded, _, err = view.LoadDutyPaymentGateRule(t.Context(), tenant, scope, domain.OutboundRelease, boundary)
	if err != nil || loaded.NotAPrecondition() {
		t.Fatalf("首版被顶替：err=%v rule=%+v", err, loaded)
	}

	otherBoundary := viewValue(t, domain.NewCustomsProcedureReference, "SYN-PROC-EXPORT")
	if _, err := register(t, fixture, func(ctx context.Context) (ports.CaseConfigurationSaveOutcome, error) {
		return registry.RegisterGateCatalog(ctx, tenant, scope, domain.OutboundRelease, otherBoundary, false, registryBaseAt)
	}); err != nil {
		t.Fatalf("登记第二个目录：%v", err)
	}
	if _, err := register(t, fixture, func(ctx context.Context) (ports.CaseConfigurationSaveOutcome, error) {
		return registry.RegisterDutyPaymentGateRule(ctx, tenant, scope, domain.OutboundRelease, otherBoundary, domain.DutyPaymentNotAPrecondition())
	}); err != nil {
		t.Fatalf("登记不构成前置条件：%v", err)
	}
	waived, found, err := view.LoadDutyPaymentGateRule(t.Context(), tenant, scope, domain.OutboundRelease, otherBoundary)
	if err != nil || !found || !waived.NotAPrecondition() {
		t.Fatalf("「不构成前置条件」没读回那一形：err=%v found=%v rule=%+v", err, found, waived)
	}
}

// Covers: 规则行挂在目录之下——目录不在场时写口交回 ErrConfigurationParentNotRegistered（与认定行同判据）；库内再守一遍领域不变量：`待确认`
// 进接受集合、两形互斥（不构成前置条件却带集合）、集外词的旁路写入被 CHECK 挡在门外。
func TestTheDutyPaymentGateRuleTableRejectsWhatTheDomainRejects(t *testing.T) {
	registry, _, fixture := newGateRegistry(t)

	if _, err := registerDutyRule(t, fixture, registry, synAcceptRule(t)); !errors.Is(err, ports.ErrConfigurationParentNotRegistered) {
		t.Fatalf("目录不在场的规则该交回未登记目录，得到 %v", err)
	}
	registerSynGateCatalog(t, fixture, registry)

	insert := `INSERT INTO customs_compliance.gate_condition_duty_payment_rule
		(tenant_id, scope_ref, action, boundary_ref, not_a_precondition, accept_coverage, accept_delta, accept_validity, registered_at)
		VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9)`
	fixture.rejects(t, "差额待确认登为接受", insert,
		"tenant-a", "SYN-UNIT-01", "OUTBOUND_RELEASE", "SYN-PROC-IMPORT", false,
		`["COVERED"]`, `["PENDING"]`, `["VALID"]`, registryBaseAt)
	fixture.rejects(t, "有效性冲突登为接受", insert,
		"tenant-a", "SYN-UNIT-01", "OUTBOUND_RELEASE", "SYN-PROC-IMPORT", false,
		`["COVERED"]`, `["NO_DELTA"]`, `["CONFLICTING"]`, registryBaseAt)
	fixture.rejects(t, "不构成前置条件却带集合", insert,
		"tenant-a", "SYN-UNIT-01", "OUTBOUND_RELEASE", "SYN-PROC-IMPORT", true,
		`["COVERED"]`, `[]`, `[]`, registryBaseAt)
	fixture.rejects(t, "接受集合为空", insert,
		"tenant-a", "SYN-UNIT-01", "OUTBOUND_RELEASE", "SYN-PROC-IMPORT", false,
		`[]`, `["NO_DELTA"]`, `["VALID"]`, registryBaseAt)
	fixture.rejects(t, "覆盖集外词", insert,
		"tenant-a", "SYN-UNIT-01", "OUTBOUND_RELEASE", "SYN-PROC-IMPORT", false,
		`["MAYBE"]`, `["NO_DELTA"]`, `["VALID"]`, registryBaseAt)
}

// dutyStandingDB 直接播付款协作事项、核定税费结果与核对，看清 LoadDutyPaymentStanding 读到的是库里的什么。时刻都以 at(n) 计。
type dutyStandingDB struct {
	t       *testing.T
	store   *adapter.DutyPaymentReconciliation
	fixture *viewFixture
}

func (db dutyStandingDB) at(n int) time.Time {
	return dutyRegistryBaseAt.Add(time.Duration(n) * time.Hour)
}

// collaboration 登一份付款事项；duty 空即明确整个范围无需付款。
func (db dutyStandingDB) collaboration(duty string, n int) {
	db.t.Helper()
	if duty == "" {
		db.waived("", n)
		return
	}
	db.told(duty, "ASSESSED_DUTY", "", n)
}

// waived 登一份无需付款；duty 非空即只说那一笔。
func (db dutyStandingDB) waived(duty string, n int) {
	db.t.Helper()
	db.told(duty, "EXPLICITLY_NOT_REQUIRED", "SYN-PROGRAM-01", n)
}

func (db dutyStandingDB) told(duty, kind, basis string, n int) {
	db.t.Helper()
	db.fixture.seed(db.t,
		`INSERT INTO customs_compliance.duty_payment_collaboration
			(tenant_id, scope_ref, duty_ref, kind, no_pay_basis, obligor_ref, requirement_ref, target_ref, formed_at)
		 VALUES ('tenant-a', 'SYN-UNIT-01', $1, $2, $3, 'SYN-OBLIGOR-01', 'SYN-REQUIREMENT-01', 'SYN-DESK-01', $4)`,
		duty, kind, basis, db.at(n))
}

// assessed 播一份核定税费结果；corrects 非空即生效的更正。
func (db dutyStandingDB) assessed(source, corrects string, n int) {
	db.t.Helper()
	var cited *string
	if corrects != "" {
		cited = &corrects
	}
	db.fixture.seed(db.t,
		`INSERT INTO customs_compliance.external_result
			(tenant_id, source_id, content_digest, unattributable, layer_conflict, result, submission_version, recorded_at,
			 corrects_source_id, correction_in_force)
		 VALUES ('tenant-a', $1, 'SYN-DIGEST', false, false,
		         jsonb_build_object('layer', 'ASSESSED_DUTY', 'sourceId', $1::text, 'role', 'CUSTOMS', 'rawSemantics', 'SYN', 'rule', 'SYN-RULE/v1',
		           'version', 'SYN-VERSION-01', 'attempt', 1, 'scope', 'SYN-UNIT-01', 'occurredAt', '2026-08-14T09:30:00Z', 'receivedAt', '2026-08-14T09:31:00Z'),
		         'SYN-VERSION-01', $2, $3::text, $3::text IS NOT NULL)`,
		source, db.at(n), cited)
}

func (db dutyStandingDB) verified(duty, digest, coverage string, n int) {
	db.t.Helper()
	db.fixture.seed(db.t,
		`INSERT INTO customs_compliance.duty_payment_verification
			(tenant_id, duty_ref, funds_ref, scope_ref, version_digest, funds_version, procedure_ref, coverage, delta, validity, basis, verified_at)
		 VALUES ('tenant-a', $1, 'SYN-FUNDS-01', 'SYN-UNIT-01', $2, 'SYN-FUNDS-01/v1', 'SYN-PROC-IMPORT', $3, 'NO_DELTA', 'VALID', 'SYN-BASIS', $4)`,
		duty, digest, coverage, db.at(n))
}

// expect 核对各笔「税费=当前核对的指纹」（没核对过写成空）与 NotRequired。
func (db dutyStandingDB) expect(label string, notRequired bool, want ...string) {
	db.t.Helper()
	tenant, scope, _ := synGateKey(db.t)
	standing, err := db.store.LoadDutyPaymentStanding(db.t.Context(), tenant, scope)
	if err != nil {
		db.t.Fatalf("%s：%v", label, err)
	}
	got := []string{}
	for _, duty := range standing.Duties {
		if duty.Verified != (duty.Current.Key.Digest != "") || (duty.Verified && duty.Current.Key.Duty != duty.Duty) {
			db.t.Fatalf("%s：一笔的核对对不上它自己：%+v", label, duty)
		}
		got = append(got, duty.Duty.String()+"="+duty.Current.Key.Digest)
	}
	if !slices.Equal(got, append([]string{}, want...)) || standing.NotRequired != notRequired {
		db.t.Fatalf("%s：得 %v 无需付款=%v，应为 %v 无需付款=%v", label, got, standing.NotRequired, want, notRequired)
	}
}

func newDutyStandingDB(t *testing.T) dutyStandingDB {
	t.Helper()
	store, fixture := newDutyReconciliation(t)
	seedFundsFact(t, fixture, "tenant-a", "SYN-FUNDS-01")
	return dutyStandingDB{t: t, store: store, fixture: fixture}
}

// Covers: 一个范围要付的税费逐笔答：每笔的当前一版＝核对时刻最新那版，不按到达顺序；没核对过的照列；别的范围的核对不串进来；
// 什么都没登过答空且不是无需付款；空范围是调用方编程错误。
func TestDutyPaymentStandingListsEachDutyWithItsLatestVerification(t *testing.T) {
	db := newDutyStandingDB(t)
	db.expect("什么都没登", false)
	if _, err := db.store.LoadDutyPaymentStanding(t.Context(), tenantA(t), domain.DecisionScopeReference{}); err == nil {
		t.Fatal("空范围被当成正常查询")
	}
	db.collaboration("SYN-DUTY-A", 0)
	db.collaboration("SYN-DUTY-B", 0)
	db.verified("SYN-DUTY-A", "SYN-LATER", "COVERED", 3)
	db.verified("SYN-DUTY-A", "SYN-EARLIER", "PARTIAL", 2)
	db.fixture.seed(t,
		`INSERT INTO customs_compliance.duty_payment_verification
			(tenant_id, duty_ref, funds_ref, scope_ref, version_digest, funds_version, procedure_ref, coverage, delta, validity, basis, verified_at)
		 VALUES ('tenant-a', 'SYN-DUTY-B', 'SYN-FUNDS-01', 'SYN-UNIT-02', 'SYN-ELSEWHERE', 'SYN-FUNDS-01/v1', 'SYN-PROC-IMPORT', 'COVERED', 'NO_DELTA', 'VALID', 'SYN-BASIS', $1)`,
		db.at(4))
	db.expect("两笔，一笔没核对过", false, "SYN-DUTY-A=SYN-LATER", "SYN-DUTY-B=")
}

// Covers: 监管更正过的税费换成更正后的那一份——旧那份的核对不算到新数头上，更正过几次换到最新；不生效的更正不换。
func TestACorrectedDutyIsOwedAtItsLatestCorrection(t *testing.T) {
	db := newDutyStandingDB(t)
	db.assessed("SYN-DUTY-A", "", 0)
	db.collaboration("SYN-DUTY-A", 1)
	db.verified("SYN-DUTY-A", "SYN-OLD", "COVERED", 2)
	db.expect("更正之前", false, "SYN-DUTY-A=SYN-OLD")
	db.assessed("SYN-DUTY-A2", "SYN-DUTY-A", 3)
	db.assessed("SYN-DUTY-A3", "SYN-DUTY-A2", 4)
	db.expect("更正两次之后要按新的再核对", false, "SYN-DUTY-A3=")
	db.collaboration("SYN-DUTY-A3", 5)
	db.verified("SYN-DUTY-A3", "SYN-NEW", "COVERED", 6)
	db.expect("新的那份核对过了", false, "SYN-DUTY-A3=SYN-NEW")
}

// Covers: 明确无需付款依据只管在它之前登下的各笔；之后又登下的、或之后监管又更正过来的，照样要付。
func TestANoPaymentBasisCoversOnlyWhatWasStatedBeforeIt(t *testing.T) {
	db := newDutyStandingDB(t)
	db.assessed("SYN-DUTY-A", "", 0)
	db.collaboration("SYN-DUTY-A", 1)
	db.collaboration("", 2)
	db.expect("登过无需付款", true)
	db.collaboration("SYN-DUTY-B", 3)
	db.expect("之后又登一笔", false, "SYN-DUTY-B=")
	db.verified("SYN-DUTY-B", "SYN-B", "COVERED", 4)
	db.assessed("SYN-DUTY-A2", "SYN-DUTY-A", 5)
	db.expect("之后监管又更正了头一笔", false, "SYN-DUTY-A2=", "SYN-DUTY-B=SYN-B")
}

// Covers: 只说其中一笔无需付款的，只免那一笔：别的几笔照旧要付，全免了才答无需付款；登过整批的之后，监管又核成零的那一笔也能单独免；
// 免过之后监管又更正过来的照样要付。
func TestANoPaymentBasisForOneDutyLeavesTheOthersOwed(t *testing.T) {
	db := newDutyStandingDB(t)
	db.assessed("SYN-DUTY-A", "", 0)
	db.collaboration("SYN-DUTY-A", 1)
	db.collaboration("SYN-DUTY-B", 1)
	db.verified("SYN-DUTY-B", "SYN-B", "PARTIAL", 2)
	db.waived("SYN-DUTY-A", 3)
	db.expect("免了一笔", false, "SYN-DUTY-B=SYN-B")
	db.waived("SYN-DUTY-B", 4)
	db.expect("两笔都免了", true)
	db.assessed("SYN-DUTY-A2", "SYN-DUTY-A", 5)
	db.expect("免过的那笔又被更正", false, "SYN-DUTY-A2=")
	db.waived("", 6)
	db.expect("整批免", true)
	db.collaboration("SYN-DUTY-C", 7)
	db.expect("整批免之后又登一笔", false, "SYN-DUTY-C=")
	db.waived("SYN-DUTY-C", 8)
	db.expect("后来那笔单独免", true)
}

// Covers: 监管核定到这个范围上、还没人登付款事项的税费也算要付；核定到别的范围上的不算。登过无需付款之后监管才核下来的照样要付。
func TestAnAssessedDutyNobodyHasTakenUpIsStillOwed(t *testing.T) {
	db := newDutyStandingDB(t)
	db.fixture.seed(t,
		`INSERT INTO customs_compliance.declaration_submission
			(tenant_id, unit_id, procedure_ref, version_id, content_digest, members, dossier_ref, roles_ref, readiness_basis, authority_ref, fixed_at, recorded_at, is_current)
		 VALUES ('tenant-a', 'SYN-UNIT-01', 'SYN-PROC-IMPORT', 'SYN-VERSION-01', 'SYN-DIGEST', '["SYN-PCL-01"]', 'SYN-DOSSIER', 'SYN-ROLES', 'SYN-READY', 'SYN-AUTHORITY', $1, $1, true),
		        ('tenant-a', 'SYN-UNIT-02', 'SYN-PROC-IMPORT', 'SYN-VERSION-02', 'SYN-DIGEST', '["SYN-PCL-02"]', 'SYN-DOSSIER', 'SYN-ROLES', 'SYN-READY', 'SYN-AUTHORITY', $1, $1, true)`,
		db.at(0))
	db.collaboration("SYN-DUTY-A", 1)
	db.verified("SYN-DUTY-A", "SYN-PAID", "COVERED", 2)
	db.assessed("SYN-DUTY-B", "", 3)
	db.fixture.seed(t,
		`INSERT INTO customs_compliance.external_result
			(tenant_id, source_id, content_digest, unattributable, layer_conflict, result, submission_version, recorded_at)
		 SELECT tenant_id, 'SYN-DUTY-ELSEWHERE', content_digest, false, false, jsonb_set(result, '{scope}', '"SYN-UNIT-02"'), 'SYN-VERSION-02', recorded_at
		   FROM customs_compliance.external_result WHERE source_id = 'SYN-DUTY-B'`)
	db.expect("付清一笔，另一笔没人认", false, "SYN-DUTY-A=SYN-PAID", "SYN-DUTY-B=")
	db.collaboration("", 4)
	db.expect("登过无需付款", true)
	db.assessed("SYN-DUTY-C", "", 5)
	db.expect("之后监管又核了一笔", false, "SYN-DUTY-C=")
}

func synGateWithReading(t *testing.T, version string) (domain.ReleaseGateVerification, ports.GateVerificationKey) {
	t.Helper()
	tenant, scope, boundary := synGateKey(t)
	findings := []domain.PreconditionFinding{
		{Precondition: viewValue(t, domain.NewPreconditionReference, "RESTRICTION/released"), State: domain.PreconditionMet},
		{Precondition: domain.DutyPaymentPrecondition, State: domain.PreconditionMet},
	}
	preconditions := []domain.PreconditionReference{findings[0].Precondition, findings[1].Precondition}
	gate, err := domain.VerifyReleaseGate(scope, domain.OutboundRelease, boundary, preconditions, domain.GateMet, registryBaseAt)
	if err != nil {
		t.Fatalf("构造门禁核对：%v", err)
	}
	reading := domain.DutyPaymentGateReading{
		State:    domain.PreconditionMet,
		Coverage: domain.CoverageFull,
		Delta:    domain.DeltaExcess,
		Validity: domain.FundsFactValid,
		Verification: domain.DutyVerificationReference{
			Duty:    viewValue(t, domain.NewAssessedDutyReference, "SYN-DUTY-01/v1"),
			Funds:   viewValue(t, domain.NewExternalFundsFactReference, "SYN-FUNDS-01"),
			Version: version,
		},
	}
	gate, err = gate.WithDutyPayment(reading)
	if err != nil {
		t.Fatalf("挂读数：%v", err)
	}
	return gate, ports.GateVerificationKey{
		TenantID: tenant, Scope: scope, Action: domain.OutboundRelease, Boundary: boundary,
		Digest: ports.GateVersionDigest(findings, reading, true, domain.WeightDiscrepancyGateReading{}, false),
	}
}

// Covers: 票 sa-cc/06 判据 3「门禁记录往返带引用列」——读数各列（判断、三态原值、税费引用、资金事实引用、
// 版本指纹）逐格如实读回；核对换版指纹变即另一行（引用指向新版，旧版原样在册）；没挂读数的版本各列
// 皆空、读口答「无」。
func TestAGateVerificationRoundTripsItsDutyPaymentReadingByReference(t *testing.T) {
	fixture := newCRGFixture(t)
	ctx := t.Context()

	gate, key := synGateWithReading(t, "SYN-DIGEST-V1")
	fixture.inTx(t, ctx, func(txCtx context.Context) error {
		_, err := fixture.gates.Save(txCtx, key, gate)
		return err
	})
	found, exists, err := fixture.gates.FindByKey(ctx, key)
	if err != nil || !exists {
		t.Fatalf("读回门禁核对：%v exists=%v", err, exists)
	}
	reading, has := found.DutyPayment()
	want, _ := gate.DutyPayment()
	if !has || reading != want || found.Conclusion() != domain.GateMet || len(found.Preconditions()) != 2 {
		t.Fatalf("读数没原样读回：has=%v got=%+v want=%+v", has, reading, want)
	}

	rebased, rebasedKey := synGateWithReading(t, "SYN-DIGEST-V2")
	if rebasedKey == key {
		t.Fatal("核对换版没有换门禁指纹")
	}
	var saved ports.GateVerificationSaveOutcome
	fixture.inTx(t, ctx, func(txCtx context.Context) error {
		outcome, err := fixture.gates.Save(txCtx, rebasedKey, rebased)
		saved = outcome
		return err
	})
	if saved != ports.GateVerificationSaved {
		t.Fatalf("指向新核对版的门禁该另成一行：%v", saved)
	}
	first, _, err := fixture.gates.FindByKey(ctx, key)
	if err != nil {
		t.Fatalf("读回首版：%v", err)
	}
	if firstReading, _ := first.DutyPayment(); firstReading.Verification.Version != "SYN-DIGEST-V1" {
		t.Fatalf("首版引用被改写：%+v", firstReading)
	}

	plainFindings := []domain.PreconditionFinding{
		{Precondition: viewValue(t, domain.NewPreconditionReference, "RESTRICTION/released"), State: domain.PreconditionMet},
	}
	tenant, scope, boundary := synGateKey(t)
	plain, err := domain.VerifyReleaseGate(scope, domain.OutboundRelease, boundary,
		[]domain.PreconditionReference{plainFindings[0].Precondition}, domain.GateMet, registryBaseAt)
	if err != nil {
		t.Fatalf("构造无读数门禁：%v", err)
	}
	plainKey := ports.GateVerificationKey{
		TenantID: tenant, Scope: scope, Action: domain.OutboundRelease, Boundary: boundary,
		Digest: ports.GateVersionDigest(plainFindings, domain.DutyPaymentGateReading{}, false, domain.WeightDiscrepancyGateReading{}, false),
	}
	if plainKey.Digest != ports.FindingsDigest(plainFindings) {
		t.Fatal("没挂读数时门禁指纹该与逐项判断指纹逐字节相同——旧行照旧能撞上")
	}
	fixture.inTx(t, ctx, func(txCtx context.Context) error {
		_, err := fixture.gates.Save(txCtx, plainKey, plain)
		return err
	})
	loadedPlain, _, err := fixture.gates.FindByKey(ctx, plainKey)
	if err != nil {
		t.Fatalf("读回无读数门禁：%v", err)
	}
	if _, has := loadedPlain.DutyPayment(); has {
		t.Fatal("没挂读数的版本读出了读数")
	}
}

// Covers: 库内再守一遍——读数各列同生同灭（只填一半拒）、`待确认` / `冲突` 进不了门禁记录（那一格是未决、
// 不入册）。
func TestTheGateVerificationTableRejectsHalfReadingsAndPendingAxes(t *testing.T) {
	fixture := newCRGFixture(t)
	insert := `INSERT INTO customs_compliance.gate_verification
		(tenant_id, scope_ref, action, boundary_ref, findings_digest, preconditions, conclusion, verified_at,
		 duty_state, duty_coverage, duty_delta, duty_validity, duty_ref, funds_ref, duty_version_digest)
		VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14, $15)`
	base := []any{"tenant-a", "SYN-UNIT-X", "OUTBOUND_RELEASE", "SYN-PROC-IMPORT", "digest-x", `["DUTY_PAYMENT"]`, "MET", registryBaseAt}

	if _, err := fixture.pool.Exec(t.Context(), insert, append(append([]any{}, base...),
		"MET", nil, nil, nil, nil, nil, nil)...); err == nil {
		t.Fatal("库接受了只填一半的读数")
	}
	if _, err := fixture.pool.Exec(t.Context(), insert, append(append([]any{}, base...),
		"MET", "COVERED", "PENDING", "VALID", "SYN-DUTY-01/v1", "SYN-FUNDS-01", "digest-v1")...); err == nil {
		t.Fatal("库接受了差额`待确认`的读数")
	}
	if _, err := fixture.pool.Exec(t.Context(), insert, append(append([]any{}, base...),
		"MET", "COVERED", "NO_DELTA", "CONFLICTING", "SYN-DUTY-01/v1", "SYN-FUNDS-01", "digest-v1")...); err == nil {
		t.Fatal("库接受了有效性`冲突`的读数")
	}
}

// Covers: 目录上列带规则一格——登了规则的目录行 DutyPaymentRule 非空且与登记同形，未登的为 nil（如实透出
// 空位，不替它填）。
func TestTheGateCatalogueListsTheDutyPaymentRuleBesideFindings(t *testing.T) {
	registry, _, fixture := newGateRegistry(t)
	registerSynGateCatalog(t, fixture, registry)
	tenant, scope, _ := synGateKey(t)
	otherBoundary := viewValue(t, domain.NewCustomsProcedureReference, "SYN-PROC-EXPORT")
	if _, err := register(t, fixture, func(ctx context.Context) (ports.CaseConfigurationSaveOutcome, error) {
		return registry.RegisterGateCatalog(ctx, tenant, scope, domain.OutboundRelease, otherBoundary, false, registryBaseAt)
	}); err != nil {
		t.Fatalf("登记第二个目录：%v", err)
	}
	if _, err := registerDutyRule(t, fixture, registry, synAcceptRule(t)); err != nil {
		t.Fatalf("登记规则：%v", err)
	}
	catalogue, err := adapter.NewGateConditionCatalogue(fixture.db)
	if err != nil {
		t.Fatalf("构造目录读口：%v", err)
	}

	entries, err := rowsOf(catalogue.ListGateConditions(t.Context(), tenant, customerscope.All(), 10, firstPage(t, ports.GateConditionPages)))
	if err != nil || len(entries) != 2 {
		t.Fatalf("上列：err=%v entries=%d", err, len(entries))
	}
	byBoundary := map[string]*domain.DutyPaymentGateRule{}
	for _, entry := range entries {
		byBoundary[entry.Boundary.String()] = entry.DutyPaymentRule
	}
	if byBoundary["SYN-PROC-EXPORT"] != nil {
		t.Fatal("未登规则的目录行凭空带了规则")
	}
	listed := byBoundary["SYN-PROC-IMPORT"]
	if listed == nil || listed.NotAPrecondition() {
		t.Fatalf("登了规则的目录行没带回规则：%+v", listed)
	}
	if _, delta, _ := listed.Accepts(); len(delta) != 2 {
		t.Fatalf("上列的规则走样：%v", delta)
	}
}

// Covers: 规则写口在无事务上下文一律被 RequireExecutor 拒绝（ErrTransactionRequired）——判据同包
// transaction_guard_test.go 那族，随适配器逐个成立。
func TestDutyPaymentGateRuleWritesRefuseToRunOutsideATransaction(t *testing.T) {
	registry, _, _ := newGateRegistry(t)
	tenant, scope, boundary := synGateKey(t)

	if _, err := registry.RegisterDutyPaymentGateRule(t.Context(), tenant, scope, domain.OutboundRelease, boundary,
		synAcceptRule(t)); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登记规则应返回 ErrTransactionRequired，实得：%v", err)
	}
}
