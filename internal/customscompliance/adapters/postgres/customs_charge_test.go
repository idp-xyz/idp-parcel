package postgres_test

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	adapter "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	"go.idp.xyz/idp-parcel/migrations"
)

// 本文件对真实 PostgreSQL 16 证由谁报关的陈述、报关收费发生项与最近一次判断三张表的往返、各自的库内门，以及两封引用式信封。

const (
	chargeTenant = "SYN-TENANT-01"
	chargeUnit   = "SYN-DU-CHG-1"
)

type customsChargeFixture struct {
	*viewFixture
	handlings *adapter.DeclarationHandlings
	charges   *adapter.CustomsCharges
	handoff   *adapter.OutboxCustomsChargeHandoff
}

// newCustomsChargeFixture 播一个两件成员的申报单元与它的一份全部放行。
func newCustomsChargeFixture(t *testing.T) *customsChargeFixture {
	t.Helper()
	view := newViewFixture(t)
	view.seed(t, `INSERT INTO customs_compliance.customs_case
		(tenant_id, jurisdiction_ref, direction, procedure_ref, obligation_ref, case_id, parcels, roles, established_at)
		VALUES ($1, 'CN', 'EXPORT', 'SYN-PROCEDURE', 'SYN-OBLIGATION', 'SYN-CASE-CHG',
		        '[{"parcel":"SYN-PARCEL-1","customer":"SYN-CUSTOMER","sourceRef":"SYN-SOURCE"}]', '[]', $2)`, chargeTenant, viewBaseAt)
	view.seed(t, `INSERT INTO customs_compliance.declaration_unit (tenant_id, unit_id, case_id, procedure_ref, members, formed_at)
		VALUES ($1, $2, 'SYN-CASE-CHG', 'SYN-PROCEDURE', '["SYN-PARCEL-1","SYN-PARCEL-2"]', $3)`, chargeTenant, chargeUnit, viewBaseAt)
	seedFullRelease(t, view, "SYN-REL-1", chargeUnit, viewBaseAt.Add(time.Hour))

	handlings, err := adapter.NewDeclarationHandlings(view.db)
	if err != nil {
		t.Fatal(err)
	}
	charges, err := adapter.NewCustomsCharges(view.db)
	if err != nil {
		t.Fatal(err)
	}
	store, err := outbox.NewStore(view.db)
	if err != nil {
		t.Fatal(err)
	}
	handoff, err := adapter.NewOutboxCustomsChargeHandoff(view.db, store, resultHandoffClock{at: viewBaseAt.Add(2 * time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	return &customsChargeFixture{viewFixture: view, handlings: handlings, charges: charges, handoff: handoff}
}

func seedFullRelease(t *testing.T, view *viewFixture, source, unit string, at time.Time) {
	t.Helper()
	view.seed(t, `INSERT INTO customs_compliance.external_result
		(tenant_id, source_id, content_digest, unattributable, layer_conflict, result, submission_version, recorded_at)
		VALUES ($1, $2, 'dg', false, false, jsonb_build_object('layer', 'RELEASE_RESULT', 'sourceId', $2::text, 'role', 'CUSTOMS',
			'rawSemantics', '放行', 'rule', 'r/v1', 'version', 'SUBV-1', 'attempt', 1, 'scope', $3::text,
			'occurredAt', $4::timestamptz, 'receivedAt', $4::timestamptz), 'SUBV-1', $4)`, chargeTenant, source, unit, at)
	view.seed(t, `INSERT INTO customs_compliance.release_outcome (tenant_id, source_id, kind, authority_ref, scope_ref, received_at)
		VALUES ($1, $2, 'FULL', 'CUSTOMS', $3, $4)`, chargeTenant, source, unit, at)
}

func (fixture *customsChargeFixture) inTx(t *testing.T, fn func(context.Context) error) {
	t.Helper()
	if err := fixture.db.Transactor().WithinTransaction(t.Context(), fn); err != nil {
		t.Fatalf("事务内写入：%v", err)
	}
}

func (fixture *customsChargeFixture) spec(t *testing.T, form domain.CustomsChargeForm) domain.CustomsChargeSpec {
	t.Helper()
	return domain.CustomsChargeSpec{
		TenantID: viewValue(t, domain.NewTenantID, chargeTenant), Unit: viewValue(t, domain.NewDeclarationUnitID, chargeUnit),
		Members: []domain.DeclaredParcelReference{
			viewValue(t, domain.NewDeclaredParcelReference, "SYN-PARCEL-1"), viewValue(t, domain.NewDeclaredParcelReference, "SYN-PARCEL-2"),
		},
		Release: "SYN-REL-1", OccurredAt: viewBaseAt.Add(time.Hour),
		Agreement: "SYN-BROKER/v1", Supplier: "SYN-PARTY-BROKER", LegalEntity: "SYN-LE-01", Form: form,
	}
}

// Covers: dox/contexts/customs-compliance.md「报关费」——由谁报关按序号追加，当前答最后一条；改写没有原因、委托没有协议、自己报带着
// 协议，库里也各拒一次；同一单元的锁在事务之外取不到。
func TestDeclarationHandlingsAppendAndAnswerTheLastOne(t *testing.T) {
	fixture := newCustomsChargeFixture(t)
	tenant, unit := viewValue(t, domain.NewTenantID, chargeTenant), viewValue(t, domain.NewDeclarationUnitID, chargeUnit)
	if _, stated, err := fixture.handlings.CurrentDeclarationHandling(t.Context(), tenant, unit); err != nil || stated {
		t.Fatalf("没写过应答没有：stated=%v err=%v", stated, err)
	}
	first, err := domain.StateDeclarationHandling(domain.DeclarationHandlingSpec{
		TenantID: tenant, Unit: unit, Kind: domain.EntrustedDeclarationHandling,
		Agreement: viewValue(t, domain.NewBrokerAgreementReference, "SYN-BROKER"), StatedBy: "OPERATOR/SYN-CLERK", StatedAt: viewBaseAt,
	})
	if err != nil {
		t.Fatal(err)
	}
	second, err := first.Restate(domain.DeclarationHandlingSpec{
		TenantID: tenant, Unit: unit, Kind: domain.OwnDeclarationHandling, Reason: "这一批改为自己报",
		StatedBy: "OPERATOR/SYN-CLERK-2", StatedAt: viewBaseAt.Add(time.Hour),
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, handling := range []domain.DeclarationHandling{first, second} {
		fixture.inTx(t, func(txCtx context.Context) error {
			if err := fixture.handlings.LockDeclarationUnit(txCtx, tenant, unit); err != nil {
				return err
			}
			return fixture.handlings.AppendDeclarationHandling(txCtx, handling)
		})
		current, stated, err := fixture.handlings.CurrentDeclarationHandling(t.Context(), tenant, unit)
		if err != nil || !stated || !reflect.DeepEqual(current, handling) {
			t.Fatalf("当前陈述 = %+v stated=%v err=%v\nwant %+v", current, stated, err, handling)
		}
	}
	if err := fixture.handlings.AppendDeclarationHandling(t.Context(), first); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务追加陈述 err = %v", err)
	}
	if err := fixture.handlings.LockDeclarationUnit(t.Context(), tenant, unit); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务取锁 err = %v", err)
	}
	const insert = `INSERT INTO customs_compliance.declaration_handling (tenant_id, unit_id, sequence, kind, agreement_ref, reason, stated_by, stated_at)
		VALUES ($1, $2, 3, $3, $4, $5, 'OPERATOR/SYN-CLERK', now())`
	fixture.rejects(t, "改写没有原因", insert, chargeTenant, chargeUnit, "OWN", nil, " ")
	fixture.rejects(t, "委托没有协议", insert, chargeTenant, chargeUnit, "ENTRUSTED", nil, "原因")
	fixture.rejects(t, "自己报带着协议", insert, chargeTenant, chargeUnit, "OWN", "SYN-BROKER", "原因")
	fixture.rejects(t, "集外的报关方式", insert, chargeTenant, chargeUnit, "BROKER", nil, "原因")
}

// Covers: dox/contexts/customs-compliance.md「报关费」——按报关批次收费长一条、载全部成员；失效与重新成立各是一版，链头只答最后
// 一版，各版按键都读得回；按包裹反查只答仍有效的那一版。
func TestCustomsChargeVersionsRoundTripAndOnlyTheHeadStands(t *testing.T) {
	fixture := newCustomsChargeFixture(t)
	spec := fixture.spec(t, domain.CustomsChargePerDeclaration)
	formed, err := domain.FormCustomsCharges(spec)
	if err != nil || len(formed) != 1 {
		t.Fatalf("按报关批次应成一条：%d err=%v", len(formed), err)
	}
	recorded := viewBaseAt.Add(2 * time.Hour)
	if err := fixture.charges.AppendCustomsCharge(t.Context(), formed[0], recorded); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务追加发生项 err = %v", err)
	}
	store := func(occurrence domain.CustomsChargeOccurrence) {
		t.Helper()
		fixture.inTx(t, func(txCtx context.Context) error {
			return fixture.charges.AppendCustomsCharge(txCtx, occurrence, recorded)
		})
	}
	heads := func() []domain.CustomsChargeOccurrence {
		t.Helper()
		answer, err := fixture.charges.ListCustomsChargeHeads(t.Context(), spec.TenantID, spec.Unit)
		if err != nil {
			t.Fatal(err)
		}
		return answer
	}
	carrying := func() []ports.CustomsChargeKey {
		t.Helper()
		answer, err := fixture.charges.ListCustomsChargesCarrying(t.Context(), spec.TenantID, spec.Members[1])
		if err != nil {
			t.Fatal(err)
		}
		return answer
	}
	store(formed[0])
	if got := heads(); len(got) != 1 || !reflect.DeepEqual(got[0], formed[0]) {
		t.Fatalf("首版读回 = %+v\nwant %+v", got, formed)
	}
	if got := carrying(); len(got) != 1 || got[0].Version != formed[0].Version() || got[0].Reference != formed[0].Reference() {
		t.Fatalf("按包裹反查 = %+v", got)
	}

	invalidated, err := formed[0].Invalidate("改为本公司自己报关", recorded)
	if err != nil {
		t.Fatal(err)
	}
	store(invalidated)
	if got := heads(); len(got) != 1 || !got[0].Invalidated() {
		t.Fatalf("失效后链头 = %+v", got)
	}
	if got := carrying(); len(got) != 0 {
		t.Fatalf("失效的一条不该再被包裹反查到：%+v", got)
	}

	spec.Agreement = "SYN-BROKER/v2"
	again, err := domain.FormCustomsCharges(spec)
	if err != nil {
		t.Fatal(err)
	}
	reestablished, err := invalidated.Reestablish(again[0], "按协议 SYN-BROKER/v2 重判", recorded)
	if err != nil {
		t.Fatal(err)
	}
	store(reestablished)
	if got := heads(); len(got) != 1 || !reflect.DeepEqual(got[0], reestablished) {
		t.Fatalf("重新成立后链头 = %+v\nwant %+v", got, reestablished)
	}
	if got := carrying(); len(got) != 1 || got[0].Version != reestablished.Version() {
		t.Fatalf("重新成立后按包裹反查 = %+v", got)
	}
	for _, version := range []domain.CustomsChargeOccurrence{formed[0], invalidated, reestablished} {
		found, has, err := fixture.charges.FindCustomsCharge(t.Context(),
			ports.CustomsChargeKey{TenantID: spec.TenantID, Reference: version.Reference(), Version: version.Version()})
		if err != nil || !has || !reflect.DeepEqual(found, version) {
			t.Fatalf("按键读回 %s = %+v has=%v err=%v\nwant %+v", version.Version(), found, has, err, version)
		}
	}
	if _, has, err := fixture.charges.FindCustomsCharge(t.Context(), ports.CustomsChargeKey{
		TenantID: viewValue(t, domain.NewTenantID, "SYN-TENANT-02"), Reference: formed[0].Reference(), Version: formed[0].Version(),
	}); err != nil || has {
		t.Fatalf("他租户不该读到：has=%v err=%v", has, err)
	}
}

// Covers: dox/contexts/customs-compliance.md「报关费」——最近一次判断一个单元一行，重判即改写；空的协议与放行读回仍是空。
func TestTheLastCustomsChargeJudgementIsOverwritten(t *testing.T) {
	fixture := newCustomsChargeFixture(t)
	tenant, unit := viewValue(t, domain.NewTenantID, chargeTenant), viewValue(t, domain.NewDeclarationUnitID, chargeUnit)
	if _, judged, err := fixture.charges.LastCustomsChargeJudgement(t.Context(), tenant, unit); err != nil || judged {
		t.Fatalf("没判过应答没有：judged=%v err=%v", judged, err)
	}
	for _, judgement := range []ports.CustomsChargeJudgement{
		{TenantID: tenant, Unit: unit, Standing: domain.CustomsChargeHandlerNotStated, Release: "SYN-REL-1", JudgedAt: viewBaseAt},
		{TenantID: tenant, Unit: unit, Standing: domain.CustomsChargeFormed, Agreement: "SYN-BROKER/v1", Release: "SYN-REL-1", JudgedAt: viewBaseAt.Add(time.Hour)},
		{TenantID: tenant, Unit: unit, Standing: domain.CustomsChargeOwnHandled, JudgedAt: viewBaseAt.Add(2 * time.Hour)},
	} {
		if err := fixture.charges.RecordCustomsChargeJudgement(t.Context(), judgement); !errors.Is(err, bentopg.ErrTransactionRequired) {
			t.Fatalf("无事务记判断 err = %v", err)
		}
		fixture.inTx(t, func(txCtx context.Context) error {
			return fixture.charges.RecordCustomsChargeJudgement(txCtx, judgement)
		})
		last, judged, err := fixture.charges.LastCustomsChargeJudgement(t.Context(), tenant, unit)
		if err != nil || !judged || !reflect.DeepEqual(last, judgement) {
			t.Fatalf("最近一次判断 = %+v judged=%v err=%v\nwant %+v", last, judged, err, judgement)
		}
	}
}

// Covers: dox/contexts/customs-compliance.md「报关费」——两封信只带引用、与业务行同一笔提交；同一版重交不多一封；判断换回原来那一句
// 是另一封，不被当成重发吞掉；没有事务拒。
func TestCustomsChargeEnvelopesCarryReferencesOnly(t *testing.T) {
	fixture := newCustomsChargeFixture(t)
	formed, err := domain.FormCustomsCharges(fixture.spec(t, domain.CustomsChargePerPiece))
	if err != nil || len(formed) != 2 {
		t.Fatalf("按件应成两条：%d err=%v", len(formed), err)
	}
	judgement := ports.CustomsChargeJudgement{
		TenantID: formed[0].TenantID(), Unit: formed[0].Unit(), Standing: domain.CustomsChargeFormed,
		Agreement: "SYN-BROKER/v1", Release: "SYN-REL-1", JudgedAt: viewBaseAt,
	}
	if err := fixture.handoff.HandOffCustomsCharge(t.Context(), formed[0]); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务交发生项 err = %v", err)
	}
	if err := fixture.handoff.HandOffCustomsChargeJudged(t.Context(), judgement); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务交判断 err = %v", err)
	}
	fixture.inTx(t, func(txCtx context.Context) error {
		for _, occurrence := range []domain.CustomsChargeOccurrence{formed[0], formed[1], formed[0]} {
			if err := fixture.handoff.HandOffCustomsCharge(txCtx, occurrence); err != nil {
				return err
			}
		}
		return fixture.handoff.HandOffCustomsChargeJudged(txCtx, judgement)
	})
	judgement.JudgedAt = viewBaseAt.Add(time.Hour)
	fixture.inTx(t, func(txCtx context.Context) error { return fixture.handoff.HandOffCustomsChargeJudged(txCtx, judgement) })

	rows, err := fixture.pool.Query(t.Context(), `SELECT event_type, payload::text FROM bento.outbox ORDER BY event_type`)
	if err != nil {
		t.Fatal(err)
	}
	counts := map[string]int{}
	bodies := ""
	for rows.Next() {
		var event, payload string
		if err := rows.Scan(&event, &payload); err != nil {
			t.Fatal(err)
		}
		counts[event]++
		bodies += payload
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if counts[adapter.CustomsChargeFormedEventType] != 2 || counts[adapter.CustomsChargeJudgedEventType] != 2 {
		t.Fatalf("信封 = %v，want 两条发生项各一封、两次判断各一封", counts)
	}
	for _, leaked := range []string{"SYN-BROKER", "SYN-PARTY-BROKER", "SYN-REL-1"} {
		if strings.Contains(bodies, leaked) {
			t.Fatalf("信封里带了 %s：%s", leaked, bodies)
		}
	}
}

// Covers: dox/contexts/customs-compliance.md「报关费」——案件读面上，每个申报单元各答由谁报关与最近一次判断；没写过、没判过的那一个
// 两格都没有，不编一句。
func TestTheCasesListSaysWhoHandlesEachUnitAndHowTheChargeStands(t *testing.T) {
	fixture := newCustomsChargeFixture(t)
	fixture.seed(t, `INSERT INTO customs_compliance.declaration_unit (tenant_id, unit_id, case_id, procedure_ref, members, formed_at)
		VALUES ($1, 'SYN-DU-CHG-2', 'SYN-CASE-CHG', 'SYN-PROCEDURE', '["SYN-PARCEL-3"]', $2)`, chargeTenant, viewBaseAt)
	tenant, unit := viewValue(t, domain.NewTenantID, chargeTenant), viewValue(t, domain.NewDeclarationUnitID, chargeUnit)
	handling, err := domain.StateDeclarationHandling(domain.DeclarationHandlingSpec{
		TenantID: tenant, Unit: unit, Kind: domain.EntrustedDeclarationHandling,
		Agreement: viewValue(t, domain.NewBrokerAgreementReference, "SYN-BROKER"), StatedBy: "OPERATOR/SYN-CLERK", StatedAt: viewBaseAt,
	})
	if err != nil {
		t.Fatal(err)
	}
	fixture.inTx(t, func(txCtx context.Context) error {
		if err := fixture.handlings.AppendDeclarationHandling(txCtx, handling); err != nil {
			return err
		}
		return fixture.charges.RecordCustomsChargeJudgement(txCtx, ports.CustomsChargeJudgement{
			TenantID: tenant, Unit: unit, Standing: domain.CustomsChargeNotConfigured, Agreement: "SYN-BROKER/v1", Release: "SYN-REL-1", JudgedAt: viewBaseAt,
		})
	})
	views, err := adapter.NewOperationsRecordViews(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	cases, err := rowsOf(views.ListCustomsCases(t.Context(), tenant, customerscope.All(), 10, firstPage(t, ports.CustomsCasePages)))
	if err != nil || len(cases) != 1 || len(cases[0].Units) != 2 {
		t.Fatalf("案件 = %+v err=%v", cases, err)
	}
	byUnit := map[string]ports.DeclarationUnitRecord{}
	for _, row := range cases[0].Units {
		byUnit[row.Unit] = row
	}
	stated := byUnit[chargeUnit]
	if stated.Handling == nil || stated.Handling.Kind != "ENTRUSTED" || stated.Handling.Agreement != "SYN-BROKER" ||
		stated.Handling.StatedBy != "OPERATOR/SYN-CLERK" || !stated.Handling.StatedAt.Equal(viewBaseAt) {
		t.Fatalf("由谁报关 = %+v", stated.Handling)
	}
	if stated.Charge == nil || stated.Charge.Standing != "CHARGE_NOT_DECLARED" || stated.Charge.Agreement != "SYN-BROKER/v1" || !stated.Charge.Released {
		t.Fatalf("报关费 = %+v", stated.Charge)
	}
	if silent := byUnit["SYN-DU-CHG-2"]; silent.Handling != nil || silent.Charge != nil {
		t.Fatalf("没写过没判过的单元 = %+v", silent)
	}
}

// Covers: 迁移 customs_compliance/0046 施加在已有放行的库上——已全部放行的申报单元各补一行「还没写由谁报关」并带上那份放行；部分放行的、
// 没放行的、放行被更正掉的不补。
func TestTheCustomsChargeMigrationAsksAboutUnitsAlreadyReleased(t *testing.T) {
	ctx := t.Context()
	conn, err := pgx.Connect(ctx, pgtest.FreshDatabase(t))
	if err != nil {
		t.Fatalf("连空库：%v", err)
	}
	defer conn.Close(context.WithoutCancel(ctx))
	if _, err := conn.Exec(ctx, `CREATE SCHEMA customs_compliance`); err != nil {
		t.Fatalf("建 schema：%v", err)
	}
	assets, err := migrations.CustomsCompliance()
	if err != nil {
		t.Fatalf("读迁移：%v", err)
	}
	const target = "0046_declaration_handling_and_customs_charge"
	var charge *migrations.Asset
	for index := range assets {
		if assets[index].Name == target {
			charge = &assets[index]
			break
		}
		if _, err := conn.Exec(ctx, assets[index].SQL); err != nil {
			t.Fatalf("施加 %s：%v", assets[index].Name, err)
		}
	}
	if charge == nil {
		t.Fatalf("没有找到迁移 %s", target)
	}
	if _, err := conn.Exec(ctx, `
		INSERT INTO customs_compliance.customs_case
			(tenant_id, jurisdiction_ref, direction, procedure_ref, obligation_ref, case_id, parcels, roles, established_at)
		VALUES ('SYN-TENANT-01', 'CN', 'EXPORT', 'SYN-PROCEDURE', 'SYN-OBLIGATION', 'SYN-CASE',
		        '[{"parcel":"SYN-PARCEL-1","customer":"SYN-CUSTOMER","sourceRef":"SYN-SOURCE"}]', '[]', now());
		INSERT INTO customs_compliance.declaration_unit (tenant_id, unit_id, case_id, procedure_ref, members, formed_at)
		SELECT 'SYN-TENANT-01', unit, 'SYN-CASE', 'SYN-PROCEDURE', '["SYN-PARCEL"]', now()
		  FROM unnest(ARRAY['SYN-DU-FULL', 'SYN-DU-PARTIAL', 'SYN-DU-WAITING', 'SYN-DU-CORRECTED']) AS unit;
		INSERT INTO customs_compliance.external_result
			(tenant_id, source_id, content_digest, unattributable, layer_conflict, result, submission_version, recorded_at)
		SELECT 'SYN-TENANT-01', source, 'dg', false, false,
		       jsonb_build_object('layer', 'RELEASE_RESULT', 'sourceId', source, 'scope', scope, 'occurredAt', '2026-12-01T00:00:00Z'), 'SUBV-1', now()
		  FROM (VALUES ('SYN-REL-FULL', 'SYN-DU-FULL'), ('SYN-REL-PARTIAL', 'SYN-DU-PARTIAL'), ('SYN-REL-WRONG', 'SYN-DU-CORRECTED')) AS seeded (source, scope);
		INSERT INTO customs_compliance.release_outcome (tenant_id, source_id, kind, authority_ref, scope_ref, received_at)
		VALUES ('SYN-TENANT-01', 'SYN-REL-FULL', 'FULL', 'CUSTOMS', 'SYN-DU-FULL', now()),
		       ('SYN-TENANT-01', 'SYN-REL-PARTIAL', 'PARTIAL', 'CUSTOMS', 'SYN-DU-PARTIAL', now()),
		       ('SYN-TENANT-01', 'SYN-REL-WRONG', 'FULL', 'CUSTOMS', 'SYN-DU-CORRECTED', now());
		INSERT INTO customs_compliance.external_result
			(tenant_id, source_id, content_digest, unattributable, layer_conflict, result, submission_version, recorded_at,
			 corrects_source_id, correction_in_force)
		VALUES ('SYN-TENANT-01', 'SYN-REL-CORRECTION', 'dg', false, false,
		        '{"layer":"RELEASE_RESULT","sourceId":"SYN-REL-CORRECTION","scope":"SYN-DU-CORRECTED","occurredAt":"2026-12-02T00:00:00Z"}',
		        'SUBV-1', now(), 'SYN-REL-WRONG', true)`); err != nil {
		t.Fatalf("落旧放行：%v", err)
	}
	if _, err := conn.Exec(ctx, charge.SQL); err != nil {
		t.Fatalf("施加 %s：%v", target, err)
	}
	rows, err := conn.Query(ctx, `SELECT unit_id || '|' || standing || '|' || coalesce(release_ref, '-')
		FROM customs_compliance.customs_charge_judgement ORDER BY unit_id`)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"SYN-DU-FULL|HANDLER_NOT_STATED|SYN-REL-FULL"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("补的判断 = %v\nwant %v", got, want)
	}
}
