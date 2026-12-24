package partycommercial_test

import (
	"context"
	"errors"
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

type dispositionRequestSource struct {
	request pcdomain.AuthorizationRequest
	formed  bool
	err     error
}

func (source *dispositionRequestSource) FormAuthorizationRequest(
	context.Context,
	psports.AuthorizedDispositionAuthorizationQuery,
) (pcdomain.AuthorizationRequest, bool, error) {
	return source.request, source.formed, source.err
}

func dispositionQuery(t *testing.T) psports.AuthorizedDispositionAuthorizationQuery {
	t.Helper()
	return psports.AuthorizedDispositionAuthorizationQuery{
		Identity:          reviewQuery(t).Identity,
		ShipmentRequestID: value(t, psdomain.NewShipmentRequestID, "request-1"),
		SubmissionVersion: value(t, psdomain.NewSubmissionVersionID, "version-1"),
		Disposer:          value(t, psdomain.NewDisposerReference, "OPERATOR-1"),
		Reason:            value(t, psdomain.NewDispositionReasonReference, "SYN-REASON-1"),
		Evidence:          value(t, psdomain.NewDispositionEvidenceReference, "EVID-D1"),
	}
}

// Covers: 处置授权问 party-commercial 的各格答复——登了处置那一条才获准并带回所采用的版本；只登了复核或拒绝的不获准，
// 三种权互不蕴含；一条都没登是未配置，不是无权；两条都命中是适用冲突；客户账户没登商业范围也是未配置。只有获准那一格带引用。
func TestTheDispositionAuthorizationIsTranslatedFromTheGrantBook(t *testing.T) {
	asked := &dispositionRequestSource{request: reviewPCRequest(t, pcdomain.AuthorizedDispositionAction), formed: true}
	grant := func(id string, action pcdomain.AuthorizedAction) pcdomain.AuthorityGrant {
		return rejectionGrant(t, id, action)
	}
	for name, scenario := range map[string]struct {
		grants    []pcdomain.AuthorityGrant
		requests  *dispositionRequestSource
		outcome   psports.AuthorizationOutcome
		authority string
	}{
		"登了处置": {grants: []pcdomain.AuthorityGrant{grant("auth-dispose", pcdomain.AuthorizedDispositionAction)},
			requests: asked, outcome: psports.AuthorizationGranted, authority: "auth-dispose/v1"},
		"只登了复核与拒绝": {grants: []pcdomain.AuthorityGrant{grant("auth-review", pcdomain.ManualReviewAction), grant("auth-reject", pcdomain.ActiveRejectionAction)},
			requests: asked, outcome: psports.AuthorizationRefused},
		"一条都没登": {requests: asked, outcome: psports.AuthorizationRulesNotConfigured},
		"两条都命中": {grants: []pcdomain.AuthorityGrant{grant("auth-a", pcdomain.AuthorizedDispositionAction), grant("auth-b", pcdomain.AuthorizedDispositionAction)},
			requests: asked, outcome: psports.AuthorizationApplicabilityConflict},
		"客户账户没登商业范围": {grants: []pcdomain.AuthorityGrant{grant("auth-dispose", pcdomain.AuthorizedDispositionAction)},
			requests: &dispositionRequestSource{}, outcome: psports.AuthorizationRulesNotConfigured},
	} {
		t.Run(name, func(t *testing.T) {
			authorizer := adapter.NewAuthorizedDispositionAuthorizationAdapter(
				pcapplication.NewAdjudicateCommercialAuthorizationHandler(&grantStoreDouble{grants: scenario.grants}), scenario.requests)
			got, err := authorizer.AuthorizeDisposition(t.Context(), dispositionQuery(t))
			if err != nil || got.Outcome != scenario.outcome || got.Authority.String() != scenario.authority {
				t.Fatalf("答 %s %q（%v），应为 %s %q", got.Outcome, got.Authority, err, scenario.outcome, scenario.authority)
			}
		})
	}
}

// Covers: 授权册读不出来、映射没装、映射折出了别的动作都是没形成答案，不冒充无权或未配置。
func TestTheDispositionAuthorizationSurfacesWhatItCannotAnswer(t *testing.T) {
	unavailable := errors.New("权威不可读")
	adjudicate := pcapplication.NewAdjudicateCommercialAuthorizationHandler(&grantStoreDouble{err: unavailable})
	asked := &dispositionRequestSource{request: reviewPCRequest(t, pcdomain.AuthorizedDispositionAction), formed: true}
	if _, err := adapter.NewAuthorizedDispositionAuthorizationAdapter(adjudicate, asked).AuthorizeDisposition(t.Context(), dispositionQuery(t)); !errors.Is(err, unavailable) {
		t.Fatalf("读不出授权册：%v", err)
	}
	if _, err := adapter.NewAuthorizedDispositionAuthorizationAdapter(adjudicate, nil).AuthorizeDisposition(t.Context(), dispositionQuery(t)); err == nil {
		t.Fatal("映射没装却答出了授权")
	}
	other := &dispositionRequestSource{request: reviewPCRequest(t, pcdomain.ActiveRejectionAction), formed: true}
	if _, err := adapter.NewAuthorizedDispositionAuthorizationAdapter(adjudicate, other).AuthorizeDisposition(t.Context(), dispositionQuery(t)); !errors.Is(err, adapter.ErrUntranslatableAnswer) {
		t.Fatalf("映射折出拒绝动作：%v，应为 ErrUntranslatableAnswer", err)
	}
}

// Covers: 操作者给付款检查没过的委托定去向时的商业坐标——法人、范围取解析键登记行，等级是产品常量，动作是授权处置，原因与证据
// 原样取询问里的；没登记解析键即「折不出来」；缺件的构造不收。
func TestOperatorAuthorizedDispositionRequestComesFromTheResolutionKeyAndTheProductConstant(t *testing.T) {
	now := time.Date(2026, 9, 2, 8, 0, 0, 0, time.UTC)
	row := adapter.ResolutionKeyRow{TenantID: "SYN-TENANT-01", CustomerAccountID: "SYN-ACCOUNT-01", Scope: "SYN-SCOPE-01", LegalEntity: "SYN-LE-01"}
	query := dispositionQuery(t)
	query.Identity = operatorDecisionIdentity(t)
	query.Disposer = mustID(t, psdomain.NewDisposerReference, "SYN-ISSUER#SYN-OPERATOR-03")
	var asked adapter.ResolutionKeyAsOf
	source, err := adapter.NewOperatorAuthorizedDispositionRequestSource(operatorDecisionRequests(t), keyStoreDouble{row: row, found: true, asked: &asked}, fixedClock{at: now})
	if err != nil {
		t.Fatal(err)
	}
	got, formed, err := source.FormAuthorizationRequest(t.Context(), query)
	if err != nil || !formed {
		t.Fatalf("formed=%v err=%v", formed, err)
	}
	assertOperatorDecisionRequest(t, got, pcdomain.AuthorizedDispositionAction, "SYN-ISSUER#SYN-OPERATOR-03", now)
	assertAskedAsOfTheShipment(t, asked)
	if got.Reason().String() != "SYN-REASON-1" || got.Evidence().String() != "EVID-D1" {
		t.Fatalf("原因 %q 证据 %q", got.Reason(), got.Evidence())
	}
	absent, err := adapter.NewOperatorAuthorizedDispositionRequestSource(operatorDecisionRequests(t), keyStoreDouble{}, fixedClock{at: now})
	if err != nil {
		t.Fatal(err)
	}
	if _, formed, err := absent.FormAuthorizationRequest(t.Context(), query); err != nil || formed {
		t.Fatalf("没登记解析键：formed=%v err=%v，应为折不出来", formed, err)
	}
	if _, err := adapter.NewOperatorAuthorizedDispositionRequestSource(operatorDecisionRequests(t), nil, fixedClock{}); err == nil {
		t.Fatal("处置映射接受了空的解析键登记面")
	}
}
