package shipmenthttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 本文件是运单代录的补充口（dox/decisions.md「运单代录」）：委托停在等客户补充时，运营照客户的指令原件替客户把缺的那几格
// 补上。进的是与客户渠道同一只受控补充编排，形成的同样是这份委托的一个新提交版本；差的是内容从哪来。
//
// 客户渠道的补充整份重报、不从旧版本继承，因为客户手里有整份资料。代录的人手里只有客户这一次说的那几格，其余要照抄才
// 报得出整份——从查阅面抄回来的东西经不住一个来回（关系、目的范围、备注这几格查阅面不带）。所以这里只收改的那几格，
// 其余取委托当前提交版本自己存着的声明原值，在服务端拼成整份再交给编排：没提到的格一个字不动。

// requestKeyPrefixOnBehalfSupplement 铸代录补充请求自己的来源请求键：键是委托加基准版本，一个版本只有一个代录补充的请求
// 身份。同一内容再点一次是重放；补充成了基准就换代，下一次是新的键。叫法同 requestKeyPrefixOnBehalfWithdrawal。
const requestKeyPrefixOnBehalfSupplement = "supplement-on-behalf:"

// onBehalfSupplementPayload 是代录补充的线格式。基准版本是代录的人看着补的那一版（委托查阅上的当前提交版本），不是当前版本
// 时编排答基准过期。没带、或只有空白的格即不改；平台货件与货物明细各自整段重报，带了就整段换。
type onBehalfSupplementPayload struct {
	ShipmentRequestID        string `json:"shipmentRequestId"`
	BasisSubmissionVersionID string `json:"basisSubmissionVersionId"`
	Original                 string `json:"original"`

	RequestedServiceProduct string                 `json:"requestedServiceProduct"`
	Sender                  *onBehalfPlacePatch    `json:"sender"`
	Recipient               *onBehalfPlacePatch    `json:"recipient"`
	Parcels                 []onBehalfParcelPatch  `json:"parcels"`
	Goods                   *goodsDraft            `json:"goods"`
	PlatformShipment        *platformShipmentDraft `json:"platformShipment"`
}

// onBehalfPlacePatch 是寄件或收件一段要补的地址要素，格名同提交草案去掉 sender / recipient 前缀。
type onBehalfPlacePatch struct {
	Name        string `json:"name"`
	Phone       string `json:"phone"`
	Address     string `json:"address"`
	City        string `json:"city"`
	Region      string `json:"region"`
	PostalCode  string `json:"postalCode"`
	CountryCode string `json:"countryCode"`
	// AddressNature 是地址性质，COMMERCIAL 或 RESIDENTIAL；只在收件一段有意义，寄件一段带了照样按词表核、照样落。
	AddressNature string `json:"addressNature"`
}

// onBehalfParcelPatch 是一件包裹要补的格，按委托查阅上的包裹标识指名。毛重的值与单位是一组、外廓四格是一组：组里带了任何
// 一格就整组换，所以要带就带全。装箱分配随货物明细整段重报，没带货物明细时不能单带。
type onBehalfParcelPatch struct {
	ParcelID               string         `json:"parcelId"`
	DeclaredWeightValue    string         `json:"declaredWeightValue"`
	DeclaredWeightUnit     string         `json:"declaredWeightUnit"`
	DeclaredLength         string         `json:"declaredLength"`
	DeclaredWidth          string         `json:"declaredWidth"`
	DeclaredHeight         string         `json:"declaredHeight"`
	DeclaredDimensionsUnit string         `json:"declaredDimensionsUnit"`
	PlatformBoxLabel       string         `json:"platformBoxLabel"`
	Packing                []packingDraft `json:"packing"`
}

// CurrentDeclarationSource 按原提交的来源身份取回委托聚合，代录补充从它的当前提交版本读没提到的那几格。由委托仓储满足。
type CurrentDeclarationSource interface {
	FindBySourceIdentity(ctx context.Context, identity domain.SourceIdentity) (domain.ShipmentRequest, bool, error)
}

// OnBehalfSupplementIntake 是代录补充的 Intake。租户与代录人只取认证结果。
type OnBehalfSupplementIntake struct {
	authenticator OperatorAuthenticator
	targets       ports.OperatorDecisionTargets
	requests      CurrentDeclarationSource
	clock         ports.Clock
}

func NewOnBehalfSupplementIntake(
	authenticator OperatorAuthenticator,
	targets ports.OperatorDecisionTargets,
	requests CurrentDeclarationSource,
	clock ports.Clock,
) (*OnBehalfSupplementIntake, error) {
	if authenticator == nil || targets == nil || requests == nil || clock == nil {
		return nil, errors.New("parcel shipment http: on-behalf supplement intake needs an authenticator, a target lookup, a request source and a clock")
	}
	return &OnBehalfSupplementIntake{authenticator: authenticator, targets: targets, requests: requests, clock: clock}, nil
}

// IntakeSupplementOnBehalf 把一次代录补充译成补充命令与留痕。先认证、后读载荷。
func (intake *OnBehalfSupplementIntake) IntakeSupplementOnBehalf(
	ctx context.Context,
	request *http.Request,
) (application.FormNewSubmissionVersionCommand, ports.OnBehalfRecord, error) {
	none, noRecord := application.FormNewSubmissionVersionCommand{}, ports.OnBehalfRecord{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionShipmentRequestRecordOnBehalf)
	if err != nil {
		return none, noRecord, err
	}
	var payload onBehalfSupplementPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, noRecord, err
	}
	requestID, err := domain.NewShipmentRequestID(strings.TrimSpace(payload.ShipmentRequestID))
	if err != nil {
		return none, noRecord, malformedField("shipmentRequestId", err)
	}
	basis, err := domain.NewSubmissionVersionID(strings.TrimSpace(payload.BasisSubmissionVersionID))
	if err != nil {
		return none, noRecord, malformedField("basisSubmissionVersionId", err)
	}
	original, err := originalOf(payload.Original)
	if err != nil {
		return none, noRecord, err
	}
	if !payload.namesSomething() {
		return none, noRecord, malformedField("supplement", errors.New("names nothing to supplement"))
	}
	// 委托查不到、或它的客户账户不在代录人的可见范围里，同答不可见；找到了指名、聚合却读不回是依赖故障，原样上抛。
	target, found, err := intake.targets.FindOperatorDecisionTarget(ctx, operator.Tenant, requestID)
	if err != nil {
		return none, noRecord, fmt.Errorf("parcel shipment http: locate shipment request: %w", err)
	}
	if !found || !operator.Customers.Sees(target.Identity.CustomerAccountID()) {
		return none, noRecord, ErrShipmentRequestNotVisible
	}
	stored, found, err := intake.requests.FindBySourceIdentity(ctx, target.Identity)
	if err != nil {
		return none, noRecord, fmt.Errorf("parcel shipment http: on-behalf supplement: load shipment request: %w", err)
	}
	if !found || stored.ShipmentRequestID() != requestID {
		return none, noRecord, fmt.Errorf("parcel shipment http: on-behalf supplement: shipment request %q is not readable by its own source identity", requestID)
	}

	declaration, err := supplementedDeclaration(stored, payload)
	if err != nil {
		return none, noRecord, err
	}
	canonical, err := domain.CanonicalizeCustomerSupplement(domain.SubmissionPayloadSpec{
		RequestReference:  requestID,
		BasisVersion:      basis,
		DeclaredParcelIDs: declaration.members,
		Profiles:          declaration.profiles,
		Scope: append(canonicalEntries(declaration.elements), canonicalEntries(map[string]string{
			"supplement.originalAccessRequestId": target.Identity.RequestKey().String(),
			"supplement.shipmentRequestId":       requestID.String(),
		})...),
		Service:           canonicalEntries(map[string]string{domain.RequestedServiceProductEntryName: declaration.product}),
		Goods:             declaration.goods,
		PlatformShipment:  declaration.shipment,
		PlatformBoxLabels: declaration.boxLabels,
	})
	if err != nil {
		return none, noRecord, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}

	source, err := domain.NewSource(OnBehalfSubmissionSource)
	if err != nil {
		return none, noRecord, err
	}
	key, err := domain.NewSourceRequestKey(requestKeyPrefixOnBehalfSupplement + requestID.String() + ":" + basis.String())
	if err != nil {
		return none, noRecord, err
	}
	supplementIdentity, err := domain.NewSourceIdentity(operator.Tenant, target.Identity.CustomerAccountID(), source, key)
	if err != nil {
		return none, noRecord, err
	}
	now := intake.clock.Now().UTC()
	return application.FormNewSubmissionVersionCommand{
			Identity:                target.Identity,
			SupplementIdentity:      supplementIdentity,
			PayloadDigest:           canonical.Digest(),
			OccurredAt:              now,
			ReceivedAt:              now,
			ShipmentRequestID:       requestID,
			BasisVersion:            basis,
			DeclaredParcelIDs:       declaration.members,
			DeclaredProfiles:        declaration.profiles,
			DeclaredElements:        canonical.DeclaredElements(),
			RequestedServiceProduct: canonical.RequestedServiceProduct(),
			DeclaredGoods:           declaration.goods,
			PlatformShipment:        declaration.shipment,
			PlatformBoxLabels:       declaration.boxLabels,
		}, ports.OnBehalfRecord{
			TenantID:          operator.Tenant,
			Kind:              domain.OnBehalfSupplement,
			RequestKey:        key.String(),
			ShipmentRequestID: requestID,
			CustomerAccount:   target.Identity.CustomerAccountID(),
			RecordedBy:        operator.Operator,
			Original:          original,
			RecordedAt:        now,
		}, nil
}

// namesSomething 问这份载荷有没有提到任何一格。什么都没提到的补充只会原样再立一版，不受理。
func (payload onBehalfSupplementPayload) namesSomething() bool {
	if strings.TrimSpace(payload.RequestedServiceProduct) != "" || payload.Goods != nil || payload.PlatformShipment != nil {
		return true
	}
	for _, place := range []*onBehalfPlacePatch{payload.Sender, payload.Recipient} {
		if place == nil {
			continue
		}
		for _, value := range place.byElement() {
			if strings.TrimSpace(value) != "" {
				return true
			}
		}
	}
	for _, parcel := range payload.Parcels {
		if parcel.namesWeight() || parcel.namesDimensions() || strings.TrimSpace(parcel.PlatformBoxLabel) != "" || len(parcel.Packing) > 0 {
			return true
		}
	}
	return false
}

func (patch onBehalfPlacePatch) byElement() map[domain.AddressElementName]string {
	return map[domain.AddressElementName]string{
		domain.ContactNameElement: patch.Name, domain.ContactPhoneElement: patch.Phone,
		domain.AddressLineElement: patch.Address, domain.CityElement: patch.City,
		domain.RegionElement: patch.Region, domain.PostalCodeElement: patch.PostalCode,
		domain.CountryCodeElement: patch.CountryCode, domain.AddressNatureElement: patch.AddressNature,
	}
}

func (patch onBehalfParcelPatch) namesWeight() bool {
	return strings.TrimSpace(patch.DeclaredWeightValue) != "" || strings.TrimSpace(patch.DeclaredWeightUnit) != ""
}

func (patch onBehalfParcelPatch) namesDimensions() bool {
	return strings.TrimSpace(patch.DeclaredLength) != "" || strings.TrimSpace(patch.DeclaredWidth) != "" ||
		strings.TrimSpace(patch.DeclaredHeight) != "" || strings.TrimSpace(patch.DeclaredDimensionsUnit) != ""
}

// supplementedContent 是拼出来的整份声明：当前提交版本存着的原值，盖上载荷里提到的那几格。elements 按条目名装着寄、收
// 两段的地址要素，交规范化那一道门立成领域值，与摘要同出一处。
type supplementedContent struct {
	members   []domain.DeclaredParcelID
	profiles  []domain.DeclaredParcelProfile
	elements  map[string]string
	product   string
	goods     domain.GoodsDetails
	shipment  domain.PlatformShipmentDeclaration
	boxLabels []domain.PlatformBoxLabelDeclaration
}

func supplementedDeclaration(stored domain.ShipmentRequest, payload onBehalfSupplementPayload) (supplementedContent, error) {
	version := stored.CurrentSubmissionVersion()
	content := supplementedContent{members: version.DeclaredParcelIDs(), elements: map[string]string{}}

	// 补充不改成员：指名的包裹要在这一版的成员里，一件只说一次。增删拆并归关联新委托。
	patches := make(map[domain.DeclaredParcelID]onBehalfParcelPatch, len(payload.Parcels))
	for index, patch := range payload.Parcels {
		field := fmt.Sprintf("parcels[%d].parcelId", index)
		parcel, err := domain.NewDeclaredParcelID(strings.TrimSpace(patch.ParcelID))
		if err != nil {
			return supplementedContent{}, malformedField(field, err)
		}
		if !memberOf(content.members, parcel) {
			return supplementedContent{}, malformedField(field, errors.New("is not a parcel of this shipment request"))
		}
		if _, twice := patches[parcel]; twice {
			return supplementedContent{}, malformedField(field, errors.New("names the same parcel twice"))
		}
		patches[parcel] = patch
	}

	for _, member := range content.members {
		draft := declaredParcelDraft{}
		if profile, declared := version.ProfileFor(member); declared {
			draft = parcelDraftOf(profile)
		}
		if patch, named := patches[member]; named {
			if patch.namesWeight() {
				draft.DeclaredWeightValue, draft.DeclaredWeightUnit = patch.DeclaredWeightValue, patch.DeclaredWeightUnit
			}
			if patch.namesDimensions() {
				draft.DeclaredLength, draft.DeclaredWidth = patch.DeclaredLength, patch.DeclaredWidth
				draft.DeclaredHeight, draft.DeclaredDimensionsUnit = patch.DeclaredHeight, patch.DeclaredDimensionsUnit
			}
		}
		if !weightDeclared(draft) {
			if patches[member].namesDimensions() {
				return supplementedContent{}, malformedField("parcels[].declaredWeightValue",
					fmt.Errorf("parcel %q declares dimensions without a weight", member))
			}
			continue
		}
		measurement, err := declaredMeasurement(draft)
		if err != nil {
			return supplementedContent{}, fmt.Errorf("%w: parcel %q measurement: %v", ErrMalformedRequest, member, err)
		}
		profile, err := domain.NewDeclaredParcelProfile(member, measurement)
		if err != nil {
			return supplementedContent{}, fmt.Errorf("%w: parcel %q profile: %v", ErrMalformedRequest, member, err)
		}
		content.profiles = append(content.profiles, profile)
	}

	for group, patch := range map[domain.SourceDataGroupReference]*onBehalfPlacePatch{
		domain.SenderPlaceDataGroup():   payload.Sender,
		domain.DeliveryPlaceDataGroup(): payload.Recipient,
	} {
		current := version.DeclaredElements().InGroup(group)
		named := map[domain.AddressElementName]string{}
		if patch != nil {
			named = patch.byElement()
		}
		for _, element := range domain.AddressElementNames() {
			value, declared := current.Value(element)
			if replacement := named[element]; strings.TrimSpace(replacement) != "" {
				value, declared = replacement, true
			}
			if declared {
				content.elements[domain.AddressElementEntryName(group, element)] = value
			}
		}
	}

	content.product = version.RequestedServiceProduct().String()
	if strings.TrimSpace(payload.RequestedServiceProduct) != "" {
		content.product = payload.RequestedServiceProduct
	}

	// 货物明细连同装箱分配整段重报：分配指的是行号，行换了旧分配就对不上，拆开补会补出一份自相矛盾的清单。
	content.goods = version.Goods()
	packing := make([]declaredParcelDraft, 0, len(content.members))
	for _, member := range content.members {
		packing = append(packing, declaredParcelDraft{Packing: patches[member].Packing})
	}
	if payload.Goods != nil || parcelsNamePacking(packing) {
		goods, err := declaredGoods(submissionDraft{Goods: payload.Goods, Parcels: packing}, content.members)
		if err != nil {
			return supplementedContent{}, err
		}
		content.goods = goods
	}

	// 平台货件带了就换；箱标号逐件补，没提到的那几件留着原来的号。两样的搭配与重号由规范化与聚合核。
	if shipment, declared := stored.PlatformShipment(); declared {
		content.shipment = shipment
	}
	if payload.PlatformShipment != nil {
		number, err := domain.NewExternalIdentifierNumber(payload.PlatformShipment.ShipmentID)
		if err != nil {
			return supplementedContent{}, malformedField("platformShipment.shipmentId", err)
		}
		shipment, err := domain.DeclarePlatformShipment(payload.PlatformShipment.Platform, number, payload.PlatformShipment.ReferenceID)
		if err != nil {
			return supplementedContent{}, malformedField("platformShipment", err)
		}
		content.shipment = shipment
	}
	labels := make(map[domain.DeclaredParcelID]domain.PlatformBoxLabelDeclaration)
	for _, label := range stored.PlatformBoxLabels() {
		labels[label.Parcel()] = label
	}
	for member, patch := range patches {
		if strings.TrimSpace(patch.PlatformBoxLabel) == "" {
			continue
		}
		number, err := domain.NewExternalIdentifierNumber(patch.PlatformBoxLabel)
		if err != nil {
			return supplementedContent{}, malformedField("parcels[].platformBoxLabel", err)
		}
		label, err := domain.DeclarePlatformBoxLabel(member, number)
		if err != nil {
			return supplementedContent{}, malformedField("parcels[].platformBoxLabel", err)
		}
		labels[member] = label
	}
	for _, member := range content.members {
		if label, declared := labels[member]; declared {
			content.boxLabels = append(content.boxLabels, label)
		}
	}
	return content, nil
}

func memberOf(members []domain.DeclaredParcelID, parcel domain.DeclaredParcelID) bool {
	for _, member := range members {
		if member == parcel {
			return true
		}
	}
	return false
}

func parcelsNamePacking(parcels []declaredParcelDraft) bool {
	for _, parcel := range parcels {
		if len(parcel.Packing) > 0 {
			return true
		}
	}
	return false
}

// parcelDraftOf 把存着的声明画像写回草案的那几格。测量值原样保全（"1.50" 不规范化），所以这一个来回不改一个字。
func parcelDraftOf(profile domain.DeclaredParcelProfile) declaredParcelDraft {
	measurement := profile.Measurement()
	draft := declaredParcelDraft{
		DeclaredWeightValue: measurement.Weight().Value().String(),
		DeclaredWeightUnit:  measurement.Weight().Unit().String(),
	}
	if dimensions, declared := measurement.Dimensions(); declared {
		draft.DeclaredLength = dimensions.Length().String()
		draft.DeclaredWidth = dimensions.Width().String()
		draft.DeclaredHeight = dimensions.Height().String()
		draft.DeclaredDimensionsUnit = dimensions.Unit().String()
	}
	return draft
}

// OnBehalfSupplementReception 是代录补充口对 Intake 的依赖。操作者渠道没配时装配点挂 UnconfiguredIntake。
type OnBehalfSupplementReception interface {
	IntakeSupplementOnBehalf(ctx context.Context, request *http.Request) (application.FormNewSubmissionVersionCommand, ports.OnBehalfRecord, error)
}

var _ OnBehalfSupplementReception = (*OnBehalfSupplementIntake)(nil)

// OnBehalfSupplementHandler 是代录补充口转交的编排：与客户渠道同一只受控补充编排，新版本立下了（或是它的重放）就把留痕落下。
type OnBehalfSupplementHandler interface {
	Handle(ctx context.Context, command application.FormNewSubmissionVersionCommand, record ports.OnBehalfRecord) (application.FormNewSubmissionVersionResult, error)
}

// NewSupplementShipmentRequestOnBehalfEndpoint 交回代录补充的 HTTP 入口。答复形状与客户渠道的补充口同一份。
func NewSupplementShipmentRequestOnBehalfEndpoint(intake OnBehalfSupplementReception, handler OnBehalfSupplementHandler) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		problem := legacyProblems(response)
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			problem(http.StatusMethodNotAllowed, codeMethodNotAllowed, "")
			return
		}
		command, record, err := intake.IntakeSupplementOnBehalf(request.Context(), request)
		if err != nil {
			answerIntakeFailure(problem, err)
			return
		}
		result, err := handler.Handle(request.Context(), command, record)
		if err != nil {
			answerCommandFailure(problem, err)
			return
		}
		writeSupplementOutcome(response, problem, result)
	})
}
