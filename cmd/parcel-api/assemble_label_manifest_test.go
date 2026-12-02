package main

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	shipmentdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

const syntheticScanForm = "%PDF-1.4 synthetic usps scan form"

// Covers: dox/contexts/parcel-shipment.md「面单交易与继续尝试」——渠道交接清单在真库上经生产装配、对着本机回环上的合成 USPS
// 对端走一遍。先经面单那条连接器路买到两张面单；把第一张建成一张清单并发往渠道：对端收到的是那张面单的跟踪号、交接日期、
// 入口邮编与发件地址，清单定成已受理，清单号与清单文件读得回，文件本体按摘要取得到；发过的清单再发被状态门挡住、对端不再
// 被调；已列在清单上的面单进不了第二张。另一张面单走手工路：建立之后照渠道回执录入结果并上传文件，录入人与原件同记；
// 只持经办授予的人录不了结果。合成值只记 S。
func TestLabelManifestsRunThroughTheProductionAssemblyAgainstASyntheticUSPS(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	operation, registration, entry := accessidentity.DecisionLabelTransactionOperation,
		accessidentity.DecisionLabelChannelEndpointRegistration, accessidentity.DecisionLabelChannelResultEntry
	registerOperationDecisionAdmission(t, db, isolatedSelfAuthority, operation, registration, entry)
	admission, err := buildAdmissionScope(db, isolatedSelfAuthority)
	if err != nil {
		t.Fatal(err)
	}
	intakesFor := func(kinds ...accessidentity.DecisionKind) *shipmenthttp.OperatorDecisionIntake {
		t.Helper()
		minter, err := buildOperatorMinter(acceptingVerifier{}, decisionRegister{kinds: kinds}, admission)
		if err != nil {
			t.Fatal(err)
		}
		decisions, err := buildOperatorDecisionIntakes(minter, unwiredDecisionTargets{}, operatorChannelParcels{})
		if err != nil {
			t.Fatal(err)
		}
		return decisions.shipment
	}
	all, operationOnly := intakesFor(operation, registration, entry), intakesFor(operation)
	labels, err := buildLabelChannelOrchestration(db)
	if err != nil {
		t.Fatalf("装配面单渠道链：%v", err)
	}
	manifests, err := buildLabelManifestOrchestration(db, productLabelChannelGateways())
	if err != nil {
		t.Fatalf("装配渠道交接清单：%v", err)
	}

	const tenant = "SYN-TENANT-01"
	const first, second = "SYN-PARCEL-LC-RES", "SYN-PARCEL-LC-2"
	saveAcceptedLabelChannelRequestFor(t, db, tenant, labelContentShape(t, first, second), second)

	// 合成对端：面单那几个口沿用 syntheticUSPS，另加 SCAN form 口。
	peer := &syntheticUSPS{}
	var scanFormCalls atomic.Int32
	var scanFormRequest map[string]any
	mux := http.NewServeMux()
	mux.Handle("/", peer.handler())
	mux.HandleFunc("POST /scan-forms/v3/scan-form", func(w http.ResponseWriter, r *http.Request) {
		scanFormCalls.Add(1)
		if r.Header.Get("Authorization") != "Bearer SYN-TOKEN" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&scanFormRequest)
		_, _ = w.Write([]byte(`{"SCANFormMetadata":{"manifestNumber":"SYN-SCAN-0001"},"SCANFormImage":"` +
			base64.StdEncoding.EncodeToString([]byte(syntheticScanForm)) + `"}`))
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	t.Setenv("IDP_PARCEL_LABEL_SYN_TENANT_01__USPS", "SYN-CLIENT:SYN-SECRET")

	type manifestBody struct {
		State            string `json:"state"`
		ServiceProvider  string `json:"serviceProvider"`
		ChannelReference string `json:"channelReference"`
		DocumentDigest   string `json:"documentDigest"`
		DocumentFormat   string `json:"documentFormat"`
		EnteredBy        string `json:"enteredBy"`
		Original         string `json:"original"`
		Entries          []struct {
			Parcel     string `json:"parcel"`
			Identifier string `json:"identifier"`
		} `json:"entries"`
	}
	type answer struct {
		Outcome     string        `json:"outcome"`
		Step        string        `json:"step"`
		Refusal     string        `json:"refusal"`
		Disposition string        `json:"disposition"`
		Manifest    *manifestBody `json:"manifest"`
		Error       *struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	post := func(t *testing.T, endpoint http.Handler, body string, status int, outcome string) answer {
		t.Helper()
		request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		request.Header.Set("Authorization", "Bearer presented.operator.token")
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, request)
		var got answer
		if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil {
			t.Fatalf("译响应：%v（%s）", err, response.Body.String())
		}
		if response.Code != status || got.Outcome != outcome {
			t.Fatalf("答 %d %s，want %d %q", response.Code, response.Body.String(), status, outcome)
		}
		return got
	}

	// 先买到两张面单（面单那条连接器路；它自己的行为由 TestLabelChannelDispatchRunsThroughTheProductionAssemblyAgainstASyntheticUSPS 证）。
	post(t, shipmenthttp.NewRegisterLabelChannelEndpointEndpoint(all, labels.Channel),
		`{"channelAccount":"SYN-ACCT-USPS","kind":"usps","endpoint":"`+server.URL+`","credentialVar":"IDP_PARCEL_LABEL_SYN_TENANT_01__USPS","timeoutMs":5000,`+
			`"settings":{"mailClass":"USPS_GROUND_ADVANTAGE","rateIndicator":"SP","processingCategory":"MACHINABLE","CRID":"SYN-CRID","MID":"SYN-MID","accountType":"EPS","accountNumber":"SYN-EPS"}}`,
		http.StatusCreated, "REGISTERED")
	for transaction, parcel := range map[string]string{"SYN-LT-MF-1": first, "SYN-LT-MF-2": second} {
		post(t, shipmenthttp.NewEstablishLabelTransactionEndpoint(all, labels.Operator),
			`{"transaction":"`+transaction+`","parcels":["`+parcel+`"],`+
				`"basis":{"channelAccount":"SYN-ACCT-USPS","accountHolder":"SYN-HOLDER-USPS","channelServicer":"SYN-PROVIDER-USPS","settlementCounterparty":"SYN-COUNTERPARTY-USPS",`+
				`"contract":"SYN-CONTRACT-USPS","rate":"SYN-RATE-USPS/v1","responsibilityBasis":"SYN-RESOLUTION-USPS"}}`, http.StatusCreated, "APPLIED")
		post(t, shipmenthttp.NewDispatchLabelToChannelEndpoint(all, labels.Channel), `{"transaction":"`+transaction+`"}`, http.StatusCreated, "RESULT_RECORDED")
	}

	establish := shipmenthttp.NewEstablishLabelManifestEndpoint(all, manifests.Operator)
	dispatch := shipmenthttp.NewDispatchLabelManifestEndpoint(all, manifests.Operator)
	establishment := func(manifest, transaction, parcel string) string {
		return `{"manifest":"` + manifest + `","channelAccount":"SYN-ACCT-USPS","labels":[{"transaction":"` + transaction + `","parcel":"` + parcel + `"}],` +
			`"handoverDate":"2026-12-03","entryPostalCode":"90745","origin":{"street":"1 SYN Hub Rd","city":"Carson","region":"CA","postalCode":"90745"}}`
	}

	// 连接器路：建立 → 发往渠道。
	established := post(t, establish, establishment("SYN-MF-1", "SYN-LT-MF-1", first), http.StatusCreated, "APPLIED")
	if established.Manifest == nil || established.Manifest.State != "ESTABLISHED" || established.Manifest.ServiceProvider != "SYN-PROVIDER-USPS" ||
		len(established.Manifest.Entries) != 1 || established.Manifest.Entries[0].Identifier != syntheticUSPSTracking {
		t.Fatalf("建立的清单 = %+v", established.Manifest)
	}
	if got := post(t, establish, establishment("SYN-MF-DUP", "SYN-LT-MF-1", first), http.StatusOK, "INPUT_NOT_ACCEPTED"); !strings.Contains(got.Refusal, "SYN-MF-1") {
		t.Fatalf("已列在清单上的面单再进一张：%q，want 点名 SYN-MF-1", got.Refusal)
	}
	sent := post(t, dispatch, `{"manifest":"SYN-MF-1"}`, http.StatusCreated, "RESULT_RECORDED")
	if sent.Disposition != "ACCEPTED" || sent.Manifest == nil || sent.Manifest.State != "ACCEPTED" || sent.Manifest.ChannelReference != "SYN-SCAN-0001" ||
		sent.Manifest.DocumentFormat != "PDF" || sent.Manifest.EnteredBy != "" {
		t.Fatalf("发往渠道的回执 = %+v / %+v", sent, sent.Manifest)
	}
	shipment, _ := scanFormRequest["shipment"].(map[string]any)
	numbers, _ := shipment["trackingNumbers"].([]any)
	from, _ := scanFormRequest["fromAddress"].(map[string]any)
	if len(numbers) != 1 || numbers[0] != syntheticUSPSTracking || scanFormRequest["mailingDate"] != "2026-12-03" ||
		scanFormRequest["entryFacilityZIPCode"] != "90745" || from["state"] != "CA" {
		t.Fatalf("对端收到的清单 = %+v", scanFormRequest)
	}
	digest := mustValue(t, shipmentdomain.NewLabelDocumentDigest, sent.Manifest.DocumentDigest)
	if body, found, err := labels.Documents.FindLabelDocument(t.Context(), mustValue(t, shipmentdomain.NewTenantID, tenant), digest); err != nil || !found || string(body.Bytes) != syntheticScanForm {
		t.Fatalf("清单文件本体 found=%v err=%v", found, err)
	}
	if got := post(t, dispatch, `{"manifest":"SYN-MF-1"}`, http.StatusOK, "STEP_REFUSED"); got.Step != "STATE_NOT_ADMITTED" || scanFormCalls.Load() != 1 {
		t.Fatalf("发过的清单再发 = %+v，对端被调 %d 次", got, scanFormCalls.Load())
	}

	// 手工路：建立之后照渠道回执录入结果并上传文件。
	post(t, establish, establishment("SYN-MF-2", "SYN-LT-MF-2", second), http.StatusCreated, "APPLIED")
	result := `{"manifest":"SYN-MF-2","accepted":true,"channelReference":"SYN-PORTAL-SCAN-7","observedAt":"` + time.Now().UTC().Add(-time.Minute).Format(time.RFC3339) +
		`","original":"SYN-PORTAL-RECEIPT-7","document":{"format":"PDF","body":"` + base64.StdEncoding.EncodeToString([]byte("%PDF-SYN-PORTAL-FORM")) + `"}}`
	if got := post(t, shipmenthttp.NewRecordLabelManifestResultEndpoint(operationOnly, manifests.Operator, time.Now), result, http.StatusForbidden, ""); got.Error == nil || got.Error.Code != "OPERATOR_NOT_GRANTED" {
		t.Fatalf("只持经办授予去录入结果 = %+v，want OPERATOR_NOT_GRANTED", got.Error)
	}
	entered := post(t, shipmenthttp.NewRecordLabelManifestResultEndpoint(all, manifests.Operator, time.Now), result, http.StatusCreated, "APPLIED")
	if entered.Manifest == nil || entered.Manifest.State != "ACCEPTED" || entered.Manifest.ChannelReference != "SYN-PORTAL-SCAN-7" ||
		entered.Manifest.Original != "SYN-PORTAL-RECEIPT-7" || !strings.Contains(entered.Manifest.EnteredBy, "SYN-OPERATOR-01") || entered.Manifest.DocumentDigest == "" {
		t.Fatalf("手工录入的回执 = %+v", entered.Manifest)
	}
	if scanFormCalls.Load() != 1 {
		t.Fatalf("手工路调了对端：%d 次", scanFormCalls.Load())
	}

	listed, err := manifests.Manifests.List(t.Context(), wholeTenantReadScope(t, tenant), 10)
	if err != nil || len(listed) != 2 || listed[0].Manifest.ID().String() != "SYN-MF-2" || listed[1].Manifest.ID().String() != "SYN-MF-1" {
		t.Fatalf("查看 = %d 张 %v", len(listed), err)
	}
}

// wholeTenantReadScope 是看得见 tenant 全部客户账户的读作用域：面单这一族的读口按客户可见范围收窄，证别的东西的用例用它。
func wholeTenantReadScope(t *testing.T, tenant string) shipmentdomain.ShipmentReadScope {
	t.Helper()
	reference, err := shipmentdomain.NewQueryScopeReference("test-whole-tenant")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := shipmentdomain.NewOperatorCustomerVisibilityScope(reference, mustValue(t, shipmentdomain.NewTenantID, tenant), true, nil)
	if err != nil {
		t.Fatal(err)
	}
	return scope
}
