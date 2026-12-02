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

// ActiveRejectionRequestSource 把消费方询问折成提供方的 AuthorizationRequest。
//
// 责任法人与商业范围随租户与客户账户而定：没有租户的登记，谁也说不出这次拒绝该在哪个范围去问。
// 生产实现是 OperatorActiveRejectionRequestSource。第二个返回值为 false 即「折不出来」：这个客户账户还没有登记
// 商业范围，适配器不去问提供方，答授权规则未配置。
type ActiveRejectionRequestSource interface {
	FormAuthorizationRequest(
		ctx context.Context,
		query psports.ActiveRejectionAuthorizationQuery,
	) (pcdomain.AuthorizationRequest, bool, error)
}

// ActiveRejectionAdapter 把 parcel-shipment 的主动拒绝授权口接到 party-commercial
// 的裁定编排上（ADR-0025）。
type ActiveRejectionAdapter struct {
	adjudicate *pcapplication.AdjudicateCommercialAuthorizationHandler
	requests   ActiveRejectionRequestSource
}

func NewActiveRejectionAdapter(
	adjudicate *pcapplication.AdjudicateCommercialAuthorizationHandler,
	requests ActiveRejectionRequestSource,
) *ActiveRejectionAdapter {
	return &ActiveRejectionAdapter{adjudicate: adjudicate, requests: requests}
}

var _ psports.ActiveRejectionAuthorizer = (*ActiveRejectionAdapter)(nil)

// AuthorizeActiveRejection 问提供方这次主动拒绝许不许。
//
// 映射整个没装是装配缺件，停在未形成。映射在而询问折不成提供方请求，答`授权规则未配置`、不去问提供方，理由同
// ManualReviewAuthorizationAdapter 那一格。
// 提供方的答复按恢复动作逐格翻译：已授权带所采用版本引用；不允许；未配置；适用冲突（ADR-0261 决定三，
// 不带引用）；其余 error。
//
// 映射折出的请求动作必须是 ActiveRejectionAction，守卫与 ManualReviewAuthorizationAdapter 那道同形：
// 一份映射若折出了复核动作，一条只授复核权的规则就会被读成拒绝权——获准复核并不等于获准直接拒掉
// 这单业务（PC CONTEXT）。撤回那只没有这道守卫，不是漏了：PC 今天没有撤回动作，它的映射借现有
// 动作占位，无可比对（理由钉在它的头注上）。
func (adapter *ActiveRejectionAdapter) AuthorizeActiveRejection(
	ctx context.Context,
	query psports.ActiveRejectionAuthorizationQuery,
) (psports.ActiveRejectionAuthorization, error) {
	if adapter.requests == nil {
		return psports.ActiveRejectionAuthorization{}, fmt.Errorf(
			"authorize active rejection: authorization request mapping is not configured")
	}
	request, formed, err := adapter.requests.FormAuthorizationRequest(ctx, query)
	if err != nil {
		return psports.ActiveRejectionAuthorization{}, fmt.Errorf("authorize active rejection: %w", err)
	}
	if !formed {
		return psports.ActiveRejectionAuthorization{Outcome: psports.AuthorizationRulesNotConfigured}, nil
	}
	if request.Action() != pcdomain.ActiveRejectionAction {
		return psports.ActiveRejectionAuthorization{}, fmt.Errorf(
			"%w: request mapping formed action %q, want ACTIVE_REJECTION", ErrUntranslatableAnswer, request.Action())
	}

	tenant, err := pcdomain.NewTenantID(query.Identity.TenantID().String())
	if err != nil {
		return psports.ActiveRejectionAuthorization{}, fmt.Errorf("authorize active rejection: %w", err)
	}

	authorized, err := adapter.adjudicate.Handle(ctx, tenant, request)
	if err != nil {
		switch {
		case errors.Is(err, pcdomain.ErrAuthorityRulesNotConfigured):
			return psports.ActiveRejectionAuthorization{
				Outcome: psports.AuthorizationRulesNotConfigured,
			}, nil
		case errors.Is(err, pcdomain.ErrAuthorityApplicabilityConflict):
			return psports.ActiveRejectionAuthorization{
				Outcome: psports.AuthorizationApplicabilityConflict,
			}, nil
		case errors.Is(err, pcdomain.ErrNotAuthorized):
			return psports.ActiveRejectionAuthorization{
				Outcome: psports.AuthorizationRefused,
			}, nil
		default:
			return psports.ActiveRejectionAuthorization{}, fmt.Errorf("authorize active rejection: %w", err)
		}
	}

	reference, err := psdomain.NewRejectionAuthorityReference(
		authorized.GrantVersion().ObjectID().String() + "/" + authorized.GrantVersion().Version().String())
	if err != nil {
		return psports.ActiveRejectionAuthorization{}, fmt.Errorf("%w: grant version: %v", ErrUntranslatableAnswer, err)
	}
	return psports.ActiveRejectionAuthorization{
		Outcome:   psports.AuthorizationGranted,
		Authority: reference,
	}, nil
}
