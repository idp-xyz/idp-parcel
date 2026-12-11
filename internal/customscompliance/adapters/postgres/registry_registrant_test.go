package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	adapter "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// 节点关务区域与两条门禁规则的登记人（迁移 0044）在真库上走一遍（隔离合成 S）：在线口经登记用例带着登记人写进去，读口原样
// 读回；不带登记人的写（受控命令那一路）落 NULL、读回空串；0044 之前登的行连登记时刻也没有，读回零值；同键重放不改写原行的
// 登记人；空串登记人进不了库。

const synRegistrant = "https://id.syn.example/dex#SYN-OPERATOR-01"

func TestNodeCustomsZoneRegistrantIsWrittenOnlineAndReadBackNullOtherwise(t *testing.T) {
	fixture := newViewFixture(t)
	registry := built(adapter.NewNodeCustomsZoneRegistrations(fixture.db))(t)
	view := built(adapter.NewNodeCustomsZonePointView(fixture.db))(t)
	handler := application.NewRegisterNodeCustomsZoneHandler(application.RegisterNodeCustomsZoneDeps{Registry: registry, View: view})
	tenant := viewValue(t, domain.NewTenantID, "SYN-TENANT-01")
	cn := viewValue(t, domain.NewCustomsZoneReference, "SYN-ZONE-CN")
	january := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

	registerOnline := func(node, registrant string) application.CaseConfigurationOutcome {
		t.Helper()
		var outcome application.CaseConfigurationOutcome
		err := fixture.db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
			var handleErr error
			outcome, handleErr = handler.Handle(txCtx, application.RegisterNodeCustomsZoneCommand{
				TenantID: tenant, Node: viewValue(t, domain.NewNetworkNodeReference, node), Zone: cn, AppliesFrom: january,
				RegisteredBy: registrant,
			})
			return handleErr
		})
		if err != nil {
			t.Fatalf("登区域：%v", err)
		}
		return outcome
	}
	if got := registerOnline("SYN-NODE-01", synRegistrant); got != application.ConfigurationRegistered {
		t.Fatalf("在线登记 = %s", got)
	}
	// 换一个登记人重放同一版：答已存在，原行的登记人不变。
	if got := registerOnline("SYN-NODE-01", "https://id.syn.example/dex#SYN-OPERATOR-02"); got != application.ConfigurationExisting {
		t.Fatalf("重放 = %s", got)
	}
	if got := registerOnline("SYN-NODE-02", ""); got != application.ConfigurationRegistered {
		t.Fatalf("不带登记人的登记 = %s", got)
	}
	fixture.seed(t,
		`INSERT INTO customs_compliance.node_customs_zone (tenant_id, node_ref, applies_from, zone_ref) VALUES ($1, 'SYN-NODE-03', $2, 'SYN-ZONE-CN')`,
		tenant.String(), january)
	fixture.rejects(t, "空串登记人", `INSERT INTO customs_compliance.node_customs_zone
		(tenant_id, node_ref, applies_from, zone_ref, registered_by) VALUES ($1, 'SYN-NODE-04', $2, 'SYN-ZONE-CN', ' ')`,
		tenant.String(), january)

	entries, err := rowsOf(built(adapter.NewPortsPathsCatalogue(fixture.db))(t).ListNodeCustomsZones(t.Context(), tenant, 10, firstPage(t, ports.NodeCustomsZonePages)))
	if err != nil || len(entries) != 3 {
		t.Fatalf("上列：err=%v entries=%+v", err, entries)
	}
	online, offline, old := entries[0], entries[1], entries[2]
	if online.Node.String() != "SYN-NODE-01" || online.Zone.String() != "SYN-ZONE-CN" || !online.AppliesFrom.Equal(january) ||
		online.RegisteredBy != synRegistrant || online.RegisteredAt.IsZero() {
		t.Fatalf("在线登的那一版走样：%+v", online)
	}
	if offline.RegisteredBy != "" || offline.RegisteredAt.IsZero() {
		t.Fatalf("不带登记人的那一版该有登记时刻、没有登记人：%+v", offline)
	}
	if old.RegisteredBy != "" || !old.RegisteredAt.IsZero() {
		t.Fatalf("0044 之前登的那一版两格都该是零值：%+v", old)
	}
	if others, err := rowsOf(built(adapter.NewPortsPathsCatalogue(fixture.db))(t).ListNodeCustomsZones(t.Context(),
		viewValue(t, domain.NewTenantID, "SYN-TENANT-02"), 10, firstPage(t, ports.NodeCustomsZonePages))); err != nil || len(others) != 0 {
		t.Fatalf("别的租户读到了本租户的区域：err=%v entries=%+v", err, others)
	}
}

func TestGateRuleRegistrantIsWrittenOnlineAndReadBackNullOtherwise(t *testing.T) {
	registry, view, fixture := newGateRegistry(t)
	registerSynGateCatalog(t, fixture, registry)
	tenant, scope, boundary := synGateKey(t)
	handler := application.NewRegisterCaseConfigurationHandler(application.RegisterCaseConfigurationDeps{
		DutyRules: registry, DutyRuleView: view, WeightRules: registry, WeightRuleView: view,
	})

	var dutyOutcome application.CaseConfigurationOutcome
	if err := fixture.db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		var handleErr error
		dutyOutcome, handleErr = handler.RegisterDutyPaymentGateRule(txCtx, application.RegisterDutyPaymentGateRuleCommand{
			TenantID: tenant, Scope: scope, Action: domain.OutboundRelease, Boundary: boundary,
			NotAPrecondition: true, RegisteredBy: synRegistrant,
		})
		return handleErr
	}); err != nil || dutyOutcome != application.ConfigurationRegistered {
		t.Fatalf("在线登税费付款规则 = %s / %v", dutyOutcome, err)
	}
	// 毛重差异那一条走不带登记人的写（受控命令那一路）。
	if _, err := registerWeightRule(t, fixture, registry, weightTolerance(t, "0.50", "KG")); err != nil {
		t.Fatalf("登毛重差异规则：%v", err)
	}
	fixture.rejects(t, "空串登记人", `UPDATE customs_compliance.gate_condition_weight_discrepancy_rule SET registered_by = '' WHERE tenant_id = $1`,
		tenant.String())

	catalogue := built(adapter.NewGateRuleCatalogue(fixture.db))(t)
	duty, err := rowsOf(catalogue.ListDutyPaymentGateRules(t.Context(), tenant, 10, firstPage(t, ports.DutyPaymentGateRulePages)))
	if err != nil || len(duty) != 1 {
		t.Fatalf("上列税费付款规则：err=%v entries=%+v", err, duty)
	}
	if duty[0].Scope != scope || duty[0].Action != domain.OutboundRelease || duty[0].Boundary != boundary ||
		!duty[0].Rule.NotAPrecondition() || duty[0].RegisteredBy != synRegistrant || duty[0].RegisteredAt.IsZero() {
		t.Fatalf("税费付款规则走样：%+v", duty[0])
	}
	weight, err := rowsOf(catalogue.ListWeightDiscrepancyGateRules(t.Context(), tenant, 10, firstPage(t, ports.WeightDiscrepancyGateRulePages)))
	if err != nil || len(weight) != 1 {
		t.Fatalf("上列毛重差异规则：err=%v entries=%+v", err, weight)
	}
	delta, unit, ok := weight[0].Rule.MaxDelta()
	if !ok || delta != "0.5" || unit != "KG" || weight[0].RegisteredBy != "" {
		t.Fatalf("毛重差异规则走样：%+v", weight[0])
	}
}

// PBC-08 行为面负向证据：带登记人的三只写口在无事务上下文同样被 RequireExecutor 拒绝。
func TestRegistrantWritesRefuseToRunOutsideATransaction(t *testing.T) {
	fixture := newViewFixture(t)
	ctx := t.Context()
	zones, err := adapter.NewNodeCustomsZoneRegistrations(fixture.db)
	if err != nil {
		t.Fatalf("构造区域写口：%v", err)
	}
	if _, err := zones.RegisterNodeCustomsZoneBy(ctx, domain.TenantID{}, domain.NetworkNodeReference{}, domain.CustomsZoneReference{}, time.Now(), synRegistrant); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登区域应返回 ErrTransactionRequired，实得：%v", err)
	}
	gates, err := adapter.NewGateConditionRegistrations(fixture.db)
	if err != nil {
		t.Fatalf("构造门禁登记册：%v", err)
	}
	if _, err := gates.RegisterDutyPaymentGateRuleBy(ctx, domain.TenantID{}, domain.DecisionScopeReference{}, domain.OutboundRelease, domain.CustomsProcedureReference{}, domain.DutyPaymentNotAPrecondition(), synRegistrant); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登税费付款规则应返回 ErrTransactionRequired，实得：%v", err)
	}
	if _, err := gates.RegisterWeightDiscrepancyGateRuleBy(ctx, domain.TenantID{}, domain.DecisionScopeReference{}, domain.OutboundRelease, domain.CustomsProcedureReference{}, domain.WeightDiscrepancyNotAPrecondition(), synRegistrant); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登毛重差异规则应返回 ErrTransactionRequired，实得：%v", err)
	}
}
