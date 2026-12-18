package main

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// 本文件对真实 PostgreSQL 证费用项目目录接进了结算参数的在线登记口：目录登记新编码、同名重放、改名追加一版；映射、确认
// 条件与归属日指着目录里没有的编码答目标不在册、说出是哪个编码，先登进目录再交就收。输入是隔离合成，只记 `S`。

// Covers: `/settlement-parameter-registrations` 的 fee-item，以及引用费用项目的几本册对目录的核对。
func TestTheWiredParameterRegistrationHoldsFeeItemsToTheCatalogue(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registrar, err := buildSettlementParameterRegistrar(db)
	if err != nil {
		t.Fatalf("装配结算参数登记：%v", err)
	}
	tenant, err := sadomain.NewTenantID("SYN-TENANT-API-FEE")
	if err != nil {
		t.Fatal(err)
	}
	register := func(kind string, document map[string]string) (settlementhttp.ParameterAnswer, error) {
		t.Helper()
		document["tenantId"] = tenant.String()
		encoded, err := json.Marshal(document)
		if err != nil {
			t.Fatal(err)
		}
		return registrar.RegisterParameter(t.Context(), settlementhttp.ParameterRegistration{Tenant: tenant, Kind: kind, Document: encoded})
	}
	expect := func(kind string, document map[string]string, want settlementhttp.ParameterOutcome) settlementhttp.ParameterAnswer {
		t.Helper()
		answer, err := register(kind, document)
		if err != nil || answer.Outcome != want {
			t.Fatalf("%s %v = %+v err=%v，want %s", kind, document, answer, err, want)
		}
		return answer
	}

	mapping := func() map[string]string {
		return map[string]string{"pricingChargeCode": "BASE_FREIGHT", "feeItem": "SYN-FEE-FREIGHT", "basisRef": "SYN-CLAUSE-1"}
	}
	// 映射的计价那一头先问计价费用代码目录：码没登答目标不在册，说出是哪个码。
	if uncatalogued := expect("fee-item-mapping", mapping(), settlementhttp.ParameterTargetMissing); !strings.Contains(uncatalogued.Detail, "BASE_FREIGHT") {
		t.Fatalf("计价费用代码不在目录要说出是哪个码：%q", uncatalogued.Detail)
	}
	catalogueChargeCodes(t, db, tenant.String(), "BASE_FREIGHT")
	missing := expect("fee-item-mapping", mapping(), settlementhttp.ParameterTargetMissing)
	if !strings.Contains(missing.Detail, "SYN-FEE-FREIGHT") {
		t.Fatalf("目标不在册要说出是哪个编码：%q", missing.Detail)
	}
	expect("charge-confirmation-condition", map[string]string{"feeItem": "SYN-FEE-FREIGHT", "basisKind": "EFFECTIVE_DELIVERY_FINALIZED"},
		settlementhttp.ParameterTargetMissing)
	expect("charge-attribution", map[string]string{"feeItem": "SYN-FEE-FREIGHT", "form": "CHARGE_CONFIRMED"}, settlementhttp.ParameterTargetMissing)

	expect("fee-item", map[string]string{"feeItem": "SYN-FEE-FREIGHT", "name": "运费"}, settlementhttp.ParameterRegistered)
	expect("fee-item", map[string]string{"feeItem": "SYN-FEE-FREIGHT", "name": " 运费 "}, settlementhttp.ParameterAlreadyRegistered)
	expect("fee-item", map[string]string{"feeItem": "SYN-FEE-FREIGHT", "name": "基础运费"}, settlementhttp.ParameterRegistered)
	if _, err := register("fee-item", map[string]string{"feeItem": "syn-fee", "name": "运费"}); !errors.Is(err, settlementhttp.ErrMalformedRequest) {
		t.Fatalf("小写编码要当载荷不成形拒：%v", err)
	}

	expect("fee-item-mapping", mapping(), settlementhttp.ParameterRegistered)
	expect("charge-confirmation-condition", map[string]string{"feeItem": "SYN-FEE-FREIGHT", "basisKind": "EFFECTIVE_DELIVERY_FINALIZED"},
		settlementhttp.ParameterRegistered)

	catalogue, err := sapostgres.NewFeeItems(db)
	if err != nil {
		t.Fatal(err)
	}
	items, err := catalogue.ListFeeItems(t.Context(), tenant)
	if err != nil || len(items) != 1 || items[0].Name != "基础运费" || items[0].Revision != 2 {
		t.Fatalf("目录 = %+v err=%v", items, err)
	}
}
