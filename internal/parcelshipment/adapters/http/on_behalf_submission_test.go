package shipmenthttp_test

import (
	"errors"
	"strings"
	"testing"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// onBehalfDraft 把首方那份载荷改成代录的线格式：多两格——客户账户与所凭原件。
func onBehalfDraft(extra string) string {
	return strings.Replace(customerDraft, "{", "{\n  "+extra+",", 1)
}

const onBehalfEnvelope = `"customerAccountId": " SYN-ACCOUNT-02 ", "original": " SYN-MAIL-0001 "`

func onBehalfSubmissionIntake(t *testing.T, authenticator shipmenthttp.OperatorAuthenticator) *shipmenthttp.OnBehalfSubmissionIntake {
	t.Helper()
	intake, err := shipmenthttp.NewOnBehalfSubmissionIntake(authenticator, &permittingOwnershipDouble{revision: "SYN-REVISION-01"}, onBehalfClock{})
	if err != nil {
		t.Fatal(err)
	}
	return intake
}

// Covers: 运单代录的提交口（dox/decisions.md「运单代录」）——按「运单代录」这一种决定认证；租户取认证结果，客户账户取载荷
// 指名的那一个，来源是固定的代录来源（不是代录的那个人：两个人各录一遍同一张客户单要判成重放），来源请求键是接入请求标识；
// 留痕带代录人与去掉首尾空白的原件，委托标识留给编排答完再填。
func TestTheOnBehalfSubmissionIntakeTakesTheAccountFromThePayloadAndRecordsWhoAndOnWhat(t *testing.T) {
	var asked []shipmenthttp.OperatorDecision
	intake := onBehalfSubmissionIntake(t, decisionAuthenticator{asked: &asked})
	command, record, err := intake.IntakeSubmissionOnBehalf(t.Context(), onBehalfRequest("token", onBehalfDraft(onBehalfEnvelope)))
	if err != nil {
		t.Fatalf("代录提交：%v", err)
	}
	if len(asked) != 1 || asked[0] != shipmenthttp.OperatorDecisionShipmentRequestRecordOnBehalf {
		t.Fatalf("认证的决定 = %v, want 运单代录", asked)
	}
	identity := command.Identity
	if identity.TenantID().String() != decisionTenant || identity.CustomerAccountID().String() != "SYN-ACCOUNT-02" ||
		identity.Source().String() != shipmenthttp.OnBehalfSubmissionSource || identity.RequestKey().String() != customerAccessRequestID {
		t.Fatalf("来源身份 = %+v", identity)
	}
	if record.Kind != domain.OnBehalfSubmission || record.RecordedBy != decisionOperator || record.Original != "SYN-MAIL-0001" ||
		record.RequestKey != customerAccessRequestID || record.Parcel != "" || record.CustomerAccount.String() != "SYN-ACCOUNT-02" ||
		!record.RecordedAt.Equal(command.ReceivedAt) || record.ShipmentRequestID.String() != "" {
		t.Fatalf("留痕 = %+v", record)
	}
}

// Covers: 同一份内容经首方客户渠道与经代录进来，摘要是同一个——草案译成命令的那一段两边共用一只，原件与客户账户不进摘要。
func TestTheOnBehalfSubmissionDigestsTheSameContentAsTheCustomerChannel(t *testing.T) {
	onBehalf, _, err := onBehalfSubmissionIntake(t, decisionAuthenticator{}).IntakeSubmissionOnBehalf(
		t.Context(), onBehalfRequest("token", onBehalfDraft(onBehalfEnvelope)))
	if err != nil {
		t.Fatalf("代录提交：%v", err)
	}
	customer, err := newCustomerIntake(t, &customerAuthenticatorDouble{}, &permittingOwnershipDouble{revision: "SYN-REVISION-01"}).
		IntakeSubmission(t.Context(), draftRequest(customerDraft))
	if err != nil {
		t.Fatalf("首方提交：%v", err)
	}
	if onBehalf.PayloadDigest.String() != customer.PayloadDigest.String() {
		t.Fatalf("代录摘要 %q 与首方摘要 %q 不同", onBehalf.PayloadDigest, customer.PayloadDigest)
	}
	other, _, err := onBehalfSubmissionIntake(t, decisionAuthenticator{}).IntakeSubmissionOnBehalf(
		t.Context(), onBehalfRequest("token", onBehalfDraft(`"customerAccountId": "SYN-ACCOUNT-02", "original": "SYN-TICKET-0009"`)))
	if err != nil {
		t.Fatalf("换一份原件：%v", err)
	}
	if other.PayloadDigest.String() != onBehalf.PayloadDigest.String() {
		t.Fatal("原件进了内容摘要：换一份原件重录同一张单会被判成来源冲突")
	}
}

// Covers: 没给原件、没指名客户账户、没给接入请求标识、自报代录人或租户都立不成命令；没令牌答凭据被拒，且在读载荷之前。
func TestTheOnBehalfSubmissionIntakeRefusesWhatCannotBeRecorded(t *testing.T) {
	intake := onBehalfSubmissionIntake(t, decisionAuthenticator{})
	for name, probe := range map[string]struct {
		token string
		body  string
		want  error
	}{
		"没给原件":      {"token", onBehalfDraft(`"customerAccountId": "SYN-ACCOUNT-02", "original": "  "`), shipmenthttp.ErrMalformedRequest},
		"没指名客户账户":   {"token", onBehalfDraft(`"original": "SYN-MAIL-0001"`), shipmenthttp.ErrMalformedRequest},
		"没给接入请求标识":  {"token", strings.Replace(onBehalfDraft(onBehalfEnvelope), customerAccessRequestID, " ", 1), shipmenthttp.ErrMalformedRequest},
		"自报代录人":     {"token", onBehalfDraft(onBehalfEnvelope + `, "recordedBy": "mallory"`), shipmenthttp.ErrMalformedRequest},
		"自报租户":      {"token", onBehalfDraft(onBehalfEnvelope + `, "tenantId": "SYN-TENANT-99"`), shipmenthttp.ErrMalformedRequest},
		"没令牌不读载荷":   {"", "不是 JSON", shipmenthttp.ErrOperatorCredentialRejected},
		"载荷不是 JSON": {"token", "不是 JSON", shipmenthttp.ErrMalformedRequest},
	} {
		t.Run(name, func(t *testing.T) {
			_, _, err := intake.IntakeSubmissionOnBehalf(t.Context(), onBehalfRequest(probe.token, probe.body))
			if !errors.Is(err, probe.want) {
				t.Fatalf("err = %v, want %v", err, probe.want)
			}
		})
	}
}
