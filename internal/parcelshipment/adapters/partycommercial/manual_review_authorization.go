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

// ManualReviewAuthorizationRequestSource 把复核授权询问折成提供方的 AuthorizationRequest，
// 形状与 ActiveRejectionRequestSource 同一条理由。
//
// 责任法人与商业范围随租户与客户账户而定：没有租户的登记，谁也说不出这次复核该在哪个范围去问。
// 生产实现是 OperatorManualReviewRequestSource。第二个返回值为 false 即「折不出来」：这个客户账户还没有登记
// 商业范围，适配器不去问提供方，答授权规则未配置。
type ManualReviewAuthorizationRequestSource interface {
	FormAuthorizationRequest(
		ctx context.Context,
		query psports.ManualReviewAuthorizationQuery,
	) (pcdomain.AuthorizationRequest, bool, error)
}

// ManualReviewAuthorizationAdapter 把 parcel-shipment 的复核授权口接到 party-commercial 的
// 裁定编排上（ADR-0025），与主动拒绝适配器同形——UC-PC-003 第四项的裁决：「谁有权复核」不另立
// 谓词，走同一个 Authorize 带 ManualReviewAction。
type ManualReviewAuthorizationAdapter struct {
	adjudicate *pcapplication.AdjudicateCommercialAuthorizationHandler
	requests   ManualReviewAuthorizationRequestSource
}

func NewManualReviewAuthorizationAdapter(
	adjudicate *pcapplication.AdjudicateCommercialAuthorizationHandler,
	requests ManualReviewAuthorizationRequestSource,
) *ManualReviewAuthorizationAdapter {
	return &ManualReviewAuthorizationAdapter{adjudicate: adjudicate, requests: requests}
}

var _ psports.ManualReviewAuthorizer = (*ManualReviewAuthorizationAdapter)(nil)

// AuthorizeManualReview 问提供方这位复核人许不许为这份提交版本完成复核。
//
// 映射整个没装是装配缺件，停在未形成。映射在而询问折不成提供方请求，是这个客户账户还没有商业范围，于是也没有任何
// 授权规则管得着它：答`授权规则未配置`，不去问提供方——恢复动作同是租户去登记，说成「没形成答案」只会劝人重试。
// 提供方的答复按恢复动作逐格翻译：已授权带所采用版本引用；不允许；未配置；适用冲突（ADR-0261 决定三，
// 不带引用）；其余 error。
//
// 映射折出的请求动作必须是 ManualReviewAction。这一道守卫是本口的全部意义所在：一份映射若折出了
// 拒绝动作，一条只授拒绝权的规则就会被读成复核权——获准拒单不等于获准复核（PC CONTEXT），而那正是
// 「谁有权复核」要问的东西。主动拒绝那只（ActiveRejectionAdapter）有同形的一道，方向相反。
func (adapter *ManualReviewAuthorizationAdapter) AuthorizeManualReview(
	ctx context.Context,
	query psports.ManualReviewAuthorizationQuery,
) (psports.ManualReviewAuthorization, error) {
	if adapter.requests == nil {
		return psports.ManualReviewAuthorization{}, fmt.Errorf(
			"authorize manual review: authorization request mapping is not configured")
	}
	request, formed, err := adapter.requests.FormAuthorizationRequest(ctx, query)
	if err != nil {
		return psports.ManualReviewAuthorization{}, fmt.Errorf("authorize manual review: %w", err)
	}
	if !formed {
		return psports.ManualReviewAuthorization{Outcome: psports.AuthorizationRulesNotConfigured}, nil
	}
	if request.Action() != pcdomain.ManualReviewAction {
		return psports.ManualReviewAuthorization{}, fmt.Errorf(
			"%w: request mapping formed action %q, want MANUAL_REVIEW", ErrUntranslatableAnswer, request.Action())
	}

	tenant, err := pcdomain.NewTenantID(query.Identity.TenantID().String())
	if err != nil {
		return psports.ManualReviewAuthorization{}, fmt.Errorf("authorize manual review: %w", err)
	}

	authorized, err := adapter.adjudicate.Handle(ctx, tenant, request)
	if err != nil {
		switch {
		case errors.Is(err, pcdomain.ErrAuthorityRulesNotConfigured):
			return psports.ManualReviewAuthorization{
				Outcome: psports.AuthorizationRulesNotConfigured,
			}, nil
		case errors.Is(err, pcdomain.ErrAuthorityApplicabilityConflict):
			return psports.ManualReviewAuthorization{
				Outcome: psports.AuthorizationApplicabilityConflict,
			}, nil
		case errors.Is(err, pcdomain.ErrNotAuthorized):
			return psports.ManualReviewAuthorization{
				Outcome: psports.AuthorizationRefused,
			}, nil
		default:
			return psports.ManualReviewAuthorization{}, fmt.Errorf("authorize manual review: %w", err)
		}
	}

	reference, err := psdomain.NewReviewAuthorityReference(
		authorized.GrantVersion().ObjectID().String() + "/" + authorized.GrantVersion().Version().String())
	if err != nil {
		return psports.ManualReviewAuthorization{}, fmt.Errorf("%w: grant version: %v", ErrUntranslatableAnswer, err)
	}
	return psports.ManualReviewAuthorization{
		Outcome:   psports.AuthorizationGranted,
		Authority: reference,
	}, nil
}
