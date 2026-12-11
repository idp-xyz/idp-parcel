package main

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"go.idp.xyz/idp-bento-go/eventing"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch/dispatchhttp"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch/dispatchpg"
)

// 端点表上的字面量路径与 dispatchhttp 的路径常量是同一批；查阅挂查阅读，「重新投递」挂运营决定 ENVELOPE_REDELIVERY，都由本特性
// 自建 Intake。
func TestEventDeliveriesPathsMatchTheEndpointTable(t *testing.T) {
	declared := declaredEndpointLines()
	list, found := declared["/event-deliveries"]
	if "/event-deliveries" != dispatchhttp.ParkedPath || !found || !list.ownIntake || list.face.family != faceOperationsRead || list.method != http.MethodGet {
		t.Errorf("查阅行 = %+v", list)
	}
	redelivery, found := declared["/event-deliveries/redeliveries"]
	if "/event-deliveries/redeliveries" != dispatchhttp.RedeliveriesPath || !found || !redelivery.ownIntake ||
		redelivery.face.family != faceOperationDecision || redelivery.face.decision != accessidentity.DecisionEnvelopeRedelivery || redelivery.method != http.MethodPost {
		t.Errorf("重新投递行 = %+v", redelivery)
	}
}

// 事件投递两口接在操作者渠道上，对真库走一遍：查阅只认查阅读授予、只给本租户的停放；「重新投递」只认 ENVELOPE_REDELIVERY，
// 请求人取自信封；发行方未配置答未配置，没带令牌答凭证被拒。
func TestEventDeliveriesEndpointsAnswerFromTheOperatorChannel(t *testing.T) {
	db := documentNumberingDB(t)
	parked, err := dispatchpg.NewParkedDeliveries(db)
	if err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC().Add(-time.Hour)
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		return parked.Park(txCtx, dispatch.Abandonment{
			Delivery: eventing.Delivery{Envelope: eventing.Envelope{
				SpecVersion: eventing.SpecVersion, ID: "SYN-EVENT-1", Source: "idp-parcel/parcel-shipment",
				Type: "parcel_shipment.syn.event", Version: 1, Scope: "SYN-TENANT-01", Subject: "SYN-REQUEST-1",
				PartitionKey: "SYN-TENANT-01/SYN-REQUEST-1", OccurredAt: at, RecordedAt: at,
				ContentType: eventing.JSONContentType, Payload: []byte(`{}`),
			}},
			Code: "dispatch.publish_failed", Cause: errors.New("SYN 下游写库失败"), At: at,
		})
	}); err != nil {
		t.Fatalf("停放：%v", err)
	}
	reader, err := buildOperatorMinter(acceptingVerifier{}, operationsReaderRegister{}, admissionScopeUnset())
	if err != nil {
		t.Fatal(err)
	}
	redeliverer, err := buildOperatorMinter(acceptingVerifier{}, decisionRegister{kinds: []accessidentity.DecisionKind{accessidentity.DecisionEnvelopeRedelivery}}, admissionScopeUnset())
	if err != nil {
		t.Fatal(err)
	}
	unconfigured, err := buildOperatorMinter(accessidentity.UnconfiguredOperatorCredentialVerifier{}, operationsReaderRegister{}, admissionScopeUnset())
	if err != nil {
		t.Fatal(err)
	}
	handlers := func(minter *accessidentity.OperatorMinter) eventDeliveriesWiring {
		wiring, err := buildEventDeliveriesHandlers(db, minter)
		if err != nil {
			t.Fatal(err)
		}
		return wiring
	}
	const token = "presented.operator.token"
	const body = `{"source":"idp-parcel/parcel-shipment","eventId":"SYN-EVENT-1","reason":"SYN 下游已修好"}`

	listed := documentNumberingBody(t, documentNumberingRequest(t, handlers(reader).list, http.MethodGet, dispatchhttp.ParkedPath, token, ""))
	entries, _ := listed["entries"].([]any)
	if listed["outcome"] != "PARKED_DELIVERIES_LISTED" || len(entries) != 1 {
		t.Fatalf("查阅 = %v", listed)
	}
	if entry, _ := entries[0].(map[string]any); entry["status"] != "ABANDONED" || entry["lastError"] != "SYN 下游写库失败" {
		t.Fatalf("一行 = %v", entry)
	}

	refusals := []struct {
		name    string
		handler http.Handler
		method  string
		path    string
		token   string
		body    string
		status  int
		code    string
	}{
		{"list without a read grant", handlers(redeliverer).list, http.MethodGet, dispatchhttp.ParkedPath, token, "", http.StatusForbidden, "OPERATOR_NOT_GRANTED"},
		{"redelivery without the decision", handlers(reader).redelivery, http.MethodPost, dispatchhttp.RedeliveriesPath, token, body, http.StatusForbidden, "OPERATOR_NOT_GRANTED"},
		{"issuer unconfigured", handlers(unconfigured).list, http.MethodGet, dispatchhttp.ParkedPath, token, "", http.StatusForbidden, "ACCESS_CHANNEL_NOT_CONFIGURED"},
		{"no bearer token", handlers(redeliverer).redelivery, http.MethodPost, dispatchhttp.RedeliveriesPath, "", body, http.StatusUnauthorized, "OPERATOR_CREDENTIAL_REJECTED"},
	}
	for _, refusal := range refusals {
		response := documentNumberingRequest(t, refusal.handler, refusal.method, refusal.path, refusal.token, refusal.body)
		if response.Code != refusal.status || problemCode(t, response) != refusal.code {
			t.Errorf("%s: status %d body %s", refusal.name, response.Code, response.Body.String())
		}
	}

	scheduled := documentNumberingRequest(t, handlers(redeliverer).redelivery, http.MethodPost, dispatchhttp.RedeliveriesPath, token, body)
	if scheduled.Code != http.StatusAccepted {
		t.Fatalf("重新投递 = %d %s", scheduled.Code, scheduled.Body.String())
	}
	page, err := parked.ListParked(t.Context(), dispatch.ParkedQuery{Scope: "SYN-TENANT-01", Limit: 10})
	if err != nil || len(page.Entries) != 1 || page.Entries[0].Status != dispatch.ParkedWaiting ||
		page.Entries[0].RedeliveryReason != "SYN 下游已修好" || page.Entries[0].RedeliveryRequestedBy == "" {
		t.Fatalf("重新投递之后 = %+v / %v", page, err)
	}

	if _, err := buildEventDeliveriesHandlers(db, nil); err == nil {
		t.Fatal("nil minter was accepted")
	}
}
