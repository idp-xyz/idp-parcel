package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: dox/decisions.md「产品形态」——面单渠道写链的运营六口在真库上经生产装配走一遍（没有渠道连接器的租户那条路）：
// 操作员照合同手工指名渠道依据建立答 201、留痕一条；原样再建答重放、不留第二条；提交前录结果答状态不允许；提交渠道答 201；
// 录结果不带原件是坏报文；带原件的结果答 201、交易定案、留痕第二条；后续动作答 201；择优建立在生产装配下如实停在择优那
// 一格（约束未配置）答 503；持经办授予的人去录结果答未授予。合成标识只记 `S`。
func TestLabelTransactionOperationsRunThroughTheProductionAssembly(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	operation, entry := accessidentity.DecisionLabelTransactionOperation, accessidentity.DecisionLabelChannelResultEntry
	registerOperationDecisionAdmission(t, db, isolatedSelfAuthority, operation, entry)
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
	both := intakesFor(operation, entry).shipment
	operationOnly := intakesFor(operation).shipment
	chain, err := buildLabelChannelOrchestration(db)
	if err != nil {
		t.Fatalf("装配面单渠道链：%v", err)
	}
	now := systemClock{}.Now

	type transactionBody struct {
		TransactionID string `json:"transactionId"`
		State         string `json:"state"`
	}
	type answer struct {
		Outcome     string           `json:"outcome"`
		Transaction *transactionBody `json:"transaction"`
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
	manualEntries := func(t *testing.T, transaction string) map[string]string {
		t.Helper()
		rows, err := pool.Query(t.Context(),
			`SELECT step, entered_by || '|' || original_ref FROM parcel_shipment.label_transaction_manual_entry WHERE tenant_id = 'SYN-TENANT-01' AND label_transaction_id = $1`, transaction)
		if err != nil {
			t.Fatalf("读留痕：%v", err)
		}
		defer rows.Close()
		entries := map[string]string{}
		for rows.Next() {
			var step, who string
			if err := rows.Scan(&step, &who); err != nil {
				t.Fatalf("读留痕：%v", err)
			}
			entries[step] = who
		}
		return entries
	}

	const transaction = "SYN-LT-OPS-1"
	const operator = "OPERATOR/https://id.syn.example/dex#SYN-OPERATOR-01"
	establishBody := `{"transaction":"` + transaction + `","parcels":["SYN-PARCEL-OPS-1","SYN-PARCEL-OPS-2"],"original":"SYN-CONTRACT-OPS/annex-2",` +
		`"basis":{"channelAccount":"SYN-ACCT-OPS","accountHolder":"SYN-HOLDER-OPS","channelServicer":"SYN-PROVIDER-OPS","settlementCounterparty":"SYN-COUNTERPARTY-OPS",` +
		`"contract":"SYN-CONTRACT-OPS","rate":"SYN-RATE-OPS/v1","responsibilityBasis":"SYN-RESOLUTION-OPS"}}`
	establish := shipmenthttp.NewEstablishLabelTransactionEndpoint(both, chain.Operator)
	if got := post(t, establish, establishBody, http.StatusCreated, "APPLIED"); got.Transaction == nil || got.Transaction.State != "ESTABLISHED" {
		t.Fatalf("建立回执 %+v", got.Transaction)
	}
	if entries := manualEntries(t, transaction); entries["ESTABLISHMENT"] != operator+"|SYN-CONTRACT-OPS/annex-2" || len(entries) != 1 {
		t.Fatalf("建立留痕 = %v", entries)
	}
	post(t, establish, establishBody, http.StatusOK, "ALREADY_APPLIED")
	if entries := manualEntries(t, transaction); len(entries) != 1 {
		t.Fatalf("重放后留痕 = %v，want 仍一条", entries)
	}

	resultBodyAt := func(observedAt, original string) string {
		return `{"transaction":"` + transaction + `","outcome":"SUCCEEDED","observedAt":"` + observedAt + `","original":"` + original + `",` +
			`"parcels":[{"parcel":"SYN-PARCEL-OPS-1","accepted":true,"identifier":"SYN-LABEL-OPS-1"},{"parcel":"SYN-PARCEL-OPS-2","accepted":true,"identifier":"SYN-LABEL-OPS-2"}]}`
	}
	record := shipmenthttp.NewRecordLabelChannelResultEndpoint(both, chain.Operator, now)
	post(t, record, resultBodyAt(now().UTC().Format(time.RFC3339Nano), "SYN-PORTAL-RECEIPT-OPS"), http.StatusOK, "STATE_NOT_ADMITTED")

	submit := shipmenthttp.NewSubmitLabelTransactionEndpoint(both, chain.Operator)
	if got := post(t, submit, `{"transaction":"`+transaction+`"}`, http.StatusCreated, "APPLIED"); got.Transaction.State != "SUBMITTED_TO_CHANNEL" {
		t.Fatalf("提交渠道后 state = %q", got.Transaction.State)
	}
	observedAt := now().UTC().Format(time.RFC3339Nano)
	if got := post(t, record, resultBodyAt(observedAt, ""), http.StatusBadRequest, ""); got.Error == nil || got.Error.Code != "MALFORMED_REQUEST" {
		t.Fatalf("不带原件 = %+v，want MALFORMED_REQUEST", got.Error)
	}
	if got := post(t, shipmenthttp.NewRecordLabelChannelResultEndpoint(operationOnly, chain.Operator, now), resultBodyAt(observedAt, "SYN-PORTAL-RECEIPT-OPS"),
		http.StatusForbidden, ""); got.Error == nil || got.Error.Code != "OPERATOR_NOT_GRANTED" {
		t.Fatalf("只持经办授予去录结果 = %+v，want OPERATOR_NOT_GRANTED", got.Error)
	}
	if got := post(t, record, resultBodyAt(observedAt, "SYN-PORTAL-RECEIPT-OPS"), http.StatusCreated, "APPLIED"); got.Transaction.State != "SUCCEEDED" {
		t.Fatalf("录结果后 state = %q", got.Transaction.State)
	}
	if entries := manualEntries(t, transaction); entries["CHANNEL_RESULT"] != operator+"|SYN-PORTAL-RECEIPT-OPS" || len(entries) != 2 {
		t.Fatalf("结果留痕 = %v", entries)
	}

	followUp := shipmenthttp.NewAppendLabelFollowUpActionEndpoint(both, chain.Operator, now)
	post(t, followUp, `{"transaction":"`+transaction+`","kind":"CHANNEL_VOID","parcels":["SYN-PARCEL-OPS-2"],"reason":"SYN-REASON-VOID","occurredAt":"`+now().UTC().Format(time.RFC3339Nano)+`"}`,
		http.StatusCreated, "APPLIED")

	selected := shipmenthttp.NewEstablishSelectedLabelTransactionEndpoint(both, chain.Operator, now)
	if got := post(t, selected, `{"transaction":"SYN-LT-OPS-SELECTED","parcels":["SYN-PARCEL-OPS-3"],"scope":"SYN-SCOPE-OPS","mapping":"SYN-MAPPING-OPS"}`,
		http.StatusServiceUnavailable, ""); got.Error == nil || got.Error.Code != "CHANNEL_SELECTION_STOPPED" {
		t.Fatalf("择优建立在未配置的生产装配下 = %+v，want CHANNEL_SELECTION_STOPPED", got.Error)
	}
}
