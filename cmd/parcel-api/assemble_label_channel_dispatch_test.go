package main

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	shipmentdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// syntheticUSPS 是照 USPS APIs v3 公开形状写的合成对端（证据层级 S）：令牌、付款授权、买面单、作废四个口。它只给本文件的
// 装配测试当本机回环上的对端用；适配器自己的处置判定在 adapters/channel/usps 的测试里证。
type syntheticUSPS struct {
	labelStatus atomic.Int32
	labelCalls  atomic.Int32
	voidCalls   atomic.Int32
}

const (
	syntheticUSPSTracking = "9400100000000000000001"
	syntheticUSPSLabel    = "%PDF-1.4 synthetic usps label"
)

func (peer *syntheticUSPS) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /oauth2/v3/token", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["client_id"] != "SYN-CLIENT" || body["client_secret"] != "SYN-SECRET" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"access_token":"SYN-TOKEN","expires_in":3600}`))
	})
	mux.HandleFunc("POST /payments/v3/payment-authorization", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"paymentAuthorizationToken":"SYN-PAY"}`))
	})
	mux.HandleFunc("POST /labels/v3/label", func(w http.ResponseWriter, r *http.Request) {
		peer.labelCalls.Add(1)
		if r.Header.Get("X-Payment-Authorization-Token") != "SYN-PAY" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if status := int(peer.labelStatus.Load()); status != 0 && status != http.StatusOK {
			w.WriteHeader(status)
			return
		}
		image := base64.StdEncoding.EncodeToString([]byte(syntheticUSPSLabel))
		_, _ = w.Write([]byte(`{"labelMetadata":{"trackingNumber":"` + syntheticUSPSTracking + `"},"labelImage":"` + image + `"}`))
	})
	mux.HandleFunc("DELETE /labels/v3/label/{tracking}", func(w http.ResponseWriter, r *http.Request) {
		peer.voidCalls.Add(1)
		if r.PathValue("tracking") != syntheticUSPSTracking {
			w.WriteHeader(http.StatusNotFound)
		}
	})
	return mux
}

// labelContentShape 给夹具委托带上面单要的几段：寄收件两方的地址要素，weighed 指名的各件一张只带重量的画像（没指名的那件
// 没有画像，证缺格）。
func labelContentShape(t *testing.T, weighed ...string) func(*shipmentdomain.SubmitShipmentRequestSpec) {
	t.Helper()
	elementsOf := func(group shipmentdomain.SourceDataGroupReference, values map[shipmentdomain.AddressElementName]string) shipmentdomain.AddressElements {
		entries := make([]shipmentdomain.CanonicalContentEntry, 0, len(values))
		for element, value := range values {
			entry, err := shipmentdomain.NewCanonicalContentEntry(shipmentdomain.AddressElementEntryName(group, element), value)
			if err != nil {
				t.Fatalf("地址要素条目：%v", err)
			}
			entries = append(entries, entry)
		}
		return shipmentdomain.AddressElementsOf(group, entries)
	}
	sender := elementsOf(shipmentdomain.SenderPlaceDataGroup(), map[shipmentdomain.AddressElementName]string{
		shipmentdomain.NameElement: "SYN Hub", shipmentdomain.CompanyElement: "SYN Logistics", shipmentdomain.Street1Element: "1 Hub Rd",
		shipmentdomain.CityElement: "Carson", shipmentdomain.RegionElement: "CA", shipmentdomain.PostalCodeElement: "90745",
		shipmentdomain.CountryCodeElement: "US",
	})
	recipient := elementsOf(shipmentdomain.DeliveryPlaceDataGroup(), map[shipmentdomain.AddressElementName]string{
		shipmentdomain.NameElement: "SYN Recipient", shipmentdomain.Street1Element: "2 Analytical Ave", shipmentdomain.Street2Element: "Apt 3",
		shipmentdomain.CityElement: "Austin", shipmentdomain.RegionElement: "TX", shipmentdomain.PostalCodeElement: "73301-0001",
		shipmentdomain.CountryCodeElement: "US", shipmentdomain.PhoneElement: "5125550100",
	})
	var profiles []shipmentdomain.DeclaredParcelProfile
	for _, parcel := range weighed {
		weight, err := shipmentdomain.NewDeclaredWeight(
			mustValue(t, shipmentdomain.NewMeasurementValue, "0.5"), mustValue(t, shipmentdomain.NewMeasurementUnitReference, "kg"))
		if err != nil {
			t.Fatalf("申报重量：%v", err)
		}
		measurement, err := shipmentdomain.NewDeclaredMeasurement(weight, shipmentdomain.DeclaredDimensions{})
		if err != nil {
			t.Fatalf("申报测量：%v", err)
		}
		profile, err := shipmentdomain.NewDeclaredParcelProfile(mustValue(t, shipmentdomain.NewDeclaredParcelID, parcel), measurement)
		if err != nil {
			t.Fatalf("成员画像：%v", err)
		}
		profiles = append(profiles, profile)
	}
	return func(spec *shipmentdomain.SubmitShipmentRequestSpec) {
		spec.Profiles = profiles
		spec.Elements = shipmentdomain.NewDeclaredAddressElements(sender, recipient)
	}
}

// Covers: 纯末端那条线连接器一路（dox/work.md「在做」）在真库上经生产装配、对着本机回环上的合成 USPS 对端走一遍：渠道账号
// 没登渠道端点时发往渠道答未配置、交易不动；登记渠道端点要它自己那一种授予、凭据变量名必带前缀与本租户的租户段；端点登了而凭据变量在运行
// 环境里没有值仍答未配置；配齐之后发往渠道买到面单——
// 交易定案、跟踪号成逐件面单号、面单文件落本体能读回；重发被状态门挡住、渠道不再被调；在渠道上作废记下`渠道作废`、再点一次
// 不再调渠道；渠道说不清的那一笔标`结果不确定`、USPS 没有查询口如实答交人对账；委托资料缺重量的那一笔拦在发起之前。
func TestLabelChannelDispatchRunsThroughTheProductionAssemblyAgainstASyntheticUSPS(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	operation, registration := accessidentity.DecisionLabelTransactionOperation, accessidentity.DecisionLabelChannelEndpointRegistration
	registerOperationDecisionAdmission(t, db, isolatedSelfAuthority, operation, registration)
	admission, err := buildAdmissionScope(db, isolatedSelfAuthority)
	if err != nil {
		t.Fatal(err)
	}
	intakesFor := func(kinds ...accessidentity.DecisionKind) operatorDecisionIntakes {
		t.Helper()
		minter, err := buildOperatorMinter(acceptingVerifier{}, decisionRegister{kinds: kinds}, admission)
		if err != nil {
			t.Fatal(err)
		}
		decisions, err := buildOperatorDecisionIntakes(minter, unwiredDecisionTargets{}, operatorChannelParcels{})
		if err != nil {
			t.Fatal(err)
		}
		return decisions
	}
	both := intakesFor(operation, registration).shipment
	operationOnly := intakesFor(operation).shipment
	chain, err := buildLabelChannelOrchestration(db)
	if err != nil {
		t.Fatalf("装配面单渠道链：%v", err)
	}

	const tenant = "SYN-TENANT-01"
	const weighed, alsoWeighed, unweighed = "SYN-PARCEL-LC-RES", "SYN-PARCEL-LC-2", "SYN-PARCEL-LC-3"
	saveAcceptedLabelChannelRequestFor(t, db, tenant, labelContentShape(t, weighed, alsoWeighed), alsoWeighed, unweighed)

	peer := &syntheticUSPS{}
	server := httptest.NewServer(peer.handler())
	defer server.Close()
	t.Setenv("IDP_PARCEL_LABEL_SYN_TENANT_01__USPS", "")

	type documentBody struct {
		Digest     string `json:"digest"`
		BodyStored bool   `json:"bodyStored"`
		Format     string `json:"format"`
	}
	type transactionBody struct {
		State         string `json:"state"`
		ParcelResults []struct {
			Accepted   bool   `json:"accepted"`
			Identifier string `json:"identifier"`
		} `json:"parcelResults"`
		FollowUps []struct {
			Kind string `json:"kind"`
		} `json:"followUpActions"`
		Documents []documentBody `json:"labelDocuments"`
	}
	type answer struct {
		Outcome     string           `json:"outcome"`
		Disposition string           `json:"disposition"`
		Step        string           `json:"stepOutcome"`
		Missing     []string         `json:"missing"`
		Transaction *transactionBody `json:"transaction"`
		Endpoint    *struct {
			Kind     string `json:"kind"`
			Revision int64  `json:"revision"`
		} `json:"endpoint"`
		Error *struct {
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
	establish := shipmenthttp.NewEstablishLabelTransactionEndpoint(both, chain.Operator)
	establishFor := func(transaction, parcel string) {
		t.Helper()
		post(t, establish, `{"transaction":"`+transaction+`","parcels":["`+parcel+`"],`+
			`"basis":{"channelAccount":"SYN-ACCT-USPS","accountHolder":"SYN-HOLDER-USPS","channelServicer":"SYN-PROVIDER-USPS","settlementCounterparty":"SYN-COUNTERPARTY-USPS",`+
			`"contract":"SYN-CONTRACT-USPS","rate":"SYN-RATE-USPS/v1","responsibilityBasis":"SYN-RESOLUTION-USPS"}}`, http.StatusCreated, "APPLIED")
	}
	dispatch := shipmenthttp.NewDispatchLabelToChannelEndpoint(both, chain.Channel)
	settle := shipmenthttp.NewSettleLabelSubmissionEndpoint(both, chain.Channel)
	void := shipmenthttp.NewVoidLabelAtChannelEndpoint(both, chain.Channel)
	step := func(transaction string) string { return `{"transaction":"` + transaction + `"}` }

	// 没登渠道端点：未配置，交易不动，对端零次调用。
	establishFor("SYN-LT-USPS-1", weighed)
	if got := post(t, dispatch, step("SYN-LT-USPS-1"), http.StatusOK, "CHANNEL_NOT_CONFIGURED"); got.Transaction == nil || got.Transaction.State != "ESTABLISHED" {
		t.Fatalf("未配置时的交易 = %+v", got.Transaction)
	}

	// 登记渠道端点：另一种授予；凭据变量名必带前缀与本租户的租户段，别的租户的变量指名不了。
	registrationBody := func(credentialVar string) string {
		return `{"channelAccount":"SYN-ACCT-USPS","kind":"usps","endpoint":"` + server.URL + `","credentialVar":"` + credentialVar + `","timeoutMs":5000,` +
			`"settings":{"mailClass":"USPS_GROUND_ADVANTAGE","rateIndicator":"SP","processingCategory":"MACHINABLE","CRID":"SYN-CRID","MID":"SYN-MID","accountType":"EPS","accountNumber":"SYN-EPS"}}`
	}
	if got := post(t, shipmenthttp.NewRegisterLabelChannelEndpointEndpoint(operationOnly, chain.Channel), registrationBody("IDP_PARCEL_LABEL_SYN_TENANT_01__USPS"),
		http.StatusForbidden, ""); got.Error == nil || got.Error.Code != "OPERATOR_NOT_GRANTED" {
		t.Fatalf("只持经办授予去登记端点 = %+v，want OPERATOR_NOT_GRANTED", got.Error)
	}
	register := shipmenthttp.NewRegisterLabelChannelEndpointEndpoint(both, chain.Channel)
	if got := post(t, register, registrationBody("DATABASE_URL"), http.StatusBadRequest, ""); got.Error == nil || got.Error.Code != "MALFORMED_REQUEST" {
		t.Fatalf("不带前缀的凭据变量名 = %+v，want MALFORMED_REQUEST", got.Error)
	}
	if got := post(t, register, registrationBody("IDP_PARCEL_LABEL_SYN_TENANT_02__USPS"), http.StatusBadRequest, ""); got.Error == nil || got.Error.Code != "MALFORMED_REQUEST" {
		t.Fatalf("指名别的租户的凭据变量 = %+v，want MALFORMED_REQUEST", got.Error)
	}
	if got := post(t, register, registrationBody("IDP_PARCEL_LABEL_SYN_TENANT_01__USPS"), http.StatusCreated, "REGISTERED"); got.Endpoint == nil || got.Endpoint.Kind != "USPS" || got.Endpoint.Revision != 1 {
		t.Fatalf("登记回执 = %+v", got.Endpoint)
	}
	listed, err := chain.Endpoints.ListCurrent(t.Context(), mustValue(t, shipmentdomain.NewTenantID, tenant))
	if err != nil || len(listed) != 1 || listed[0].Endpoint.CredentialVar() != "IDP_PARCEL_LABEL_SYN_TENANT_01__USPS" || listed[0].RegisteredBy != "OPERATOR/https://id.syn.example/dex#SYN-OPERATOR-01" {
		t.Fatalf("登记册 = %+v err=%v", listed, err)
	}

	// 端点登了、凭据变量在运行环境里还没有值：仍是未配置，缺的那一格列出来，交易不动、对端零次调用。
	if got := post(t, dispatch, step("SYN-LT-USPS-1"), http.StatusOK, "CHANNEL_NOT_CONFIGURED"); len(got.Missing) != 1 || got.Missing[0] != "credential variable IDP_PARCEL_LABEL_SYN_TENANT_01__USPS" ||
		got.Transaction == nil || got.Transaction.State != "ESTABLISHED" || peer.labelCalls.Load() != 0 {
		t.Fatalf("凭据没配时 = %+v", got)
	}
	t.Setenv("IDP_PARCEL_LABEL_SYN_TENANT_01__USPS", "SYN-CLIENT:SYN-SECRET")

	// 买到面单：交易定案，跟踪号成面单号，面单文件落本体。
	bought := post(t, dispatch, step("SYN-LT-USPS-1"), http.StatusCreated, "RESULT_RECORDED")
	if bought.Disposition != "ACCEPTED" || bought.Transaction == nil || bought.Transaction.State != "SUCCEEDED" ||
		len(bought.Transaction.ParcelResults) != 1 || bought.Transaction.ParcelResults[0].Identifier != syntheticUSPSTracking ||
		len(bought.Transaction.Documents) != 1 || !bought.Transaction.Documents[0].BodyStored || bought.Transaction.Documents[0].Format != "PDF" {
		t.Fatalf("买到面单的回执 = %+v / %+v", bought, bought.Transaction)
	}
	digest := mustValue(t, shipmentdomain.NewLabelDocumentDigest, bought.Transaction.Documents[0].Digest)
	if body, found, err := chain.Documents.FindLabelDocument(t.Context(), mustValue(t, shipmentdomain.NewTenantID, tenant), digest); err != nil || !found || string(body.Bytes) != syntheticUSPSLabel {
		t.Fatalf("面单本体 found=%v err=%v", found, err)
	}
	if got := post(t, dispatch, step("SYN-LT-USPS-1"), http.StatusOK, "STEP_REFUSED"); got.Step != "STATE_NOT_ADMITTED" || peer.labelCalls.Load() != 1 {
		t.Fatalf("重发 = %+v，对端被调 %d 次，want 被状态门挡住、仍一次", got, peer.labelCalls.Load())
	}

	// 在渠道上作废：记下`渠道作废`；再点一次不再调渠道。
	voidBody := `{"transaction":"SYN-LT-USPS-1","parcel":"` + weighed + `","reason":"SYN-REASON-VOID"}`
	if got := post(t, void, voidBody, http.StatusCreated, "VOID_RECORDED"); got.Transaction == nil || len(got.Transaction.FollowUps) != 1 || got.Transaction.FollowUps[0].Kind != "CHANNEL_VOID" {
		t.Fatalf("作废回执 = %+v", got.Transaction)
	}
	post(t, void, voidBody, http.StatusOK, "VOID_ALREADY_RECORDED")
	if peer.voidCalls.Load() != 1 {
		t.Fatalf("对端作废被调 %d 次，want 1", peer.voidCalls.Load())
	}
	post(t, void, `{"transaction":"SYN-LT-USPS-1","parcel":"`+alsoWeighed+`","reason":"SYN-REASON-VOID"}`, http.StatusOK, "NO_ACCEPTED_LABEL")

	// 渠道说不清：标结果不确定、不重发；USPS 没有查询口，交人对账。
	establishFor("SYN-LT-USPS-2", alsoWeighed)
	peer.labelStatus.Store(http.StatusServiceUnavailable)
	if got := post(t, dispatch, step("SYN-LT-USPS-2"), http.StatusCreated, "RESULT_UNCERTAIN"); got.Transaction == nil || got.Transaction.State != "RESULT_UNCERTAIN" {
		t.Fatalf("说不清的回执 = %+v", got.Transaction)
	}
	peer.labelStatus.Store(http.StatusOK)
	calls := peer.labelCalls.Load()
	if got := post(t, settle, step("SYN-LT-USPS-2"), http.StatusOK, "QUERY_NOT_OFFERED_BY_CHANNEL"); got.Transaction == nil || got.Transaction.State != "RESULT_UNCERTAIN" {
		t.Fatalf("收口回执 = %+v", got.Transaction)
	}
	post(t, dispatch, step("SYN-LT-USPS-2"), http.StatusOK, "STEP_REFUSED")
	if peer.labelCalls.Load() != calls {
		t.Fatal("结果不确定的交易被重发了")
	}

	// 委托资料缺重量：拦在发起之前，交易不动。
	establishFor("SYN-LT-USPS-3", unweighed)
	incomplete := post(t, dispatch, step("SYN-LT-USPS-3"), http.StatusOK, "CONTENT_INCOMPLETE")
	if len(incomplete.Missing) != 1 || incomplete.Missing[0] != "parcel "+unweighed+" weight" || incomplete.Transaction == nil || incomplete.Transaction.State != "ESTABLISHED" || peer.labelCalls.Load() != calls {
		t.Fatalf("缺格回执 = %+v", incomplete)
	}
}
