package partycommercial

import (
	"context"
	"fmt"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// OperationDecisionHolderLevel 是操作者办的几种决定——人工复核、主动拒绝、授权处置、受控关闭、重开——在 PC 授权判断里用的
// 商业权限等级，产品常量、只在这一处定义。租户是否放行其中哪一件，由它在授权册里有没有登那个动作 × 本等级的授予来决定，各个
// 动作各登各的、互不蕴含；没登答`未配置`，登了而法人或范围对不上答`不允许`。产品不给默认授予。
//
// 「哪个人能办」不在这一格：PC 不存操作者、也不存操作者持哪一等级，那是接入身份里按人授予的运营决定加数据可见范围管的事，
// 请求走到这里之前已经过了那两道。这一等级说的只是「持有该运营决定的操作者」这一类主体，所以这些动作共用一个等级而不各立
// 一个——分开它们的是授予上的动作。重开要比关闭更高的人来办，靠的是租户把「受控重开」这种运营决定授给谁，不靠这里再分
// 等级。它不借直客自助与仓配代办的等级：那两个等级的主体是货主客户账户。
const OperationDecisionHolderLevel = "OPERATION_DECISION_HOLDER"

// manualReviewCompletionReason 是复核完成问 PC 时带的结构化原因。复核完成不是一次带原因的决定，PS 手上没有这一格，
// 而 PC 的授权请求要求每个动作都带——这里只标明这次询问是哪一件事，不另造授权。
const manualReviewCompletionReason = "MANUAL_REVIEW_COMPLETION"

// operatorDecisionScope 是一次运营侧决定该在哪里问：责任法人、商业范围与产品等级。
type operatorDecisionScope struct {
	legalEntity pcdomain.LegalEntityReference
	scope       pcdomain.CommercialScopeReference
	level       pcdomain.AuthorityLevel
}

// findOperatorDecisionScope 读解析键登记面，与这票委托的受理链同一版口径。没登记交回 found=false，调用方据以答「折不出来」，
// 不拿别的来源顶。
func findOperatorDecisionScope(
	ctx context.Context,
	requests shipmentRequestFinder,
	keys ResolutionKeyStore,
	identity psdomain.SourceIdentity,
) (operatorDecisionScope, bool, error) {
	none := operatorDecisionScope{}
	row, found, err := findShipmentResolutionKey(ctx, requests, keys, identity)
	if err != nil {
		return none, false, err
	}
	if !found {
		return none, false, nil
	}
	var asked operatorDecisionScope
	if asked.legalEntity, err = pcdomain.NewLegalEntityReference(row.LegalEntity); err != nil {
		return none, false, err
	}
	if asked.scope, err = pcdomain.NewCommercialScopeReference(row.Scope); err != nil {
		return none, false, err
	}
	if asked.level, err = pcdomain.NewAuthorityLevel(OperationDecisionHolderLevel); err != nil {
		return none, false, err
	}
	return asked, true, nil
}

// operatorDecisionCoordinates 替复核、拒绝与处置的授权询问折出提供方请求。
type operatorDecisionCoordinates struct {
	requests shipmentRequestFinder
	keys     ResolutionKeyStore
	clock    psports.Clock
}

func newOperatorDecisionCoordinates(
	requests shipmentRequestFinder,
	keys ResolutionKeyStore,
	clock psports.Clock,
) (operatorDecisionCoordinates, error) {
	if requests == nil || keys == nil || clock == nil {
		return operatorDecisionCoordinates{}, fmt.Errorf(
			"parcel shipment party commercial: operator decision request source needs shipment requests, a key store and a clock")
	}
	return operatorDecisionCoordinates{requests: requests, keys: keys, clock: clock}, nil
}

// form 把一次询问折成带 action 的提供方请求。请求方是提出这次决定的操作者、代的是委托身份上的那个客户账户：这几件
// 是运营侧自己拥有的动作，PC 解出的实际决定方就是这位请求方，合同委派不参与。时点取注入的时钟，不取载荷。
func (coordinates operatorDecisionCoordinates) form(
	ctx context.Context,
	action pcdomain.AuthorizedAction,
	identity psdomain.SourceIdentity,
	operator, reason, evidence string,
) (pcdomain.AuthorizationRequest, bool, error) {
	none := pcdomain.AuthorizationRequest{}
	asked, found, err := findOperatorDecisionScope(ctx, coordinates.requests, coordinates.keys, identity)
	if err != nil {
		return none, false, err
	}
	if !found {
		return none, false, nil
	}
	account, err := pcdomain.NewCustomerAccountID(identity.CustomerAccountID().String())
	if err != nil {
		return none, false, err
	}
	role, err := pcdomain.NewOperatorRoleReference(operator)
	if err != nil {
		return none, false, err
	}
	requester, err := pcdomain.RequestedByOperatorRole(role, account)
	if err != nil {
		return none, false, err
	}
	structuredReason, err := pcdomain.NewStructuredReason(reason)
	if err != nil {
		return none, false, err
	}
	evidenceReference, err := pcdomain.NewEvidenceReference(evidence)
	if err != nil {
		return none, false, err
	}
	request, err := pcdomain.NewAuthorizationRequestBy(
		requester, action, asked.legalEntity, asked.level, asked.scope, structuredReason, evidenceReference, coordinates.clock.Now().UTC())
	if err != nil {
		return none, false, err
	}
	return request, true, nil
}

// OperatorManualReviewRequestSource 实现 ManualReviewAuthorizationRequestSource：操作者完成人工复核时的商业坐标映射。
//
//   - 责任法人、商业范围：解析键登记行。
//   - 权限等级：OperationDecisionHolderLevel。
//   - 原因：manualReviewCompletionReason。
//   - 证据：询问自带的复核证据引用，原样转写。
//   - 请求方：询问里的复核人，代委托身份上的客户账户。
type OperatorManualReviewRequestSource struct {
	coordinates operatorDecisionCoordinates
}

var _ ManualReviewAuthorizationRequestSource = (*OperatorManualReviewRequestSource)(nil)

func NewOperatorManualReviewRequestSource(
	requests shipmentRequestFinder,
	keys ResolutionKeyStore,
	clock psports.Clock,
) (*OperatorManualReviewRequestSource, error) {
	coordinates, err := newOperatorDecisionCoordinates(requests, keys, clock)
	if err != nil {
		return nil, err
	}
	return &OperatorManualReviewRequestSource{coordinates: coordinates}, nil
}

func (source *OperatorManualReviewRequestSource) FormAuthorizationRequest(
	ctx context.Context,
	query psports.ManualReviewAuthorizationQuery,
) (pcdomain.AuthorizationRequest, bool, error) {
	request, formed, err := source.coordinates.form(ctx, pcdomain.ManualReviewAction, query.Identity,
		query.Reviewer.String(), manualReviewCompletionReason, query.Evidence.String())
	if err != nil {
		return pcdomain.AuthorizationRequest{}, false, fmt.Errorf("form manual review request: %w", err)
	}
	return request, formed, nil
}

// OperatorActiveRejectionRequestSource 实现 ActiveRejectionRequestSource：操作者主动拒绝时的商业坐标映射。
//
//   - 责任法人、商业范围：解析键登记行。
//   - 权限等级：OperationDecisionHolderLevel。
//   - 原因：询问里的结构化拒绝原因，原样转写。
//   - 证据：询问不带证据引用，这里指向被拒绝的那一份提交版本
//     （`active-rejection:<租户>/<账户>/<来源>/<原提交请求键>@<提交版本>`）；操作者交来的拒绝证据留在 PS 的决定上。
//   - 请求方：询问里的决定方，代委托身份上的客户账户。
type OperatorActiveRejectionRequestSource struct {
	coordinates operatorDecisionCoordinates
}

var _ ActiveRejectionRequestSource = (*OperatorActiveRejectionRequestSource)(nil)

func NewOperatorActiveRejectionRequestSource(
	requests shipmentRequestFinder,
	keys ResolutionKeyStore,
	clock psports.Clock,
) (*OperatorActiveRejectionRequestSource, error) {
	coordinates, err := newOperatorDecisionCoordinates(requests, keys, clock)
	if err != nil {
		return nil, err
	}
	return &OperatorActiveRejectionRequestSource{coordinates: coordinates}, nil
}

func (source *OperatorActiveRejectionRequestSource) FormAuthorizationRequest(
	ctx context.Context,
	query psports.ActiveRejectionAuthorizationQuery,
) (pcdomain.AuthorizationRequest, bool, error) {
	evidence := fmt.Sprintf("active-rejection:%s/%s/%s/%s@%s",
		query.Identity.TenantID(), query.Identity.CustomerAccountID(), query.Identity.Source(), query.Identity.RequestKey(),
		query.SubmissionVersion)
	request, formed, err := source.coordinates.form(ctx, pcdomain.ActiveRejectionAction, query.Identity,
		query.Decider.String(), query.Reason.String(), evidence)
	if err != nil {
		return pcdomain.AuthorizationRequest{}, false, fmt.Errorf("form active rejection request: %w", err)
	}
	return request, formed, nil
}

// OperatorAuthorizedDispositionRequestSource 实现 AuthorizedDispositionRequestSource：操作者给付款检查没过的委托定去向时的
// 商业坐标映射。责任法人、商业范围、等级同 OperatorManualReviewRequestSource；原因与证据取询问里的，原样转写；请求方是询问
// 里的处置人，代委托身份上的客户账户。
type OperatorAuthorizedDispositionRequestSource struct {
	coordinates operatorDecisionCoordinates
}

var _ AuthorizedDispositionRequestSource = (*OperatorAuthorizedDispositionRequestSource)(nil)

func NewOperatorAuthorizedDispositionRequestSource(
	requests shipmentRequestFinder,
	keys ResolutionKeyStore,
	clock psports.Clock,
) (*OperatorAuthorizedDispositionRequestSource, error) {
	coordinates, err := newOperatorDecisionCoordinates(requests, keys, clock)
	if err != nil {
		return nil, err
	}
	return &OperatorAuthorizedDispositionRequestSource{coordinates: coordinates}, nil
}

func (source *OperatorAuthorizedDispositionRequestSource) FormAuthorizationRequest(
	ctx context.Context,
	query psports.AuthorizedDispositionAuthorizationQuery,
) (pcdomain.AuthorizationRequest, bool, error) {
	request, formed, err := source.coordinates.form(ctx, pcdomain.AuthorizedDispositionAction, query.Identity,
		query.Disposer.String(), query.Reason.String(), query.Evidence.String())
	if err != nil {
		return pcdomain.AuthorizationRequest{}, false, fmt.Errorf("form authorized disposition request: %w", err)
	}
	return request, formed, nil
}

// OperatorContinuedAttemptRequestSource 实现 ContinuedAttemptDecisionAuthorizationRequestSource：操作者形成受控关闭或
// 重开时的商业坐标映射。
//
//   - 责任法人、商业范围：包裹所属委托的客户账户的解析键登记行。
//   - 权限等级：OperationDecisionHolderLevel。它随决定落成授权角色。
//   - 运营角色：`<责任法人>/OPERATION_DECISION_HOLDER`，即责任法人名下持有该运营决定的那一类操作者。PC 把它解成实际决定方，
//     随决定落下。这两种决定由责任法人授权的业务角色形成，登录操作人只是操作证据，不作决定方——所以这里不放人，人在命令
//     的操作证据里进审计。
//   - 证据：指向这件包裹（`continued-attempt:<租户>/<账户>/<来源>/<原提交请求键>#<包裹>`）；货主指令那一份请求证据留在 PS 的
//     决定上，不进 PC。
type OperatorContinuedAttemptRequestSource struct {
	requests shipmentRequestFinder
	keys     ResolutionKeyStore
}

var _ ContinuedAttemptDecisionAuthorizationRequestSource = (*OperatorContinuedAttemptRequestSource)(nil)

func NewOperatorContinuedAttemptRequestSource(
	requests shipmentRequestFinder,
	keys ResolutionKeyStore,
) (*OperatorContinuedAttemptRequestSource, error) {
	if requests == nil || keys == nil {
		return nil, fmt.Errorf("parcel shipment party commercial: continued attempt request source needs shipment requests and a key store")
	}
	return &OperatorContinuedAttemptRequestSource{requests: requests, keys: keys}, nil
}

func (source *OperatorContinuedAttemptRequestSource) FormRequestCoordinates(
	ctx context.Context,
	query psports.ContinuedAttemptDecisionAuthorizationQuery,
) (ContinuedAttemptDecisionRequestCoordinates, bool, error) {
	none := ContinuedAttemptDecisionRequestCoordinates{}
	asked, found, err := findOperatorDecisionScope(ctx, source.requests, source.keys, query.Identity)
	if err != nil {
		return none, false, fmt.Errorf("form continued attempt coordinates: %w", err)
	}
	if !found {
		return none, false, nil
	}
	role, err := pcdomain.NewOperatorRoleReference(asked.legalEntity.String() + "/" + OperationDecisionHolderLevel)
	if err != nil {
		return none, false, fmt.Errorf("form continued attempt coordinates: %w", err)
	}
	evidence, err := pcdomain.NewEvidenceReference(fmt.Sprintf("continued-attempt:%s/%s/%s/%s#%s",
		query.Identity.TenantID(), query.Identity.CustomerAccountID(), query.Identity.Source(), query.Identity.RequestKey(), query.Parcel))
	if err != nil {
		return none, false, fmt.Errorf("form continued attempt coordinates: %w", err)
	}
	return ContinuedAttemptDecisionRequestCoordinates{
		OperatorRole: role,
		LegalEntity:  asked.legalEntity,
		Level:        asked.level,
		Scope:        asked.scope,
		Evidence:     evidence,
	}, true, nil
}
