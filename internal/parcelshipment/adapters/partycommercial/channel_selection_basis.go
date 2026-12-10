package partycommercial

import (
	"context"
	"errors"
	"fmt"
	"strings"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 本文件是择优结果 → 面单交易七类依据引用的翻译（票 `label-channel/29`）。落点由 ADR-0025 决定：候选标识
// 的字面就是 party-commercial 的渠道产品引用（channel_candidate_assembly.go 造候选时取 ChannelProductReference
// 的字面），七格里六格要从那一侧的账号使用授权与供应商协议上取，两套词汇之间的翻译只许在这一层发生。
//
// **翻译不判候选该不该赢，也不复制任何一条 PC 规则。** 授权此刻允不允许新的使用、协议此刻支不支持新的
// 采购决定，都问 PC 自己的谓词（AllowsUseAt / SupportsProcurementAt）；本包只把「不允许」分成调用方续办
// 不同的几格（撤销了去拿新授权、过期了去续期、盖错渠道去修配置），不重写判据。
//
// 账号使用授权与供应商协议的选法是消费方自己的实例半边（裁决 (1)，同 ResolutionKeySource 留在本包的那条理由）：
// 今天没有租户，谁也说不出候选该走哪条授权、哪一版协议；源未配置时各自具名停下，不代拟、不拿「最新一条」顶替
// 「适用的那条」。接受时解析不是同一类：它从接受决定上读（ADR-0159）。源没装答未配置；来源身份或包裹为空、
// 查无此委托、成员未接受，答未形成。

var (
	// ErrSelectedCandidateRateAbsent 说择优步交出的赢家没带费率引用。Rate 是 Establish 必填的一格，缺席
	// 只能是成本取值没把评价所用的卡带过来（装配缺件），不是「这笔交易没有费率」；这里不代填也不去问
	// parcel-pricing——费率由择优步带出是裁决 (3)。
	ErrSelectedCandidateRateAbsent = psports.NewChannelBasisStop("SELECTED_RATE_ABSENT", "parcel shipment: selected channel candidate carries no rate reference")

	// ErrChannelAccountUseNotConfigured 说「这个候选该用哪条账号使用授权」此刻答不上来（源未装或答未配置）。
	ErrChannelAccountUseNotConfigured = psports.NewChannelBasisStop("ACCOUNT_USE_NOT_CONFIGURED", "parcel shipment: channel account use source not configured")
	// ErrChannelAccountUseNotRegistered 说源点名的那条授权从未登记——续办是去登记，不是换一条。
	ErrChannelAccountUseNotRegistered = psports.NewChannelBasisStop("ACCOUNT_USE_NOT_REGISTERED", "parcel shipment: channel account use authorization not registered")
	// ErrChannelAccountUseChannelMismatch 说那条授权盖的是另一个渠道产品：拿它给这个候选发起请求，账号持有人
	// 从没允许过。它与「授权不在有效期」分开——修的是配置，不是等时间。
	ErrChannelAccountUseChannelMismatch = psports.NewChannelBasisStop("ACCOUNT_USE_CHANNEL_MISMATCH", "parcel shipment: channel account use authorization covers another channel product")
	// ErrChannelAccountUseGranteeMismatch 说那条授权授给的不是这一票的责任法人：用它下单，承运商账单、成本与发票抬头都
	// 落在另一个法人上。续办是让账号持有人给这个法人发授权，不是改择优登记。
	ErrChannelAccountUseGranteeMismatch = psports.NewChannelBasisStop("ACCOUNT_USE_GRANTEE_MISMATCH", "parcel shipment: channel account use authorization is granted to another party")
	// ErrChannelAccountUseScopeMismatch 说那条授权盖的是另一个商业范围。
	ErrChannelAccountUseScopeMismatch = psports.NewChannelBasisStop("ACCOUNT_USE_SCOPE_MISMATCH", "parcel shipment: channel account use authorization covers another commercial scope")
	// ErrChannelAccountUseRevoked 说那条授权在择优时点前已被持有人撤销——续办是取得新授权（ADR-0039）。
	ErrChannelAccountUseRevoked = psports.NewChannelBasisStop("ACCOUNT_USE_REVOKED", "parcel shipment: channel account use authorization is revoked at the selection time")
	// ErrChannelAccountUseNotEffective 说那条授权的有效区间没盖住择优时点（未起效或已到期）。
	ErrChannelAccountUseNotEffective = psports.NewChannelBasisStop("ACCOUNT_USE_NOT_EFFECTIVE", "parcel shipment: channel account use authorization is not effective at the selection time")

	// ErrSupplierAgreementNotConfigured 说「这个候选该按哪一版供应商协议」此刻答不上来。
	ErrSupplierAgreementNotConfigured = psports.NewChannelBasisStop("AGREEMENT_NOT_CONFIGURED", "parcel shipment: supplier agreement source not configured")
	// ErrSupplierAgreementNotRegistered 说源点名的那一版协议在正文口取不到。
	ErrSupplierAgreementNotRegistered = psports.NewChannelBasisStop("AGREEMENT_NOT_REGISTERED", "parcel shipment: supplier agreement not registered")
	// ErrSupplierAgreementNoVersionInForce 说取数随协议换版，而择优那一刻这份协议一版在用的都没有（都没生效、都已截止或收尾、
	// 已终止）。续办是给协议发一版或改登记指别的协议，不是等。
	ErrSupplierAgreementNoVersionInForce = psports.NewChannelBasisStop("AGREEMENT_NO_VERSION_IN_FORCE", "parcel shipment: no version of the supplier agreement is in force at the selection time")
	// ErrSupplierAgreementVersionsOverlap 说取数随协议换版，而择优那一刻这份协议有两版同时在用：新版发布不自动收尾旧版，
	// 由商业责任方收尾其中一版，这里不挑新的那一版。
	ErrSupplierAgreementVersionsOverlap = psports.NewChannelBasisStop("AGREEMENT_VERSIONS_OVERLAP", "parcel shipment: more than one version of the supplier agreement is in force at the selection time")
	// ErrSupplierAgreementTerminated 说那一版协议在择优时点前已终止——它不再支持新的采购决定。
	ErrSupplierAgreementTerminated = psports.NewChannelBasisStop("AGREEMENT_TERMINATED", "parcel shipment: supplier agreement is terminated at the selection time")
	// ErrSupplierAgreementNotEffective 说那一版协议未生效或有效区间没盖住择优时点。
	ErrSupplierAgreementNotEffective = psports.NewChannelBasisStop("AGREEMENT_NOT_EFFECTIVE", "parcel shipment: supplier agreement is not effective at the selection time")
	// ErrSupplierAgreementLegalEntityMismatch 说那一版协议是另一个法人与供应商签的：按它采购，成本记不到这一票的责任法人
	// 名下。
	ErrSupplierAgreementLegalEntityMismatch = psports.NewChannelBasisStop("AGREEMENT_LEGAL_ENTITY_MISMATCH", "parcel shipment: supplier agreement is signed by another legal entity than the shipment's")
	// ErrSupplierAgreementPlanNotAgreed 说候选按之出价的那张卡不是那一版协议约定的采购价卡：成本不是按这份协议算的，
	// 续办是改协议源的选法或在协议里约定这张卡。
	ErrSupplierAgreementPlanNotAgreed = psports.NewChannelBasisStop("AGREEMENT_PLAN_NOT_AGREED", "parcel shipment: the rate's pricing plan is not agreed by the supplier agreement")

	// ErrChannelProductNotRegistered 说候选的渠道产品从未在渠道产品册登记。
	ErrChannelProductNotRegistered = psports.NewChannelBasisStop("CHANNEL_PRODUCT_NOT_REGISTERED", "parcel shipment: channel product not registered")
	// ErrChannelProductNotOffered 说渠道产品的有效区间没盖住择优时点（未开始或已停用）。
	ErrChannelProductNotOffered = psports.NewChannelBasisStop("CHANNEL_PRODUCT_NOT_OFFERED", "parcel shipment: channel product is not offered at the selection time")
	// ErrChannelProductProviderMismatch 说那一版协议的供应商不是这个渠道产品的服务方：按它结算等于向没卖这项服务的
	// 一方付钱。续办是改协议源的选法或改渠道产品登记，不是换一条授权。
	ErrChannelProductProviderMismatch = psports.NewChannelBasisStop("CHANNEL_PRODUCT_PROVIDER_MISMATCH", "parcel shipment: supplier agreement is with another party than the channel product's provider")

	// ErrAcceptanceResolutionNotConfigured 说接受时解析回指没装。查无委托、成员未接受、身份或包裹为空不是这一格。
	ErrAcceptanceResolutionNotConfigured = psports.NewChannelBasisStop("ACCEPTANCE_RESOLUTION_NOT_CONFIGURED", "parcel shipment: acceptance resolution source not configured")
	// ErrAcceptanceResolutionNotFormed 说这次择优没有读到接受决定上的商业解析：来源身份或包裹为空、查无此委托，
	// 或该成员没有已接受的回指。这是未形成，不是源没装。
	ErrAcceptanceResolutionNotFormed = psports.NewChannelBasisStop("ACCEPTANCE_RESOLUTION_NOT_FORMED", "parcel shipment: acceptance resolution is not formed")
	// ErrResponsibleLegalEntityUnresolved 说接受时的商业解析在场，却读不出这一票的责任法人：闭包查无、不是唯一已解析，
	// 或闭包上的法人在法人册里没有。都是提供方缺数据，不当成「没有法人就不核」。
	ErrResponsibleLegalEntityUnresolved = psports.NewChannelBasisStop("RESPONSIBLE_LEGAL_ENTITY_UNRESOLVED", "parcel shipment: the shipment's responsible legal entity cannot be read from its acceptance resolution")
	// ErrAcceptanceResolutionTenantMismatch 说查询上的租户与来源身份不是同一个。这是写坏的查询，不是未配置。
	ErrAcceptanceResolutionTenantMismatch = errors.New("parcel shipment: acceptance resolution query tenant does not match the shipment")
)

// ChannelAccountUseSelection 是「这个候选该用哪条授权」的答复：登记标识。授权该授给谁不在答复里——那是这一票的责任
// 法人，翻译器按接受时解析问 ResponsibleLegalEntitySource，不由选法的那份登记说。
type ChannelAccountUseSelection struct {
	Authorization pcdomain.ChannelAccountUseAuthorizationID
}

// ChannelAccountUseSource 回答某次择优的某个候选该用哪条账号使用授权。第二个返回值为 false 即「显式未配置」。
type ChannelAccountUseSource interface {
	AuthorizationFor(
		ctx context.Context,
		query psports.ChannelSelectionQuery,
		candidate psdomain.ChannelCandidateID,
	) (ChannelAccountUseSelection, bool, error)
}

// SupplierAgreementSource 回答某次择优的某个候选该按哪一版供应商协议。第二个返回值为 false 即「显式未配置」。
type SupplierAgreementSource interface {
	AgreementFor(
		ctx context.Context,
		query psports.ChannelSelectionQuery,
		candidate psdomain.ChannelCandidateID,
	) (pcdomain.CommercialVersion, bool, error)
}

// AcceptanceResolutionSource 回答某次择优对应哪一次委托接受时的商业解析。第二个返回值为 false 且 error 为空，
// 调用方读成未配置。未形成由 ErrAcceptanceResolutionNotFormed 交回。
type AcceptanceResolutionSource interface {
	ResolutionFor(
		ctx context.Context,
		query psports.ChannelSelectionQuery,
	) (psdomain.CommercialResolutionID, bool, error)
}

// ChannelAccountUseReader 是账号使用授权登记册的只读半边。不直接依赖 pcports.ChannelAccountUseAuthorizationRegistry：
// 那个口带着 Save，而翻译是纯读路径（同 ProductChannelMappingReader 的理由）。
type ChannelAccountUseReader interface {
	LoadLatest(
		ctx context.Context,
		tenant pcdomain.TenantID,
		authorization pcdomain.ChannelAccountUseAuthorizationID,
	) (pcdomain.ChannelAccountUseAuthorizationRegistration, bool, error)
}

// ChannelSelectionBasisTranslatorDeps 收拢账号使用授权、供应商协议、接受时解析回指，以及账号使用授权、协议内容、渠道产品、
// 责任法人四个读口。前两格是实例半边，解析回指不是。输入超过构造器能看清的程度，按本仓分界用结构体。
type ChannelSelectionBasisTranslatorDeps struct {
	Accounts       ChannelAccountUseSource
	Agreements     SupplierAgreementSource
	Resolutions    AcceptanceResolutionSource
	Authorizations ChannelAccountUseReader
	Contents       pcports.SupplierAgreementContentView
	Channels       pcports.ChannelProductLookup
	// Entities 按接受时解析答这一票的责任法人及它钉着的参与方：授权核参与方，协议核法人。
	Entities ResponsibleLegalEntitySource
}

// ChannelSelectionBasisTranslator 把择优步选中的候选译成建立面单交易所需的「择优结果」。
type ChannelSelectionBasisTranslator struct {
	deps ChannelSelectionBasisTranslatorDeps
}

// NewChannelSelectionBasisTranslator 装配翻译器。账号使用授权、供应商协议、接受时解析回指允许为 nil：那是
// 「显式未配置」的诚实表达，届时翻译停在各自具名的那一格。生产装配不把解析回指留成 nil。账号使用授权读口与协议内容读口不是实例半边、
// 没有「未配置」可停（lc/29 评审 Standards 那条，票 lc/35 收）：账号使用授权读口或协议内容读口为 nil，到了 authorizationOf / agreementOf 那一步就是
// panic 而不是具名停，所以构造期拒账号使用授权读口与协议内容读口为 nil——形照同包 NewCommercialResolutionKeys，装配错在启动那一刻露出来。
func NewChannelSelectionBasisTranslator(deps ChannelSelectionBasisTranslatorDeps) (*ChannelSelectionBasisTranslator, error) {
	if deps.Authorizations == nil {
		return nil, fmt.Errorf("parcel shipment party commercial: channel account use reader is nil")
	}
	if deps.Contents == nil {
		return nil, fmt.Errorf("parcel shipment party commercial: supplier agreement content view is nil")
	}
	if deps.Channels == nil {
		return nil, fmt.Errorf("parcel shipment party commercial: channel product lookup is nil")
	}
	if deps.Entities == nil {
		return nil, fmt.Errorf("parcel shipment party commercial: responsible legal entity source is nil")
	}
	return &ChannelSelectionBasisTranslator{deps: deps}, nil
}

var _ psports.ChannelSelectionBasisTranslator = (*ChannelSelectionBasisTranslator)(nil)

// TranslateSelectedCandidate 交回七格齐备的择优结果，或在第一个答不出的格具名停下。
//
// 次序：先核手上这份选中候选译得出去（费率在场、候选译成渠道产品引用），再问账号使用授权、供应商协议、
// 接受时解析，再按解析读出责任法人，再去账号使用授权读口与协议内容读口取回并核（两样都要对上这个法人），再核费率的卡在
// 协议里、协议供应商是渠道产品的服务方，最后折成对象。源先问、读口后取：源答不上来时读口取回的东西没处用，而读口可能是一次远程读。
func (translator *ChannelSelectionBasisTranslator) TranslateSelectedCandidate(
	ctx context.Context,
	query psports.ChannelSelectionQuery,
	selected psdomain.SelectedChannelCandidate,
) (psdomain.SelectedChannelBasis, error) {
	keys, err := providerKeysOf(query)
	if err != nil {
		return psdomain.SelectedChannelBasis{}, err
	}
	channel, err := pcdomain.NewChannelProductReference(selected.Candidate().String())
	if err != nil {
		return psdomain.SelectedChannelBasis{}, fmt.Errorf("%w: channel candidate: %v", ErrUntranslatableQuery, err)
	}
	rate, present := selected.Rate()
	if !present {
		return psdomain.SelectedChannelBasis{}, ErrSelectedCandidateRateAbsent
	}

	selection, err := translator.accountUseFor(ctx, query, selected.Candidate())
	if err != nil {
		return psdomain.SelectedChannelBasis{}, err
	}
	agreementVersion, err := translator.agreementVersionFor(ctx, query, selected.Candidate())
	if err != nil {
		return psdomain.SelectedChannelBasis{}, err
	}
	resolution, err := translator.resolutionFor(ctx, query)
	if err != nil {
		return psdomain.SelectedChannelBasis{}, err
	}

	entity, err := translator.deps.Entities.ResponsibleEntityFor(ctx, keys.tenant, resolution)
	if err != nil {
		return psdomain.SelectedChannelBasis{}, err
	}

	authorization, err := translator.authorizationOf(ctx, query, keys, channel, selection, entity)
	if err != nil {
		return psdomain.SelectedChannelBasis{}, err
	}
	agreement, err := translator.agreementOf(ctx, query, keys, agreementVersion)
	if err != nil {
		return psdomain.SelectedChannelBasis{}, err
	}
	if agreement.LegalEntity() != entity.ID() {
		return psdomain.SelectedChannelBasis{}, fmt.Errorf("%w: agreement %s/%s is signed by %s, the shipment's responsible legal entity is %s",
			ErrSupplierAgreementLegalEntityMismatch, agreement.Version().ObjectID(), agreement.Version().Version(),
			agreement.LegalEntity(), entity.ID())
	}
	if err := agreesRate(agreement, rate); err != nil {
		return psdomain.SelectedChannelBasis{}, err
	}
	if err := translator.channelProvidedBy(ctx, query, keys, channel, agreement); err != nil {
		return psdomain.SelectedChannelBasis{}, err
	}

	return selectedChannelBasisOf(selected, rate, authorization, agreement, resolution)
}

// agreesRate 核候选按之出价的那张卡是那一版协议约定的采购价卡。费率引用照「方案/版本」写，由 parcel-pricing 成本桥
// 的 withRateReference 拼成；拆不开的费率是那一侧写坏了，不是「卡不在协议里」。
func agreesRate(agreement pcdomain.SupplierAgreement, rate psdomain.ChannelRateReference) error {
	text := rate.String()
	cut := strings.LastIndex(text, "/")
	if cut <= 0 || cut == len(text)-1 {
		return fmt.Errorf("%w: rate %q is not plan/version", ErrUntranslatableQuery, text)
	}
	if !agreement.AgreesPricingPlanVersion(text[:cut], text[cut+1:]) {
		return fmt.Errorf("%w: rate %s, agreement %s/%s", ErrSupplierAgreementPlanNotAgreed,
			text, agreement.Version().ObjectID(), agreement.Version().Version())
	}
	return nil
}

// channelProvidedBy 核候选的渠道产品在册、择优时点在供，且那一版协议的供应商就是它的服务方。服务方与结算相对方都取协议的
// 供应商（见 selectedChannelBasisOf），这一条保证它们说的是卖这项服务的那一方。
func (translator *ChannelSelectionBasisTranslator) channelProvidedBy(
	ctx context.Context,
	query psports.ChannelSelectionQuery,
	keys providerKeys,
	channel pcdomain.ChannelProductReference,
	agreement pcdomain.SupplierAgreement,
) error {
	product, found, err := translator.deps.Channels.LoadLatestChannelProduct(ctx, keys.tenant, channel)
	if err != nil {
		return fmt.Errorf("load channel product: %w", err)
	}
	if !found {
		return fmt.Errorf("%w: %s", ErrChannelProductNotRegistered, channel)
	}
	if !product.OfferedAt(query.At) {
		return fmt.Errorf("%w: %s", ErrChannelProductNotOffered, channel)
	}
	if product.Provider() != agreement.Supplier() {
		return fmt.Errorf("%w: channel %s is provided by %s, agreement supplier is %s",
			ErrChannelProductProviderMismatch, channel, product.Provider(), agreement.Supplier())
	}
	return nil
}

func (translator *ChannelSelectionBasisTranslator) accountUseFor(
	ctx context.Context,
	query psports.ChannelSelectionQuery,
	candidate psdomain.ChannelCandidateID,
) (ChannelAccountUseSelection, error) {
	if translator.deps.Accounts == nil {
		return ChannelAccountUseSelection{}, ErrChannelAccountUseNotConfigured
	}
	selection, configured, err := translator.deps.Accounts.AuthorizationFor(ctx, query, candidate)
	if err != nil {
		return ChannelAccountUseSelection{}, fmt.Errorf("select channel account use authorization: %w", err)
	}
	if !configured {
		return ChannelAccountUseSelection{}, ErrChannelAccountUseNotConfigured
	}
	return selection, nil
}

func (translator *ChannelSelectionBasisTranslator) agreementVersionFor(
	ctx context.Context,
	query psports.ChannelSelectionQuery,
	candidate psdomain.ChannelCandidateID,
) (pcdomain.CommercialVersion, error) {
	if translator.deps.Agreements == nil {
		return pcdomain.CommercialVersion{}, ErrSupplierAgreementNotConfigured
	}
	version, configured, err := translator.deps.Agreements.AgreementFor(ctx, query, candidate)
	if err != nil {
		return pcdomain.CommercialVersion{}, fmt.Errorf("select supplier agreement: %w", err)
	}
	if !configured {
		return pcdomain.CommercialVersion{}, ErrSupplierAgreementNotConfigured
	}
	return version, nil
}

func (translator *ChannelSelectionBasisTranslator) resolutionFor(
	ctx context.Context,
	query psports.ChannelSelectionQuery,
) (psdomain.CommercialResolutionID, error) {
	if translator.deps.Resolutions == nil {
		return psdomain.CommercialResolutionID{}, ErrAcceptanceResolutionNotConfigured
	}
	resolution, configured, err := translator.deps.Resolutions.ResolutionFor(ctx, query)
	if err != nil {
		return psdomain.CommercialResolutionID{}, fmt.Errorf("select acceptance resolution: %w", err)
	}
	if !configured {
		return psdomain.CommercialResolutionID{}, ErrAcceptanceResolutionNotConfigured
	}
	return resolution, nil
}

// authorizationOf 取回源点名的那条授权并核它确实盖住这次使用：盖的渠道产品就是候选、授给的是这一票责任法人钉着的
// 参与方、盖的范围就是这次的范围、时点上允许新的使用。四条核完才交回——任一不满足即停，不换一条。
//
// 「允不允许」问 PC 的 AllowsUseAt；本包只把「不允许」分成撤销与不在有效期两格（续办不同），分格看的是
// 事实（有没有撤销时刻、撤销时刻在不在时点之前），不重写它的判据。
func (translator *ChannelSelectionBasisTranslator) authorizationOf(
	ctx context.Context,
	query psports.ChannelSelectionQuery,
	keys providerKeys,
	channel pcdomain.ChannelProductReference,
	selection ChannelAccountUseSelection,
	entity pcdomain.ResponsibleLegalEntity,
) (pcdomain.ChannelAccountUseAuthorization, error) {
	registration, found, err := translator.deps.Authorizations.LoadLatest(ctx, keys.tenant, selection.Authorization)
	if err != nil {
		return pcdomain.ChannelAccountUseAuthorization{}, fmt.Errorf("load channel account use authorization: %w", err)
	}
	if !found {
		return pcdomain.ChannelAccountUseAuthorization{}, ErrChannelAccountUseNotRegistered
	}
	authorization := registration.Authorization()
	if authorization.Channel() != channel {
		return pcdomain.ChannelAccountUseAuthorization{}, ErrChannelAccountUseChannelMismatch
	}
	if authorization.Grantee() != entity.Party() {
		return pcdomain.ChannelAccountUseAuthorization{}, fmt.Errorf("%w: authorization %s is granted to %s, the shipment's responsible legal entity %s is party %s",
			ErrChannelAccountUseGranteeMismatch, selection.Authorization, authorization.Grantee(), entity.ID(), entity.Party())
	}
	if authorization.Scope() != keys.scope {
		return pcdomain.ChannelAccountUseAuthorization{}, ErrChannelAccountUseScopeMismatch
	}
	if !authorization.AllowsUseAt(query.At) {
		if revokedAt, revoked := authorization.RevokedAt(); revoked && !query.At.Before(revokedAt) {
			return pcdomain.ChannelAccountUseAuthorization{}, ErrChannelAccountUseRevoked
		}
		return pcdomain.ChannelAccountUseAuthorization{}, ErrChannelAccountUseNotEffective
	}
	return authorization, nil
}

// agreementOf 取回源点名的那一版协议并核它此刻支持新的采购决定。判据问 PC 的 SupportsProcurementAt；本包只把
// 「不支持」分成已终止与不在有效期两格。
//
// 壳已不在已生效位置（锁定的那一版已收尾、已过期、被替代，或尚未生效）时取正文之前就停在不在有效期：PC 只在已生效的
// 壳上立协议正文，拿收尾了的壳去取会是一次读取错误，答复里就说不出停在哪一格。
func (translator *ChannelSelectionBasisTranslator) agreementOf(
	ctx context.Context,
	query psports.ChannelSelectionQuery,
	keys providerKeys,
	version pcdomain.CommercialVersion,
) (pcdomain.SupplierAgreement, error) {
	if version.Status() != pcdomain.CommercialVersionEffective {
		return pcdomain.SupplierAgreement{}, fmt.Errorf("%w: agreement %s/%s is %s", ErrSupplierAgreementNotEffective,
			version.ObjectID(), version.Version(), version.Status())
	}
	agreement, found, err := translator.deps.Contents.LoadSupplierAgreement(ctx, keys.tenant, version)
	if err != nil {
		return pcdomain.SupplierAgreement{}, fmt.Errorf("load supplier agreement: %w", err)
	}
	if !found {
		return pcdomain.SupplierAgreement{}, ErrSupplierAgreementNotRegistered
	}
	if !agreement.SupportsProcurementAt(query.At) {
		if terminatedAt, terminated := agreement.TerminatedAt(); terminated && !query.At.Before(terminatedAt) {
			return pcdomain.SupplierAgreement{}, ErrSupplierAgreementTerminated
		}
		return pcdomain.SupplierAgreement{}, ErrSupplierAgreementNotEffective
	}
	return agreement, nil
}

// selectedChannelBasisOf 把取回的东西折成七格。服务方与结算相对方同取协议的 Supplier()：同源是首发的实例事实、
// 不是类型上的同义——PC CONTEXT 要求两者分别表达，代理 / 分包场景下会不同，届时 PC 立第二格、这里改取处
// （裁决 (2)）。合同引用照「对象/版本」两段写，与 commercial_basis.go 对 PC 版本引用的写法同形。
func selectedChannelBasisOf(
	selected psdomain.SelectedChannelCandidate,
	rate psdomain.ChannelRateReference,
	authorization pcdomain.ChannelAccountUseAuthorization,
	agreement pcdomain.SupplierAgreement,
	resolution psdomain.CommercialResolutionID,
) (psdomain.SelectedChannelBasis, error) {
	spec := psdomain.SelectedChannelBasisSpec{Candidate: selected.Candidate(), Rate: rate}
	var err error
	if spec.ChannelAccount, err = psdomain.NewChannelAccountReference(authorization.Account().String()); err != nil {
		return psdomain.SelectedChannelBasis{}, fmt.Errorf("%w: channel account: %v", ErrUntranslatableAnswer, err)
	}
	if spec.AccountHolder, err = psdomain.NewChannelAccountHolderReference(authorization.Grantor().String()); err != nil {
		return psdomain.SelectedChannelBasis{}, fmt.Errorf("%w: account holder: %v", ErrUntranslatableAnswer, err)
	}
	supplier := agreement.Supplier().String()
	if spec.ServiceProvider, err = psdomain.NewChannelServiceProviderReference(supplier); err != nil {
		return psdomain.SelectedChannelBasis{}, fmt.Errorf("%w: service provider: %v", ErrUntranslatableAnswer, err)
	}
	if spec.SettlementCounterparty, err = psdomain.NewSettlementCounterpartyReference(supplier); err != nil {
		return psdomain.SelectedChannelBasis{}, fmt.Errorf("%w: settlement counterparty: %v", ErrUntranslatableAnswer, err)
	}
	version := agreement.Version()
	if spec.Contract, err = psdomain.NewChannelContractReference(version.ObjectID().String() + "/" + version.Version().String()); err != nil {
		return psdomain.SelectedChannelBasis{}, fmt.Errorf("%w: contract: %v", ErrUntranslatableAnswer, err)
	}
	if spec.ResponsibilityBasis, err = psdomain.NewResponsibilityBasisSnapshotReference(resolution.String()); err != nil {
		return psdomain.SelectedChannelBasis{}, fmt.Errorf("%w: responsibility basis: %v", ErrUntranslatableAnswer, err)
	}
	if evaluation, present := selected.Evaluation(); present {
		spec.Evaluation = evaluation
	}
	basis, err := psdomain.NewSelectedChannelBasis(spec)
	if err != nil {
		return psdomain.SelectedChannelBasis{}, fmt.Errorf("%w: selected channel basis: %v", ErrUntranslatableAnswer, err)
	}
	return basis, nil
}
