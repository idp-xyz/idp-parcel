package partycommercial_test

import (
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

func operatorDecisionIdentity(t *testing.T) psdomain.SourceIdentity {
	t.Helper()
	identity, err := psdomain.NewSourceIdentity(
		mustID(t, psdomain.NewTenantID, "SYN-TENANT-01"), mustID(t, psdomain.NewCustomerAccountID, "SYN-ACCOUNT-01"),
		mustID(t, psdomain.NewSource, "SYN-SOURCE-A"), mustID(t, psdomain.NewSourceRequestKey, "SYN-KEY-1"))
	if err != nil {
		t.Fatal(err)
	}
	return identity
}

// assertOperatorDecisionRequest 核两份映射共有的那几格：法人与范围取自解析键登记行，等级是产品常量，时点取时钟，
// 请求方是询问里的操作者、代委托身份上的客户账户。
func assertOperatorDecisionRequest(t *testing.T, got pcdomain.AuthorizationRequest, action pcdomain.AuthorizedAction, operator string, at time.Time) {
	t.Helper()
	if got.Action() != action || got.LegalEntity().String() != "SYN-LE-01" || got.Scope().String() != "SYN-SCOPE-01" ||
		got.Level().String() != "OPERATION_DECISION_HOLDER" || !got.At().Equal(at) {
		t.Fatalf("请求 = %s 法人 %q 范围 %q 等级 %q 时点 %s", got.Action(), got.LegalEntity(), got.Scope(), got.Level(), got.At())
	}
	requester, named := got.Requester()
	role, byOperator := requester.OperatorRole()
	if !named || !byOperator || role.String() != operator || requester.CustomerAccount().String() != "SYN-ACCOUNT-01" {
		t.Fatalf("请求方 = %+v（named=%v byOperator=%v），want 操作者 %q 代 SYN-ACCOUNT-01", requester, named, byOperator, operator)
	}
}

// Covers: 操作者完成人工复核时的商业坐标映射——法人与范围取自解析键登记行，等级是产品常量 OPERATION_DECISION_HOLDER，
// 原因是产品常量，证据原样取询问里的复核证据，时点取时钟；没登记解析键即「折不出来」，不拿别的顶。
func TestOperatorManualReviewRequestComesFromTheResolutionKeyAndTheProductConstant(t *testing.T) {
	now := time.Date(2026, 9, 2, 8, 0, 0, 0, time.UTC)
	row := adapter.ResolutionKeyRow{TenantID: "SYN-TENANT-01", CustomerAccountID: "SYN-ACCOUNT-01", Scope: "SYN-SCOPE-01", LegalEntity: "SYN-LE-01"}
	query := psports.ManualReviewAuthorizationQuery{
		Identity:          operatorDecisionIdentity(t),
		ShipmentRequestID: mustID(t, psdomain.NewShipmentRequestID, "SHR-1"),
		SubmissionVersion: mustID(t, psdomain.NewSubmissionVersionID, "SUBV-1"),
		Reviewer:          mustID(t, psdomain.NewReviewerReference, "SYN-ISSUER#SYN-OPERATOR-01"),
		Evidence:          mustID(t, psdomain.NewReviewEvidenceReference, "SYN-REVIEW-EVIDENCE-1"),
	}
	source, err := adapter.NewOperatorManualReviewRequestSource(keyStoreDouble{row: row, found: true}, fixedClock{at: now})
	if err != nil {
		t.Fatal(err)
	}
	got, formed, err := source.FormAuthorizationRequest(t.Context(), query)
	if err != nil || !formed {
		t.Fatalf("formed=%v err=%v", formed, err)
	}
	assertOperatorDecisionRequest(t, got, pcdomain.ManualReviewAction, "SYN-ISSUER#SYN-OPERATOR-01", now)
	if got.Reason().String() != "MANUAL_REVIEW_COMPLETION" || got.Evidence().String() != "SYN-REVIEW-EVIDENCE-1" {
		t.Fatalf("原因 %q 证据 %q", got.Reason(), got.Evidence())
	}

	absent, err := adapter.NewOperatorManualReviewRequestSource(keyStoreDouble{}, fixedClock{at: now})
	if err != nil {
		t.Fatal(err)
	}
	if _, formed, err := absent.FormAuthorizationRequest(t.Context(), query); err != nil || formed {
		t.Fatalf("没登记解析键：formed=%v err=%v, want 折不出来", formed, err)
	}
}

// Covers: 操作者主动拒绝时的商业坐标映射——法人、范围、等级、时点同复核那一份，动作是主动拒绝，原因原样取询问里的结构化
// 拒绝原因，证据指向被拒绝的那一份提交版本；没登记解析键即「折不出来」。
func TestOperatorActiveRejectionRequestComesFromTheResolutionKeyAndTheProductConstant(t *testing.T) {
	now := time.Date(2026, 9, 2, 8, 0, 0, 0, time.UTC)
	row := adapter.ResolutionKeyRow{TenantID: "SYN-TENANT-01", CustomerAccountID: "SYN-ACCOUNT-01", Scope: "SYN-SCOPE-01", LegalEntity: "SYN-LE-01"}
	query := psports.ActiveRejectionAuthorizationQuery{
		Identity:          operatorDecisionIdentity(t),
		ShipmentRequestID: mustID(t, psdomain.NewShipmentRequestID, "SHR-1"),
		SubmissionVersion: mustID(t, psdomain.NewSubmissionVersionID, "SUBV-1"),
		Decider:           mustID(t, psdomain.NewDeciderReference, "SYN-ISSUER#SYN-OPERATOR-02"),
		Reason:            mustID(t, psdomain.NewRejectionReasonReference, "SYN-REJECTION-REASON-1"),
	}
	source, err := adapter.NewOperatorActiveRejectionRequestSource(keyStoreDouble{row: row, found: true}, fixedClock{at: now})
	if err != nil {
		t.Fatal(err)
	}
	got, formed, err := source.FormAuthorizationRequest(t.Context(), query)
	if err != nil || !formed {
		t.Fatalf("formed=%v err=%v", formed, err)
	}
	assertOperatorDecisionRequest(t, got, pcdomain.ActiveRejectionAction, "SYN-ISSUER#SYN-OPERATOR-02", now)
	if got.Reason().String() != "SYN-REJECTION-REASON-1" ||
		got.Evidence().String() != "active-rejection:SYN-TENANT-01/SYN-ACCOUNT-01/SYN-SOURCE-A/SYN-KEY-1@SUBV-1" {
		t.Fatalf("原因 %q 证据 %q", got.Reason(), got.Evidence())
	}

	absent, err := adapter.NewOperatorActiveRejectionRequestSource(keyStoreDouble{}, fixedClock{at: now})
	if err != nil {
		t.Fatal(err)
	}
	if _, formed, err := absent.FormAuthorizationRequest(t.Context(), query); err != nil || formed {
		t.Fatalf("没登记解析键：formed=%v err=%v, want 折不出来", formed, err)
	}
}

// Covers: 操作者形成受控关闭或重开时的商业坐标映射——法人与范围取包裹所属委托的客户账户的解析键登记行，等级是产品常量，
// 运营角色是责任法人名下持有该运营决定的那一类操作者（不是登录操作人），证据指向这件包裹；没登记解析键即「折不出来」。
func TestOperatorContinuedAttemptCoordinatesComeFromTheResolutionKeyAndTheProductConstant(t *testing.T) {
	row := adapter.ResolutionKeyRow{TenantID: "SYN-TENANT-01", CustomerAccountID: "SYN-ACCOUNT-01", Scope: "SYN-SCOPE-01", LegalEntity: "SYN-LE-01"}
	query := psports.ContinuedAttemptDecisionAuthorizationQuery{
		Identity: operatorDecisionIdentity(t),
		Parcel:   mustID(t, psdomain.NewDeclaredParcelID, "SYN-PARCEL-1"),
		Kind:     psdomain.ControlledClosureDecision,
		Reason:   mustID(t, psdomain.NewContinuedAttemptReasonReference, "SYN-REASON-1"),
		At:       time.Date(2026, 9, 2, 8, 0, 0, 0, time.UTC),
	}
	source, err := adapter.NewOperatorContinuedAttemptRequestSource(keyStoreDouble{row: row, found: true})
	if err != nil {
		t.Fatal(err)
	}
	got, formed, err := source.FormRequestCoordinates(t.Context(), query)
	if err != nil || !formed {
		t.Fatalf("formed=%v err=%v", formed, err)
	}
	if got.LegalEntity.String() != "SYN-LE-01" || got.Scope.String() != "SYN-SCOPE-01" || got.Level.String() != "OPERATION_DECISION_HOLDER" ||
		got.OperatorRole.String() != "SYN-LE-01/OPERATION_DECISION_HOLDER" ||
		got.Evidence.String() != "continued-attempt:SYN-TENANT-01/SYN-ACCOUNT-01/SYN-SOURCE-A/SYN-KEY-1#SYN-PARCEL-1" {
		t.Fatalf("坐标 = %+v", got)
	}

	absent, err := adapter.NewOperatorContinuedAttemptRequestSource(keyStoreDouble{})
	if err != nil {
		t.Fatal(err)
	}
	if _, formed, err := absent.FormRequestCoordinates(t.Context(), query); err != nil || formed {
		t.Fatalf("没登记解析键：formed=%v err=%v, want 折不出来", formed, err)
	}
	if _, err := adapter.NewOperatorContinuedAttemptRequestSource(nil); err == nil {
		t.Fatal("关闭 / 重开映射接受了空的解析键登记面")
	}
}

// Covers: 两份映射都不接受缺件的构造——没有解析键登记面或没有时钟，折出来的请求就少了范围或时点。
func TestOperatorDecisionRequestSourcesRefuseMissingParts(t *testing.T) {
	if _, err := adapter.NewOperatorManualReviewRequestSource(nil, fixedClock{}); err == nil {
		t.Fatal("复核映射接受了空的解析键登记面")
	}
	if _, err := adapter.NewOperatorActiveRejectionRequestSource(keyStoreDouble{}, nil); err == nil {
		t.Fatal("拒绝映射接受了空的时钟")
	}
}
