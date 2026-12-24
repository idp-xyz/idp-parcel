package partycommercial

import (
	"context"
	"errors"
	"fmt"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// AuthorizedDispositionRequestSource 把处置授权询问折成提供方的 AuthorizationRequest，理由与两个返回值的含义同
// ManualReviewAuthorizationRequestSource。生产实现是 OperatorAuthorizedDispositionRequestSource。
type AuthorizedDispositionRequestSource interface {
	FormAuthorizationRequest(
		ctx context.Context,
		query psports.AuthorizedDispositionAuthorizationQuery,
	) (pcdomain.AuthorizationRequest, bool, error)
}

// AuthorizedDispositionAuthorizationAdapter 把 parcel-shipment 的处置授权口接到 party-commercial 的裁定编排上，与
// ManualReviewAuthorizationAdapter 同形。
type AuthorizedDispositionAuthorizationAdapter struct {
	adjudicate *pcapplication.AdjudicateCommercialAuthorizationHandler
	requests   AuthorizedDispositionRequestSource
}

func NewAuthorizedDispositionAuthorizationAdapter(
	adjudicate *pcapplication.AdjudicateCommercialAuthorizationHandler,
	requests AuthorizedDispositionRequestSource,
) *AuthorizedDispositionAuthorizationAdapter {
	return &AuthorizedDispositionAuthorizationAdapter{adjudicate: adjudicate, requests: requests}
}

var _ psports.AuthorizedDispositionAuthorizer = (*AuthorizedDispositionAuthorizationAdapter)(nil)

// AuthorizeDisposition 问提供方这位处置人许不许为这份提交版本选定去向。各格译法同 AuthorizeManualReview。
//
// 映射折出的请求动作必须是 AuthorizedDispositionAction：处置的一个去向正是拒绝这一票，一份折出别的动作的映射会让只授
// 复核权的规则被读成处置权。
func (adapter *AuthorizedDispositionAuthorizationAdapter) AuthorizeDisposition(
	ctx context.Context,
	query psports.AuthorizedDispositionAuthorizationQuery,
) (psports.AuthorizedDispositionAuthorization, error) {
	none := psports.AuthorizedDispositionAuthorization{}
	if adapter.requests == nil {
		return none, fmt.Errorf("authorize disposition: authorization request mapping is not configured")
	}
	request, formed, err := adapter.requests.FormAuthorizationRequest(ctx, query)
	if err != nil {
		return none, fmt.Errorf("authorize disposition: %w", err)
	}
	if !formed {
		return psports.AuthorizedDispositionAuthorization{Outcome: psports.AuthorizationRulesNotConfigured}, nil
	}
	if request.Action() != pcdomain.AuthorizedDispositionAction {
		return none, fmt.Errorf(
			"%w: request mapping formed action %q, want AUTHORIZED_DISPOSITION", ErrUntranslatableAnswer, request.Action())
	}
	tenant, err := pcdomain.NewTenantID(query.Identity.TenantID().String())
	if err != nil {
		return none, fmt.Errorf("authorize disposition: %w", err)
	}

	authorized, err := adapter.adjudicate.Handle(ctx, tenant, request)
	switch {
	case err == nil:
	case errors.Is(err, pcdomain.ErrAuthorityRulesNotConfigured):
		return psports.AuthorizedDispositionAuthorization{Outcome: psports.AuthorizationRulesNotConfigured}, nil
	case errors.Is(err, pcdomain.ErrAuthorityApplicabilityConflict):
		return psports.AuthorizedDispositionAuthorization{Outcome: psports.AuthorizationApplicabilityConflict}, nil
	case errors.Is(err, pcdomain.ErrNotAuthorized):
		return psports.AuthorizedDispositionAuthorization{Outcome: psports.AuthorizationRefused}, nil
	default:
		return none, fmt.Errorf("authorize disposition: %w", err)
	}

	reference, err := psdomain.NewDispositionAuthorityReference(
		authorized.GrantVersion().ObjectID().String() + "/" + authorized.GrantVersion().Version().String())
	if err != nil {
		return none, fmt.Errorf("%w: grant version: %v", ErrUntranslatableAnswer, err)
	}
	return psports.AuthorizedDispositionAuthorization{Outcome: psports.AuthorizationGranted, Authority: reference}, nil
}
