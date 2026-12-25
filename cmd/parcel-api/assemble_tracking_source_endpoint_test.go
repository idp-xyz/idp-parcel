package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/buildinfo"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: dox/contexts/transport-fulfillment.md「轨迹事实、单证、监管处置」——轨迹源端点的登记与查阅经生产装配在真库上走一遍。
// 认证用 assemble_warehouse_fulfillment_test.go 的可控假件（token-a 是 SYN-TENANT-01 的操作者，token-b 是 SYN-TENANT-02 的），
// 其余是生产的铸造器、Intake、编排与登记册。登记落成一条修订、再登是下一条、查阅只见最新一条；凭据变量不是本租户的即
// 未受理；另一个租户看不见、也登不进这个租户的变量名；没带令牌的两个口都进不来。合成值只记 `S`。
func TestTrackingSourceEndpointsRegisterAndReadBackThroughTheProductionAssembly(t *testing.T) {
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
	var router http.Handler
	for _, feature := range endpointRegistry {
		if feature.wiringKey != any((*trackingSourceEndpointWiring)(nil)) {
			continue
		}
		endpoints, err := feature.production(endpointSources{db: db}, endpointChannels{operatorRegistries: registries})
		if err != nil {
			t.Fatalf("装配：%v", err)
		}
		router = httpapi.NewWithEndpoints(buildinfo.Info{}, endpoints)
	}
	if router == nil {
		t.Fatal("登记处没有轨迹源端点这个特性")
	}
	const registrations, listing = "/transport-fulfillment-tracking-source-endpoint-registrations", "/transport-fulfillment-tracking-sources"
	body := func(endpoint, credentialVar string) string {
		return `{"source":"SYN-USPS","kind":"USPS","endpoint":"` + endpoint + `","credentialVar":"` + credentialVar + `","timeoutMs":8000,` +
			`"assigner":"SYN-PARTY-USPS","pullIntervalSeconds":1800,"pullWindowSeconds":1209600,"maxSubjectsPerBeat":20}`
	}
	type endpointView struct {
		Endpoint, CredentialVar string
		Revision                int64
	}
	var registered struct {
		Outcome, Refusal string
		Endpoint         *endpointView
	}
	register := func(token, requestBody string) int {
		t.Helper()
		response := warehouseRequest(router, http.MethodPost, registrations, token, requestBody)
		registered.Outcome, registered.Refusal, registered.Endpoint = "", "", nil
		_ = json.Unmarshal(response.Body.Bytes(), &registered)
		return response.Code
	}
	list := func(token string) (int, []endpointView) {
		t.Helper()
		response := warehouseRequest(router, http.MethodGet, listing, token, "")
		var listed struct {
			Sources []struct{ Endpoint endpointView }
		}
		_ = json.Unmarshal(response.Body.Bytes(), &listed)
		endpoints := make([]endpointView, 0, len(listed.Sources))
		for _, source := range listed.Sources {
			endpoints = append(endpoints, source.Endpoint)
		}
		return response.Code, endpoints
	}
	const ownVariable = "IDP_PARCEL_TRACKING_SYN_TENANT_01__USPS"

	if status := register("", body("https://apis-tem.syn.example", ownVariable)); status != http.StatusUnauthorized && status != http.StatusForbidden {
		t.Fatalf("没带令牌登记 = %d", status)
	}
	if status, _ := list(""); status != http.StatusUnauthorized && status != http.StatusForbidden {
		t.Fatalf("没带令牌查阅 = %d", status)
	}

	if status := register("token-a", body("https://apis-tem.syn.example", ownVariable)); status != http.StatusCreated ||
		registered.Outcome != "ENDPOINT_REGISTERED" || registered.Endpoint == nil || registered.Endpoint.Revision != 1 {
		t.Fatalf("首次登记 = %d %+v", status, registered)
	}
	if status := register("token-a", body("https://apis.syn.example", ownVariable)); status != http.StatusCreated || registered.Endpoint.Revision != 2 {
		t.Fatalf("再登一条 = %d %+v", status, registered)
	}
	if status := register("token-a", body("https://apis.syn.example", "IDP_PARCEL_LABEL_SYN_TENANT_01__USPS")); status != http.StatusOK ||
		registered.Outcome != "INPUT_NOT_ACCEPTED" || !strings.Contains(registered.Refusal, "IDP_PARCEL_TRACKING_SYN_TENANT_01__") {
		t.Fatalf("面单渠道前缀下的变量 = %d %+v", status, registered)
	}
	if status := register("token-b", body("https://apis.syn.example", ownVariable)); status != http.StatusOK || registered.Outcome != "INPUT_NOT_ACCEPTED" {
		t.Fatalf("另一个租户登这个租户的变量名 = %d %+v", status, registered)
	}

	status, own := list("token-a")
	if status != http.StatusOK || len(own) != 1 || own[0].Revision != 2 || own[0].Endpoint != "https://apis.syn.example" || own[0].CredentialVar != ownVariable {
		t.Fatalf("查阅 = %d %+v", status, own)
	}
	if status, others := list("token-b"); status != http.StatusOK || len(others) != 0 {
		t.Fatalf("另一个租户查阅 = %d %+v，want 空表", status, others)
	}
}
