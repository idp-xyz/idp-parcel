package postgres_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	adapter "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	customsapp "go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/outboxintent"
)

// 本文件对真实 PostgreSQL 证「关务目录已登记」那封信与版本行同生共死：提交，行与信各一；回滚，两样都不留；原样重登不再
// 发一封；不在事务里入队被框架拒。消费侧认的类型串与本口写的是不是同一个，由 cmd/parcel-dispatch 走生产路由表的用例证。

const customsCatalogueTenant = "SYN-TENANT-CUSCAT"

type catalogueHandoffClock struct{ at time.Time }

func (clock catalogueHandoffClock) Now() time.Time { return clock.at }

func newCustomsCatalogueFixture(t *testing.T) (*viewFixture, *customsapp.RegisterPortsPathsHandler, *adapter.OutboxCustomsCatalogueRegisteredHandoff) {
	t.Helper()
	registry, view, fixture := newPortsPathsRegistry(t)
	store, err := outbox.NewStore(fixture.db)
	if err != nil {
		t.Fatalf("构造 Outbox Store：%v", err)
	}
	handoff, err := adapter.NewOutboxCustomsCatalogueRegisteredHandoff(fixture.db, store, catalogueHandoffClock{at: viewBaseAt})
	if err != nil {
		t.Fatalf("构造交接：%v", err)
	}
	handler := customsapp.NewRegisterPortsPathsHandler(customsapp.RegisterPortsPathsDeps{Registry: registry, View: view}).
		WithRegisteredHandoff(handoff)
	return fixture, handler, handoff
}

func (fixture *viewFixture) catalogueEnvelopes(t *testing.T, register, identity string) int {
	t.Helper()
	id := string(outboxintent.FingerprintEventID("customs-catalogue",
		customsCatalogueTenant, register, identity, viewBaseAt.UTC().Format(time.RFC3339Nano)))
	var count int
	if err := fixture.pool.QueryRow(t.Context(),
		`SELECT count(*) FROM `+migrate.SchemaBento+`.outbox WHERE event_id = $1`, id).Scan(&count); err != nil {
		t.Fatalf("数信封：%v", err)
	}
	return count
}

// Covers: 登口岸与登申报路径各在提交时留下恰好一封信，载荷两键是消费门要读的租户与种类；原样重登答已存在、不再发；
// 回滚那一笔行与信都不留。
func TestAPortOrPathRegistrationLeavesItsEnvelopeOnlyWhenItCommits(t *testing.T) {
	fixture, handler, _ := newCustomsCatalogueFixture(t)
	ctx := t.Context()
	tenant := viewValue(t, domain.NewTenantID, customsCatalogueTenant)
	port := customsapp.RegisterCandidatePortCommand{
		TenantID: tenant, Port: viewValue(t, domain.NewCustomsPortReference, "SYN-PORT-SIN-01"),
		Country: viewValue(t, domain.NewCustomsPortCountry, "SG"), AppliesFrom: viewBaseAt,
	}
	route, err := domain.NewDeclarationPathRoute(port.Port, domain.ImportManifest,
		viewValue(t, domain.NewDeclarationModeReference, "SYN-MODE-FORMAL-01"))
	if err != nil {
		t.Fatalf("申报路径三维：%v", err)
	}
	path := customsapp.RegisterDeclarationPathCommand{
		TenantID: tenant, Path: viewValue(t, domain.NewDeclarationPathReference, "SYN-PATH-SG-IMPORT-01"),
		Route: route, AppliesFrom: viewBaseAt,
	}
	for _, want := range []customsapp.CaseConfigurationOutcome{customsapp.ConfigurationRegistered, customsapp.ConfigurationExisting} {
		var portOutcome, pathOutcome customsapp.CaseConfigurationOutcome
		if err := fixture.db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
			var err error
			if portOutcome, err = handler.RegisterCandidatePort(txCtx, port); err != nil {
				return err
			}
			pathOutcome, err = handler.RegisterDeclarationPath(txCtx, path)
			return err
		}); err != nil {
			t.Fatalf("登记：%v", err)
		}
		if portOutcome != want || pathOutcome != want {
			t.Fatalf("登记口岸 = %v、申报路径 = %v, want %v", portOutcome, pathOutcome, want)
		}
		if n := fixture.catalogueEnvelopes(t, "candidate-port", "SYN-PORT-SIN-01"); n != 1 {
			t.Fatalf("口岸信封 = %d 封, want 1", n)
		}
		if n := fixture.catalogueEnvelopes(t, "declaration-path", "SYN-PATH-SG-IMPORT-01"); n != 1 {
			t.Fatalf("申报路径信封 = %d 封, want 1", n)
		}
	}
	var payload []byte
	if err := fixture.pool.QueryRow(ctx,
		`SELECT payload FROM `+migrate.SchemaBento+`.outbox WHERE event_type = $1 AND subject = 'candidate-port'`,
		"customs-compliance.customs-catalogue.registered").Scan(&payload); err != nil {
		t.Fatalf("读回信封：%v", err)
	}
	var body map[string]any
	if err := json.Unmarshal(payload, &body); err != nil {
		t.Fatalf("译载荷：%v", err)
	}
	if body["tenantId"] != customsCatalogueTenant || body["registrationKind"] != "candidate-port" {
		t.Fatalf("payload = %v", body)
	}

	rolledBack := port
	rolledBack.Port = viewValue(t, domain.NewCustomsPortReference, "SYN-PORT-ROLLBACK")
	rollback := errors.New("回滚")
	if err := fixture.db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		if _, err := handler.RegisterCandidatePort(txCtx, rolledBack); err != nil {
			return err
		}
		return rollback
	}); !errors.Is(err, rollback) {
		t.Fatalf("事务应以回滚错误结束，实得：%v", err)
	}
	if n := fixture.catalogueEnvelopes(t, "candidate-port", "SYN-PORT-ROLLBACK"); n != 0 {
		t.Fatalf("回滚后信封 = %d 封, want 0", n)
	}
}

// Covers: 不在事务里入队被拒——信封只能落在登记的那一笔里；缺哪一本的意图是装配缺陷，不入队。
func TestTheCustomsCatalogueEnvelopeIsOnlyWrittenInsideATransaction(t *testing.T) {
	fixture, _, handoff := newCustomsCatalogueFixture(t)
	intent := ports.CustomsCatalogueRegisteredIntent{
		Tenant:   viewValue(t, domain.NewTenantID, customsCatalogueTenant),
		Register: ports.CandidatePortRegister, Identity: "SYN-PORT-SIN-01", AppliesFrom: viewBaseAt,
	}
	if err := handoff.HandOffCustomsCatalogueRegistered(t.Context(), intent); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务入队应返回 ErrTransactionRequired，实得：%v", err)
	}
	intent.Register = ports.CustomsCatalogueRegisterInvalid
	if err := fixture.db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		return handoff.HandOffCustomsCatalogueRegistered(txCtx, intent)
	}); err == nil {
		t.Fatal("没说哪一本的意图却入了队")
	}
}
