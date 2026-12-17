package main

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	aipg "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/buildinfo"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: dox/contexts/visibility-exception.md「入口」——出发门禁阻断信号规则与索赔材料收讫原先只有受控登记命令，这里经生产
// 装配在真库上走一遍它们的在线口。认证用 assemble_warehouse_fulfillment_test.go 的可控假件（token-a 是 SYN-TENANT-01 的操作者，
// token-b 是 SYN-TENANT-02 的，两人都持登记册配置写与查阅读；索赔材料收讫那一段换成操作者册上持核资格授予的人），其余是生产的铸造器、Intake、编排与登记册。合成值只记 `S`。
func TestVisibilityOnlineRegistrationsRoundTripThroughTheProductionAssembly(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	minter, err := buildOperatorMinter(warehouseOperatorVerifier{}, twoTenantOperators{}, admissionScopeUnset())
	if err != nil {
		t.Fatal(err)
	}
	registries, err := buildOperatorRegistryIntakes(minter)
	if err != nil {
		t.Fatal(err)
	}
	reads, err := buildOperatorOperationsReads(minter)
	if err != nil {
		t.Fatal(err)
	}
	registries.visibilityOperationsRead = reads.visibilityOperationsRead
	// 收讫两口认的是核索赔资格那一种运营决定，不是登记册写：同一个人在两本册上各有各的授予。
	operators, err := aipg.NewOperatorRegistry(db)
	if err != nil {
		t.Fatal(err)
	}
	interval, err := accessidentity.NewEffectiveInterval(time.Now().Add(-time.Hour), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	registerOperatorIn(t, db, operators, "SYN-TENANT-01", "SYN-CLAIMS-01", interval, accessidentity.DecisionClaimEligibilityScreening)
	registerOperatorIn(t, db, operators, "SYN-TENANT-02", "SYN-CLAIMS-02", interval, accessidentity.DecisionClaimEligibilityScreening)
	registerOperatorIn(t, db, operators, "SYN-TENANT-01", "SYN-CLAIMS-03", interval, accessidentity.DecisionClaimRecordOnBehalf)
	deskMinter, err := buildOperatorMinter(tokenSubjectVerifier{}, operators, admitAll{})
	if err != nil {
		t.Fatal(err)
	}
	decisions, err := buildOperatorDecisionIntakes(deskMinter, unwiredDecisionTargets{}, unwiredDecisionTargets{})
	if err != nil {
		t.Fatal(err)
	}

	var endpoints []httpapi.BusinessEndpoint
	for _, feature := range endpointRegistry {
		if feature.wiringKey != any((*veRegistrationWiring)(nil)) && feature.wiringKey != any((*visibilityCataloguesWiring)(nil)) {
			continue
		}
		mounted, err := feature.production(endpointSources{db: db}, endpointChannels{operatorRegistries: registries, operatorDecisions: decisions})
		if err != nil {
			t.Fatalf("装配：%v", err)
		}
		endpoints = append(endpoints, mounted...)
	}
	if len(endpoints) == 0 {
		t.Fatal("登记处没有 VE 登记与目录查阅这两个特性")
	}
	router := httpapi.NewWithEndpoints(buildinfo.Info{}, endpoints)

	type answer struct{ Outcome, RefusalReason string }
	post := func(path, token, body string) (int, answer) {
		t.Helper()
		response := warehouseRequest(router, http.MethodPost, path, token, body)
		var got answer
		_ = json.Unmarshal(response.Body.Bytes(), &got)
		return response.Code, got
	}
	expect := func(what string, status int, got answer, wantStatus int, wantOutcome, wantReason string) {
		t.Helper()
		if status != wantStatus || got.Outcome != wantOutcome || got.RefusalReason != wantReason {
			t.Fatalf("%s：%d %+v，want %d %s/%s", what, status, got, wantStatus, wantOutcome, wantReason)
		}
	}

	t.Run("出发门禁阻断信号规则", func(t *testing.T) {
		const path = "/visibility-catalogue-departure-gate-signal-rule-registrations"
		const rule = `{"signalKind":"DEPARTURE_GATE_BLOCKED","version":"SYN-VE-DEPARTURE-GATE-V1",` +
			`"confidence":"SOURCE_CONFIRMED","approvedBy":"SYN-APPROVER-TRACKING"}`
		if status, _ := post(path, "", rule); status != http.StatusUnauthorized && status != http.StatusForbidden {
			t.Fatalf("没带令牌登记 = %d", status)
		}
		if status, _ := post(path, "token-a", `{"tenantId":"SYN-TENANT-02",`+rule[1:]); status != http.StatusBadRequest {
			t.Fatalf("批文自报租户 = %d，want 400", status)
		}
		status, got := post(path, "token-a", rule)
		expect("首登", status, got, http.StatusCreated, "REGISTERED", "")
		status, got = post(path, "token-a", rule)
		expect("一租户一条，重登", status, got, http.StatusOK, "REFUSED", "VERSION_NOT_OVERWRITABLE")

		list := func(token string) []struct{ SignalKind, Version, Confidence, ApprovedBy string } {
			t.Helper()
			response := warehouseRequest(router, http.MethodGet, "/visibility-catalogues?kind=DEPARTURE_GATE_SIGNAL_RULE", token, "")
			if response.Code != http.StatusOK {
				t.Fatalf("查阅 = %d %s", response.Code, response.Body)
			}
			var listed struct {
				Kind       string
				Catalogues []struct{ SignalKind, Version, Confidence, ApprovedBy string }
			}
			if err := json.Unmarshal(response.Body.Bytes(), &listed); err != nil || listed.Kind != "DEPARTURE_GATE_SIGNAL_RULE" {
				t.Fatalf("查阅答复 %s：%v", response.Body, err)
			}
			return listed.Catalogues
		}
		own := list("token-a")
		if len(own) != 1 || own[0].Version != "SYN-VE-DEPARTURE-GATE-V1" || own[0].ApprovedBy != "SYN-APPROVER-TRACKING" {
			t.Fatalf("本租户读回 = %+v", own)
		}
		if other := list("token-b"); len(other) != 0 {
			t.Fatalf("另一个租户看见了 = %+v", other)
		}
	})

	t.Run("索赔材料收讫与撤销", func(t *testing.T) {
		const receipts, revocations = "/claim-material-receipt-registrations", "/claim-material-receipt-revocations"
		const keys = `"batch":"SYN-CLAIM-BATCH-ONLINE","item":"SYN-CLAIM-ITEM-ONLINE","material":"SYN-MAT-PHOTO",` +
			`"receivedAt":"2026-09-01T08:00:00Z"`
		receipt := `{` + keys + `}`
		revocation := `{` + keys + `,"revokedAt":"2026-09-02T08:00:00Z"}`

		if status, _ := post(receipts, "", receipt); status != http.StatusUnauthorized && status != http.StatusForbidden {
			t.Fatalf("没带令牌登记 = %d", status)
		}
		if status, _ := post(receipts, "SYN-CLAIMS-01", `{"tenantId":"SYN-TENANT-02",`+receipt[1:]); status != http.StatusBadRequest {
			t.Fatalf("批文自报租户 = %d，want 400", status)
		}
		if status, _ := post(receipts, "SYN-CLAIMS-01", `{"receivedBy":"SYN-SOMEONE-ELSE",`+receipt[1:]); status != http.StatusBadRequest {
			t.Fatalf("批文自报经手人 = %d，want 400", status)
		}
		if status, _ := post(receipts, "SYN-CLAIMS-03", receipt); status != http.StatusForbidden {
			t.Fatalf("没有核资格授予的人登记 = %d，want 403", status)
		}
		status, got := post(revocations, "SYN-CLAIMS-01", revocation)
		expect("先撤后收", status, got, http.StatusOK, "REFUSED", "RECEIPT_NOT_FOUND")
		status, got = post(receipts, "SYN-CLAIMS-01", receipt)
		expect("收讫", status, got, http.StatusCreated, "REGISTERED", "")
		status, got = post(receipts, "SYN-CLAIMS-01", receipt)
		expect("同五件重登", status, got, http.StatusOK, "ALREADY_REGISTERED", "")
		status, got = post(revocations, "SYN-CLAIMS-02", revocation)
		expect("另一个租户撤不到这一行", status, got, http.StatusOK, "REFUSED", "RECEIPT_NOT_FOUND")
		status, got = post(revocations, "SYN-CLAIMS-01", revocation)
		expect("撤销", status, got, http.StatusCreated, "REVOKED", "")
		status, got = post(revocations, "SYN-CLAIMS-01", revocation)
		expect("重撤", status, got, http.StatusOK, "ALREADY_REVOKED", "")

		var tenant, receivedBy string
		var rows int
		err := pool.QueryRow(context.Background(),
			`SELECT tenant_id, received_by, count(*) OVER () FROM visibility_exception.claim_material_receipt`).
			Scan(&tenant, &receivedBy, &rows)
		if err != nil || rows != 1 || tenant != "SYN-TENANT-01" || receivedBy != customsDecisionIssuer+"#SYN-CLAIMS-01" {
			t.Fatalf("收讫行 = %s/%s ×%d：%v", tenant, receivedBy, rows, err)
		}
	})
}
