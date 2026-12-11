package main

import (
	"encoding/json"
	"strings"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/cmd/internal/enablement/enablementtest"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// 本文件对真实 PostgreSQL 证结算政策的门（用户 2026-12-10 定）在生产装配里接到了结算账户登记上：新登记的应收账户，政策在本租户
// 没有已发布的版本、或本公司主体 / 对方 / 币种与它哪一版都对不上，答未受理并点名那一格、说政策上写的是什么；对得上任一版就登；
// 应付不问。被拒的那一笔整笔回滚，同一账户号改对了再交照常是新登记。输入是隔离合成，只记 `S`。

// Covers: `/settlement-parameter-registrations` 的 settlement-account——应收账户对已发布结算政策的核对。
func TestTheWiredSettlementAccountRegistrationHoldsReceivableAccountsToTheirPublishedPolicy(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registrar, err := buildSettlementParameterRegistrar(db)
	if err != nil {
		t.Fatalf("装配结算参数登记：%v", err)
	}
	ctx := t.Context()
	const tenantID = "SYN-TENANT-API-POLICY"
	tenant, err := sadomain.NewTenantID(tenantID)
	if err != nil {
		t.Fatalf("构造租户：%v", err)
	}
	enablementtest.Enable(t, db, tenantID, nil, []string{"CNY", "USD", "HKD"})
	// 同一份政策两版：v1 用人民币，后登的 v2 改成美元。账户对得上任一版就收，对不上时照后登的那一版说。
	for _, version := range []struct{ label, currency, registeredAt string }{
		{"v1", "CNY", "2026-01-02T00:00:00Z"},
		{"v2", "USD", "2026-02-02T00:00:00Z"},
	} {
		if _, err := pool.Exec(ctx, `
			INSERT INTO party_commercial.commercial_version
				(tenant_id, object_kind, object_id, version_label, scope_ref, content_digest, effective_starts_at, status, snapshot, published_at)
			VALUES ($1, 7, 'SYN-API-SP-01', $2, 'SYN-SCOPE-01', 'PCC-1:syn', '2026-01-01T00:00:00Z', 3, '{}', '2025-12-15T00:00:00Z')`,
			tenantID, version.label); err != nil {
			t.Fatalf("落政策版本夹具：%v", err)
		}
		if _, err := pool.Exec(ctx, `
			INSERT INTO party_commercial.commercial_settlement_policy
				(tenant_id, object_kind, object_id, version_label, method, legal_entity_ref, counterparty_ref, contract_label,
				 charge_scope_ref, currency_code, effective_starts_at, registered_at)
			VALUES ($1, 7, 'SYN-API-SP-01', $2, 'PREPAID', 'SYN-LE-01', 'SYN-PARTY-SHIPPER-01', 'SYN-CONTRACT-01@v1',
				'SYN-CHARGE-PREPAID', $3, '2026-01-01T00:00:00Z', $4)`,
			tenantID, version.label, version.currency, version.registeredAt); err != nil {
			t.Fatalf("落政策夹具：%v", err)
		}
	}

	register := func(account map[string]string) settlementhttp.ParameterAnswer {
		t.Helper()
		document := map[string]string{
			"tenantId": tenantID, "legalEntityId": "SYN-LE-01", "counterpartyId": "SYN-PARTY-SHIPPER-01", "direction": "RECEIVABLE",
			"currency": "CNY", "settlementPolicyId": "SYN-API-SP-01", "responsibilityBasis": "SYN-CONTRACT-01",
		}
		for key, value := range account {
			document[key] = value
		}
		encoded, err := json.Marshal(document)
		if err != nil {
			t.Fatalf("编报文：%v", err)
		}
		answer, err := registrar.RegisterParameter(ctx, settlementhttp.ParameterRegistration{Tenant: tenant, Kind: "settlement-account", Document: encoded})
		if err != nil {
			t.Fatalf("登记 %v：%v", account, err)
		}
		return answer
	}
	refused := func(name string, answer settlementhttp.ParameterAnswer, field string, words ...string) {
		t.Helper()
		if answer.Outcome != settlementhttp.ParameterInputNotAccepted || answer.Field != field {
			t.Fatalf("%s = %s / %q（%s），想要 INPUT_NOT_ACCEPTED / %q", name, answer.Outcome, answer.Field, answer.Detail, field)
		}
		for _, word := range words {
			if !strings.Contains(answer.Detail, word) {
				t.Fatalf("%s 的原因 %q 没说到 %q", name, answer.Detail, word)
			}
		}
	}

	refused("政策没发布", register(map[string]string{"accountId": "SYN-ACC-AR-NONE", "settlementPolicyId": "SYN-API-SP-NONE"}),
		"settlementPolicyId", "SYN-API-SP-NONE", "没有已发布的版本")
	refused("主体不同", register(map[string]string{"accountId": "SYN-ACC-AR-01", "legalEntityId": "SYN-LE-99"}),
		"legalEntityId", "本公司主体", "（v2）", "政策写的是 SYN-LE-01", "这一笔是 SYN-LE-99")
	refused("对方不同", register(map[string]string{"accountId": "SYN-ACC-AR-01", "counterpartyId": "SYN-PARTY-SHIPPER-99"}),
		"counterpartyId", "对方", "政策写的是 SYN-PARTY-SHIPPER-01")
	refused("币种哪一版都不是", register(map[string]string{"accountId": "SYN-ACC-AR-01", "currency": "HKD"}),
		"currency", "币种", "政策写的是 USD", "这一笔是 HKD")

	// 被拒的几笔整笔回滚：同一账户号改对了再交，照常是新登记而不是冲突。对得上旧的 v1 也收。
	if answer := register(map[string]string{"accountId": "SYN-ACC-AR-01"}); answer.Outcome != settlementhttp.ParameterRegistered {
		t.Fatalf("对得上 v1 的应收账户 = %s（%s），想要 REGISTERED", answer.Outcome, answer.Detail)
	}
	if answer := register(map[string]string{"accountId": "SYN-ACC-AR-02", "currency": "USD"}); answer.Outcome != settlementhttp.ParameterRegistered {
		t.Fatalf("对得上 v2 的应收账户 = %s（%s），想要 REGISTERED", answer.Outcome, answer.Detail)
	}
	// 应付不过这道门：应付按供应商应付账户册找，这一格放的是供应商协议。
	payable := register(map[string]string{
		"accountId": "SYN-ACC-AP-01", "direction": "PAYABLE", "counterpartyId": "SYN-PARTY-CARRIER-01", "settlementPolicyId": "SYN-SUPPLIER-AGREEMENT-01",
	})
	if payable.Outcome != settlementhttp.ParameterRegistered {
		t.Fatalf("应付账户 = %s（%s），想要 REGISTERED", payable.Outcome, payable.Detail)
	}
}
