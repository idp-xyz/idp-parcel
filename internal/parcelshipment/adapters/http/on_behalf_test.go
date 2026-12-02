package shipmenthttp_test

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

type onBehalfClock struct{}

func (onBehalfClock) Now() time.Time { return time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC) }

func onBehalfIntake(t *testing.T, authenticator shipmenthttp.OperatorAuthenticator, targets ports.OperatorDecisionTargets) *shipmenthttp.OnBehalfIntake {
	t.Helper()
	intake, err := shipmenthttp.NewOnBehalfIntake(authenticator, targets, onBehalfClock{})
	if err != nil {
		t.Fatal(err)
	}
	return intake
}

func onBehalfRequest(token, body string) *http.Request {
	request := httptest.NewRequest(http.MethodPost, "/x", strings.NewReader(body))
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	return request
}

// Covers: 运单代录的撤回口（dox/decisions.md「运单代录」）——按「运单代录」这一种决定认证；委托按委托标识在租户里找，命令
// 指名的是它原提交的来源身份与当前版本；撤回请求自己的来源身份取委托的客户账户、代录的操作者与按委托铸的键；请求方写成
// 代录的操作者；留痕带代录人与去掉首尾空白的原件。没给原件、自报代录人、委托查不到、没令牌各答各的格。
func TestTheOnBehalfWithdrawalIntakeNamesTheStoredIdentityAndRecordsWhoAndOnWhat(t *testing.T) {
	var asked []shipmenthttp.OperatorDecision
	intake := onBehalfIntake(t, decisionAuthenticator{asked: &asked}, decisionTargets{})
	command, record, err := intake.IntakeWithdrawalOnBehalf(t.Context(), onBehalfRequest("token",
		`{"shipmentRequestId":"SHR-1","reason":"SYN-REASON-CUSTOMER-ASKED","original":"  SYN-MAIL-0001  "}`))
	if err != nil {
		t.Fatalf("代录撤回：%v", err)
	}
	if len(asked) != 1 || asked[0] != shipmenthttp.OperatorDecisionShipmentRequestRecordOnBehalf {
		t.Fatalf("认证的决定 = %v, want 运单代录", asked)
	}
	if command.Identity.Source().String() != "SYN-SOURCE" || command.Identity.RequestKey().String() != "SYN-KEY-01" ||
		command.ShipmentRequestID.String() != "SHR-1" || command.SubmissionVersion.String() != "SYN-VERSION-02" {
		t.Fatalf("命令没指名委托原提交的来源身份与当前版本：%+v", command)
	}
	own := command.WithdrawalIdentity
	if own.TenantID().String() != decisionTenant || own.CustomerAccountID().String() != "SYN-ACCOUNT-01" ||
		own.Source().String() != decisionOperator || own.RequestKey().String() != "withdrawal-on-behalf:SHR-1" {
		t.Fatalf("撤回请求自己的来源身份 = %+v", own)
	}
	if !command.Requester.RecordedOnBehalf() || !strings.HasSuffix(command.Requester.String(), decisionOperator) {
		t.Fatalf("请求方 = %q, want 代录的操作者", command.Requester)
	}
	if record.Kind != domain.OnBehalfWithdrawal || record.RecordedBy != decisionOperator || record.Original != "SYN-MAIL-0001" ||
		record.RequestKey != "withdrawal-on-behalf:SHR-1" || record.Parcel != "" || record.CustomerAccount.String() != "SYN-ACCOUNT-01" ||
		!record.RecordedAt.Equal(onBehalfClock{}.Now()) {
		t.Fatalf("留痕 = %+v", record)
	}

	for name, probe := range map[string]struct {
		intake *shipmenthttp.OnBehalfIntake
		token  string
		body   string
		want   error
	}{
		"没给原件":  {intake, "token", `{"shipmentRequestId":"SHR-1","reason":"R","original":"  "}`, shipmenthttp.ErrMalformedRequest},
		"没给原因":  {intake, "token", `{"shipmentRequestId":"SHR-1","reason":" ","original":"O"}`, shipmenthttp.ErrMalformedRequest},
		"自报代录人": {intake, "token", `{"shipmentRequestId":"SHR-1","reason":"R","original":"O","recordedBy":"mallory"}`, shipmenthttp.ErrMalformedRequest},
		"没令牌":   {intake, "", `{"shipmentRequestId":"SHR-1","reason":"R","original":"O"}`, shipmenthttp.ErrOperatorCredentialRejected},
		"委托查不到": {onBehalfIntake(t, decisionAuthenticator{}, decisionTargets{missing: true}), "token", `{"shipmentRequestId":"SHR-1","reason":"R","original":"O"}`, shipmenthttp.ErrShipmentRequestNotVisible},
	} {
		if _, _, err := probe.intake.IntakeWithdrawalOnBehalf(t.Context(), onBehalfRequest(probe.token, probe.body)); !errors.Is(err, probe.want) {
			t.Errorf("%s：err = %v, want %v", name, err, probe.want)
		}
	}
}

// Covers: 运单代录的取消口——一次指名一件包裹；命令指名委托原提交的来源身份，账户取那份委托的客户账户，请求方写成代录的
// 操作者，请求时刻取载荷里客户提出的时刻；留痕的键是原提交的请求键加包裹。未来的请求时刻、没给原件、包裹立不起来不受理。
func TestTheOnBehalfCancellationIntakeNamesOneParcelAndRecordsWhoAndOnWhat(t *testing.T) {
	intake := onBehalfIntake(t, decisionAuthenticator{}, decisionTargets{})
	command, record, err := intake.IntakeCancellationOnBehalf(t.Context(), onBehalfRequest("token",
		`{"shipmentRequestId":"SHR-1","parcelId":"DPCL-1","reason":"SYN-REASON-CUSTOMER-ASKED","requestedAt":"2026-12-01T07:30:00Z","original":"SYN-TICKET-77"}`))
	if err != nil {
		t.Fatalf("代录取消：%v", err)
	}
	if command.Identity.RequestKey().String() != "SYN-KEY-01" || command.ShipmentRequestID.String() != "SHR-1" ||
		command.CustomerAccount.String() != "SYN-ACCOUNT-01" || command.Parcel.String() != "DPCL-1" ||
		!command.Requester.RecordedOnBehalf() || !command.RequestedAt.Equal(time.Date(2026, 12, 1, 7, 30, 0, 0, time.UTC)) {
		t.Fatalf("取消命令 = %+v", command)
	}
	if command.Requester.IsCustomerAccount(command.CustomerAccount) {
		t.Fatal("代录的请求方被读成了客户账户本人")
	}
	if record.Kind != domain.OnBehalfParcelCancellation || record.RequestKey != "SYN-KEY-01" || record.Parcel != "DPCL-1" ||
		record.RecordedBy != decisionOperator || record.Original != "SYN-TICKET-77" {
		t.Fatalf("留痕 = %+v", record)
	}
	for name, body := range map[string]string{
		"未来的请求时刻": `{"shipmentRequestId":"SHR-1","parcelId":"DPCL-1","reason":"R","requestedAt":"2026-12-01T09:00:00Z","original":"O"}`,
		"没给原件":    `{"shipmentRequestId":"SHR-1","parcelId":"DPCL-1","reason":"R","requestedAt":"2026-12-01T07:30:00Z","original":""}`,
		"包裹立不起来":  `{"shipmentRequestId":"SHR-1","parcelId":" ","reason":"R","requestedAt":"2026-12-01T07:30:00Z","original":"O"}`,
	} {
		if _, _, err := intake.IntakeCancellationOnBehalf(t.Context(), onBehalfRequest("token", body)); !errors.Is(err, shipmenthttp.ErrMalformedRequest) {
			t.Errorf("%s：err = %v, want 坏载荷", name, err)
		}
	}
}

// Covers: 代录只办代录人看得见的客户账户（dox/decisions.md「运单代录」）——撤回、取消、补充指名的委托属于看不见的客户时，
// 与委托查不到同答不可见，而不是没有授予（缺的是客户可见范围，不是「运单代录」）；没授任何客户可见范围是什么都看不见，
// 不是全部；点名看得见这个客户的照常受理。
func TestOnBehalfIntakesOnlyActForCustomersTheOperatorSees(t *testing.T) {
	withdrawal := `{"shipmentRequestId":"SHR-1","reason":"SYN-REASON-CUSTOMER-ASKED","original":"SYN-MAIL-0001"}`
	cancellation := `{"shipmentRequestId":"SHR-1","parcelId":"DPCL-1","reason":"R","requestedAt":"2026-12-01T07:30:00Z","original":"O"}`
	supplement := `{"shipmentRequestId":"SHR-1","basisSubmissionVersionId":"SYN-VERSION-01","original":"O","recipient":{"postalCode":"018000"}}`
	stored := storedRequests{request: submittedRequestAwaitingSupplement(t)}
	for name, probe := range map[string]struct {
		sees    []string
		refused bool
	}{
		"只看得见别的客户": {[]string{"SYN-ACCOUNT-09"}, true},
		"什么都没授":    {[]string{}, true},
		"点名看得见":    {[]string{"SYN-ACCOUNT-09", "SYN-ACCOUNT-01"}, false},
	} {
		authenticator := decisionAuthenticator{sees: probe.sees}
		intake := onBehalfIntake(t, authenticator, decisionTargets{})
		supplements, err := shipmenthttp.NewOnBehalfSupplementIntake(authenticator, decisionTargets{}, stored, onBehalfClock{})
		if err != nil {
			t.Fatal(err)
		}
		_, _, withdrawErr := intake.IntakeWithdrawalOnBehalf(t.Context(), onBehalfRequest("token", withdrawal))
		_, _, cancelErr := intake.IntakeCancellationOnBehalf(t.Context(), onBehalfRequest("token", cancellation))
		_, _, supplementErr := supplements.IntakeSupplementOnBehalf(t.Context(), onBehalfRequest("token", supplement))
		for face, got := range map[string]error{"撤回": withdrawErr, "取消": cancelErr, "补充": supplementErr} {
			if probe.refused && (!errors.Is(got, shipmenthttp.ErrShipmentRequestNotVisible) || errors.Is(got, shipmenthttp.ErrOperatorNotGranted)) {
				t.Errorf("%s·%s：err = %v, want 与委托查不到同答不可见", name, face, got)
			}
			if !probe.refused && got != nil {
				t.Errorf("%s·%s：err = %v, want 受理", name, face, got)
			}
		}
	}
}
