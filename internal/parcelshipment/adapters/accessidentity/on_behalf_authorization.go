package accessidentity

import (
	"context"
	"errors"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// onBehalfAuthorityLabel 是运单代录授权引用的前缀：撤回留痕里「凭什么算数」记的是「运单代录」这一种运营决定的授予，
// 不是 PC 授权版本，也不是合同委派。
const onBehalfAuthorityLabel = "SHIPMENT-REQUEST-RECORD-ON-BEHALF"

// OnBehalfWithdrawalAuthorizer 是运单代录的撤回授权（dox/decisions.md「运单代录」）：运营替客户撤回，凭的是「运单代录」
// 这一种运营决定的授予加准入范围——两样已在认证这次出示时判过——与一份必填的客户指令原件（留痕在代录留痕册）。命令到
// 这里时授权已经成立，本授权器只把它译成撤回留痕要的授权引用。
//
// 它不是对 WithdrawalAuthorizer 的默认放行：只认请求方写成代录操作者的那一种，别的请求方一律答错误；只有代录撤回口的
// 装配会用它。「运营凭授予即可代客撤回」是用户定下的口径，不是哪个角色默认有撤回权。
type OnBehalfWithdrawalAuthorizer struct{}

var _ ports.WithdrawalAuthorizer = OnBehalfWithdrawalAuthorizer{}

func (OnBehalfWithdrawalAuthorizer) AuthorizeWithdrawal(
	_ context.Context,
	query ports.WithdrawalAuthorizationQuery,
) (ports.WithdrawalAuthorization, error) {
	if !query.Requester.RecordedOnBehalf() {
		return ports.WithdrawalAuthorization{}, errors.New("on-behalf withdrawal: requester is not an operator recording on behalf")
	}
	authority, err := domain.NewWithdrawalAuthorityReference(
		onBehalfAuthorityLabel + "/" + query.Identity.TenantID().String() + "/" + query.Identity.CustomerAccountID().String())
	if err != nil {
		return ports.WithdrawalAuthorization{}, err
	}
	return ports.WithdrawalAuthorization{Outcome: ports.AuthorizationGranted, Authority: authority}, nil
}

// OnBehalfCancellationAuthority 是运单代录的取消授权，口径同撤回：只认请求方写成代录操作者的那一种，认了就答允许，
// 依据与撤回的授权引用同一个写法——编排把它记成取消决定引用的授权，允许而说不出依据的答复它按依赖不可用处理。
// 「谁能在哪个阶段取消」的租户目录管的是客户自己来取消；代录凭的是运营决定的授予，不读那本目录。收寄前后的边界不在
// 这里，照旧由编排在提交边界上判——货已收寄的那一件仍转成待处置。
type OnBehalfCancellationAuthority struct{}

var _ ports.CancellationAuthorityView = OnBehalfCancellationAuthority{}

func (OnBehalfCancellationAuthority) JudgeCancellationAuthority(
	_ context.Context,
	identity domain.SourceIdentity,
	requester domain.CancellationRequesterReference,
	_ domain.DeclaredParcelID,
) (ports.CancellationAuthorityJudgment, bool, error) {
	if !requester.RecordedOnBehalf() {
		return ports.CancellationAuthorityJudgment{}, false, errors.New("on-behalf cancellation: requester is not an operator recording on behalf")
	}
	basis, err := domain.NewCheckReason(
		onBehalfAuthorityLabel + "/" + identity.TenantID().String() + "/" + identity.CustomerAccountID().String())
	if err != nil {
		return ports.CancellationAuthorityJudgment{}, false, err
	}
	return ports.CancellationAuthorityJudgment{Granted: true, Basis: basis}, true, nil
}
