package tfhttp_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件钉各履约口`未受理`时随答案带回的原因与那一格：光秃秃的 INPUT_NOT_ACCEPTED 让录入的人猜该改哪一格。
// 编排用真的，依赖只给到那条路走得到的为止；没给的依赖一旦被碰就是空指针，用例会当场炸，说明那条路不再早停。

// refusedOnTheWire 断言答案是 200 未受理，原因与那一格逐字相等。
func refusedOnTheWire(t *testing.T, name string, endpoint http.Handler, body, wantCause, wantField string) {
	t.Helper()
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, bearerRequest("t", body))
	var answer map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
		t.Fatalf("%s：译响应 %v（%s）", name, err, recorder.Body.String())
	}
	if recorder.Code != http.StatusOK || answer["outcome"] != "INPUT_NOT_ACCEPTED" {
		t.Fatalf("%s = %d %s, want 200 INPUT_NOT_ACCEPTED", name, recorder.Code, recorder.Body.String())
	}
	cause, _ := answer["cause"].(string)
	field, _ := answer["field"].(string)
	if cause != wantCause || field != wantField {
		t.Fatalf("%s 的原因与那一格 = %q / %q, want %q / %q", name, cause, field, wantCause, wantField)
	}
}

// Covers: 委托提交口未受理带原因与那一格——快照少一格点名那一格，提交时刻缺了说委托不全。
func TestTheCommissionSubmissionFaceNamesWhatIsNotAccepted(t *testing.T) {
	endpoint := commissionSubmissionEndpoint(t)
	fresh := strings.Replace(trunkCommissionBody, `"SYN-COMMISSION-01"`, `"SYN-COMMISSION-09"`, 1)
	refusedOnTheWire(t, "条件快照没填", endpoint, strings.Replace(fresh, `"SYN-CONDITIONS-01"`, `""`, 1), "没填条件快照", "conditions")
	refusedOnTheWire(t, "受托对象有空格", endpoint, strings.Replace(fresh, `["SYN-PARCEL-01"]`, `["SYN-PARCEL-01", ""]`, 1),
		"受托对象里有一格是空的", "members")
	refusedOnTheWire(t, "提交时刻没填", endpoint, strings.Replace(fresh, `"2026-10-19T08:00:00Z"`, `""`, 1),
		"委托不全：至少要有一个受托对象且不重复，提交时刻要写", "")
}

// Covers: 解除履约段采用口未受理带原因与那一格。
func TestTheWithdrawalFaceNamesWhatIsNotAccepted(t *testing.T) {
	endpoint := tfhttp.NewWithdrawSegmentCommissionAdoptionEndpoint(operatorIntake(t, authenticatorFake{}),
		application.NewWithdrawSegmentCommissionAdoptionHandler(application.WithdrawSegmentCommissionAdoptionDeps{}))
	refusedOnTheWire(t, "段没填", endpoint, `{"segment":"","commission":"SYN-COMMISSION-TRUNK-01","generation":1}`, "运输段标识不成立", "segment")
	refusedOnTheWire(t, "委托没填", endpoint, `{"segment":"SYN-SEG-SZX-SIN-01","commission":"","generation":1}`, "没填委托标识", "commission")
	refusedOnTheWire(t, "代次没点名", endpoint, `{"segment":"SYN-SEG-SZX-SIN-01","commission":"SYN-COMMISSION-TRUNK-01"}`,
		"要点名解除的是第几代采用（从 1 数起）", "generation")
}

// Covers: 委托协议换版口未受理带原因与那一格。
func TestTheRevisionFaceNamesWhatIsNotAccepted(t *testing.T) {
	endpoint := tfhttp.NewReviseCommissionAgreementEndpoint(operatorIntake(t, authenticatorFake{}),
		application.NewReviseCommissionAgreementHandler(application.ReviseCommissionAgreementDeps{}))
	body := func(commission, successor, basis string) string {
		return `{"commission":"` + commission + `","successorAgreementObject":"` + successor + `",` +
			`"successorAgreementVersion":"v3","appliesFrom":"2026-10-19T00:00:00Z","basis":"` + basis + `"}`
	}
	refusedOnTheWire(t, "委托没填", endpoint, body("", "SYN-SUPPLIER-01", "SYN-DECISION-01"), "没填委托标识", "commission")
	refusedOnTheWire(t, "后继协议没填", endpoint, body("SYN-COMMISSION-01", "", "SYN-DECISION-01"), "没填后继协议", "successorAgreementObject")
	refusedOnTheWire(t, "依据没填", endpoint, body("SYN-COMMISSION-01", "SYN-SUPPLIER-01", ""), "没填换版依据", "basis")
}

// Covers: 运输收费发生项失效口未受理带原因与那一格。
func TestTheInvalidationFaceNamesWhatIsNotAccepted(t *testing.T) {
	occurrences, key := occurrencesWithFirstVersion(t)
	endpoint := tfhttp.NewInvalidateChargeOccurrenceEndpoint(operatorIntake(t, authenticatorFake{}),
		application.NewInvalidateChargeOccurrenceHandler(application.InvalidateChargeOccurrenceDeps{
			Occurrences: occurrences,
			Scopes:      freeScopes{},
			Handoff:     discardHandoff{},
			Clock:       occurrenceRegistrationClock{at: time.Date(2026, 10, 21, 9, 0, 0, 0, time.UTC)},
		}))
	refusedOnTheWire(t, "发生项没填", endpoint, `{"occurrence":"","version":"V1","basis":"SYN-EVIDENCE-1"}`, "没填费用发生", "occurrence")
	refusedOnTheWire(t, "依据没填", endpoint, `{"occurrence":"`+key.Occurrence.String()+`","version":"V1","basis":""}`, "没填失效依据", "basis")
}

// Covers: 订舱答复的人工录入口未受理带原因与那一格（承运渠道那一口刻意不带，见 booking_faces_test.go）——订舱标识没填、订舱标识超长。
func TestTheManualBookingAnswerFaceNamesWhatIsNotAccepted(t *testing.T) {
	intake, err := tfhttp.NewOperatorDecisionIntake(authenticatorFake{})
	if err != nil {
		t.Fatal(err)
	}
	answerer := application.NewCommissionTransportHandler(application.CommissionTransportDeps{ManualAnswers: untouchedManualAnswers{}})
	endpoint := tfhttp.NewEnterBookingAnswerEndpoint(intake, answerer, func() time.Time { return time.Date(2026, 11, 13, 9, 0, 0, 0, time.UTC) })
	body := func(booking, answer string) string {
		return `{"booking":"` + booking + `","answer":"` + answer + `","outcome":"ACCEPTED","quantity":1,"decidedAt":"2026-11-13T08:00:00Z","original":"SYN-MAIL-1"}`
	}
	refusedOnTheWire(t, "订舱标识没填", endpoint, body("", "mail-1"), "订舱标识没填或写法不对", "booking")
	// 答复标识与原件的长短在入口就判（坏报文 400），走到编排的是订舱标识这一格：空着与超长各一条路。
	refusedOnTheWire(t, "订舱标识超长", endpoint, body(strings.Repeat("B", 600), "mail-1"), "订舱标识没填或写法不对", "booking")
}

// untouchedManualAnswers 是人工答复留痕册的替身：未受理各路走不到它，只为让编排认出这是装好了的人工录入口。
type untouchedManualAnswers struct {
	ports.ManualBookingAnswerLedger
}
