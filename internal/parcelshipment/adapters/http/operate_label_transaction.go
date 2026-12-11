package shipmenthttp

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 本文件是面单交易写链的运营入口（dox/decisions.md「产品形态」：依赖外部的环节先有手工口，渠道连接器后做）。
// 六口对应链上的六步：建立两形（操作员照合同手工指名渠道依据；按产品—渠道映射择优）、提交渠道、结果不确定、
// 记录渠道结果（照渠道回执录入）、后续动作。适配器不判断任何业务结果，只认证、译命令、映射答复。
//
// 两种授予：经办（建立、提交、不确定、后续动作）与录入渠道结果分开——经办的人不因此取得替渠道作答的资格。
// 载荷只有内容、没有身份：租户与录入人取认证结果；覆盖包裹按信封的租户核它当前已接受的委托。各步按件看操作者的客户可见
// 范围（ADR-0385）：这一步动到的件有一件看不见，与查不到同答不可见。
// 交易标识由调用方给：它是这一笔的重放身份，同标识再建一次读回既有那一笔（编排的重放规则）。

const (
	// OperatorDecisionLabelTransactionOperation 是面单交易经办。
	OperatorDecisionLabelTransactionOperation OperatorDecision = "LABEL_TRANSACTION_OPERATION"
	// OperatorDecisionLabelChannelResultEntry 是人工录入面单渠道结果。
	OperatorDecisionLabelChannelResultEntry OperatorDecision = "LABEL_CHANNEL_RESULT_ENTRY"
)

const (
	// codeChannelSelectionStopped：择优那一段停下（约束 / 计价输入 / 价卡未配置、成本不全、依赖故障）。登记参数或救依赖，不改请求。
	codeChannelSelectionStopped = "CHANNEL_SELECTION_STOPPED"
	// codeChannelBasisTranslationStopped：择优落定、译成七类依据那一段停下（账号使用授权或供应商协议未配置或对不上）。具名停下
	// 的那几格随答复带 reason，说停在哪一格；依赖故障不带。
	codeChannelBasisTranslationStopped = "CHANNEL_BASIS_TRANSLATION_STOPPED"
)

// labelBasisPayload 是手工指名的七类依据，键名与面单交易查阅读面同字（channelServicer 在读面上是服务提供方）。
// candidate 是这组依据在渠道候选上的名字，可缺席：手工指名时没有择优，用渠道账号充当候选名。evaluation 是 BUY
// 评价引用，手工指名时一般没有。
type labelBasisPayload struct {
	Candidate              string `json:"candidate"`
	ChannelAccount         string `json:"channelAccount"`
	AccountHolder          string `json:"accountHolder"`
	ChannelServicer        string `json:"channelServicer"`
	SettlementCounterparty string `json:"settlementCounterparty"`
	Contract               string `json:"contract"`
	Rate                   string `json:"rate"`
	ResponsibilityBasis    string `json:"responsibilityBasis"`
	Evaluation             string `json:"evaluation"`
}

// labelEstablishmentPayload 是手工建立的线格式。original 是所凭原件（合同、指令）的引用，可缺席。
type labelEstablishmentPayload struct {
	Transaction      string            `json:"transaction"`
	Parcels          []string          `json:"parcels"`
	Basis            labelBasisPayload `json:"basis"`
	PriorTransaction string            `json:"priorTransaction"`
	PriorLink        string            `json:"priorLink"`
	Original         string            `json:"original"`
}

// labelSelectedEstablishmentPayload 是择优建立的线格式：渠道不在里面，调用方给的是按哪笔映射、在哪个商业范围择优；
// 时点取现在。接受时解析回指取第一件覆盖包裹所属的委托。
type labelSelectedEstablishmentPayload struct {
	Transaction      string   `json:"transaction"`
	Parcels          []string `json:"parcels"`
	Scope            string   `json:"scope"`
	Mapping          string   `json:"mapping"`
	PriorTransaction string   `json:"priorTransaction"`
	PriorLink        string   `json:"priorLink"`
}

// labelTransactionStepPayload 是提交渠道与结果不确定的线格式：只指名交易。
type labelTransactionStepPayload struct {
	Transaction string `json:"transaction"`
}

type labelParcelResultPayload struct {
	Parcel     string `json:"parcel"`
	Accepted   bool   `json:"accepted"`
	Identifier string `json:"identifier"`
	Reason     string `json:"reason"`
}

// labelChannelResultPayload 是照渠道回执录入结果的线格式。observedAt 是渠道给出结果的时刻，不得晚于现在；original
// 必带——渠道的回执、邮件或门户截图的编号或存档引用。
type labelChannelResultPayload struct {
	Transaction string                     `json:"transaction"`
	Outcome     string                     `json:"outcome"`
	ObservedAt  string                     `json:"observedAt"`
	Parcels     []labelParcelResultPayload `json:"parcels"`
	Original    string                     `json:"original"`
}

// labelFollowUpPayload 是后续动作的线格式。parcels 为空即整笔范围。
type labelFollowUpPayload struct {
	Transaction string   `json:"transaction"`
	Kind        string   `json:"kind"`
	Parcels     []string `json:"parcels"`
	Reason      string   `json:"reason"`
	OccurredAt  string   `json:"occurredAt"`
}

// labelDocumentAttachmentPayload 是操作员上传面单文件的线格式：从渠道门户下载的那份件原样 base64 进 body；format 是
// 渠道叫它的词（PDF、PNG、ZPL……），mediaType 可缺席（按 format 推常见的几种）；granularity 两格 PER_PARCEL / PER_BATCH；
// observedAt 是渠道交出这份件的时刻；original 必带——门户的下单号或存档引用。
type labelDocumentAttachmentPayload struct {
	Transaction string   `json:"transaction"`
	Role        string   `json:"role"`
	Format      string   `json:"format"`
	MediaType   string   `json:"mediaType"`
	Granularity string   `json:"granularity"`
	Parcels     []string `json:"parcels"`
	ObservedAt  string   `json:"observedAt"`
	Original    string   `json:"original"`
	Body        string   `json:"body"`
}

// maxLabelDocumentBodyBytes 是一份上传件解码后的上限。面单文件是一两页 PDF 或一张栅格图，8 MiB 容得下任何一家的
// 批面单；再大的不是面单。
const maxLabelDocumentBodyBytes = 8 << 20

// LabelTransactionIntake 把一次已认证的接入请求翻译成链上某一步的命令。
type LabelTransactionIntake interface {
	IntakeLabelEstablishment(ctx context.Context, request *http.Request) (application.EstablishLabelTransactionManuallyCommand, error)
	IntakeLabelSelectedEstablishment(ctx context.Context, request *http.Request, now time.Time) (application.EstablishSelectedLabelTransactionCommand, error)
	IntakeLabelSubmission(ctx context.Context, request *http.Request) (application.SubmitLabelTransactionCommand, error)
	IntakeLabelResultUncertainty(ctx context.Context, request *http.Request) (application.MarkLabelResultUncertainCommand, error)
	IntakeLabelChannelResult(ctx context.Context, request *http.Request, now time.Time) (application.RecordLabelChannelResultManuallyCommand, error)
	IntakeLabelFollowUpAction(ctx context.Context, request *http.Request, now time.Time) (application.AppendLabelFollowUpActionCommand, error)
	IntakeLabelDocumentAttachment(ctx context.Context, request *http.Request, now time.Time) (application.AttachLabelDocumentCommand, error)
}

var _ LabelTransactionIntake = (*OperatorDecisionIntake)(nil)

// LabelTransactionOperator 是本适配器转交的编排：手工两步进手工编排，择优建立进前置步编排，其余三步进 06 编排，
// 上传面单文件进带存放的追加编排。
type LabelTransactionOperator interface {
	EstablishManually(ctx context.Context, command application.EstablishLabelTransactionManuallyCommand) (application.LabelTransactionResult, error)
	EstablishSelected(ctx context.Context, command application.EstablishSelectedLabelTransactionCommand) (application.SelectedLabelTransactionResult, error)
	SubmitToChannel(ctx context.Context, command application.SubmitLabelTransactionCommand) (application.LabelTransactionResult, error)
	MarkResultUncertain(ctx context.Context, command application.MarkLabelResultUncertainCommand) (application.LabelTransactionResult, error)
	RecordChannelResultManually(ctx context.Context, command application.RecordLabelChannelResultManuallyCommand) (application.LabelTransactionResult, error)
	AppendFollowUpAction(ctx context.Context, command application.AppendLabelFollowUpActionCommand) (application.LabelTransactionResult, error)
	AttachLabelDocument(ctx context.Context, command application.AttachLabelDocumentCommand) (application.LabelTransactionResult, error)
}

// IntakeLabelEstablishment 译手工建立（`/label-transactions/establishments`）。
func (intake *OperatorDecisionIntake) IntakeLabelEstablishment(ctx context.Context, request *http.Request) (application.EstablishLabelTransactionManuallyCommand, error) {
	none := application.EstablishLabelTransactionManuallyCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionLabelTransactionOperation)
	if err != nil {
		return none, err
	}
	var payload labelEstablishmentPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, err
	}
	original, err := optionalReferenceText("original", payload.Original)
	if err != nil {
		return none, err
	}
	basis, err := labelBasisOf(payload.Basis)
	if err != nil {
		return none, err
	}
	establishment, err := intake.labelEstablishmentOf(ctx, operator, payload.Transaction, payload.Parcels, payload.PriorTransaction, payload.PriorLink)
	if err != nil {
		return none, err
	}
	establishment.Basis = basis
	return application.EstablishLabelTransactionManuallyCommand{
		Establishment: establishment,
		Entry:         application.ManualLabelEntry{EnteredBy: operatorEvidence(operator), Original: original},
	}, nil
}

// IntakeLabelSelectedEstablishment 译择优建立（`/label-transactions/selected-establishments`）。
func (intake *OperatorDecisionIntake) IntakeLabelSelectedEstablishment(ctx context.Context, request *http.Request, now time.Time) (application.EstablishSelectedLabelTransactionCommand, error) {
	none := application.EstablishSelectedLabelTransactionCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionLabelTransactionOperation)
	if err != nil {
		return none, err
	}
	var payload labelSelectedEstablishmentPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, err
	}
	return intake.selectedEstablishmentOf(ctx, operator, payload, now)
}

// selectedEstablishmentOf 把择优建立的那几格译成命令。择优建立口与并列裁决口共用：后者在命令上再挂一份裁决。
func (intake *OperatorDecisionIntake) selectedEstablishmentOf(
	ctx context.Context,
	operator OperatorIdentity,
	payload labelSelectedEstablishmentPayload,
	now time.Time,
) (application.EstablishSelectedLabelTransactionCommand, error) {
	none := application.EstablishSelectedLabelTransactionCommand{}
	tenant := operator.Tenant
	scope, err := domain.NewCommercialScopeReference(payload.Scope)
	if err != nil {
		return none, fmt.Errorf("%w: scope: %v", ErrMalformedRequest, err)
	}
	mapping, err := domain.NewProductChannelMappingReference(payload.Mapping)
	if err != nil {
		return none, fmt.Errorf("%w: mapping: %v", ErrMalformedRequest, err)
	}
	establishment, err := intake.labelEstablishmentOf(ctx, operator, payload.Transaction, payload.Parcels, payload.PriorTransaction, payload.PriorLink)
	if err != nil {
		return none, err
	}
	// 接受时解析回指按第一件覆盖包裹所属的委托取：择优查询只认一件，覆盖多件时它们同属一份委托是调用方的事。
	_, identity, err := intake.locateVisibleParcel(ctx, operator, payload.Parcels[0])
	if err != nil {
		return none, err
	}
	return application.EstablishSelectedLabelTransactionCommand{
		Tenant:         establishment.Tenant,
		TransactionID:  establishment.TransactionID,
		CoveredParcels: establishment.CoveredParcels,
		Selection: ports.ChannelSelectionQuery{
			Tenant:   tenant,
			Scope:    scope,
			Mapping:  mapping,
			At:       now.UTC(),
			Shipment: identity,
			Parcel:   establishment.CoveredParcels[0],
		},
		PriorTransactionID: establishment.PriorTransactionID,
		PriorLinkKind:      establishment.PriorLinkKind,
	}, nil
}

// IntakeLabelSubmission 译提交渠道（`/label-transactions/channel-submissions`）：操作员已在渠道门户下了单，把交易标成已提交。
func (intake *OperatorDecisionIntake) IntakeLabelSubmission(ctx context.Context, request *http.Request) (application.SubmitLabelTransactionCommand, error) {
	tenant, transaction, err := intake.labelStepOf(ctx, request, OperatorDecisionLabelTransactionOperation)
	if err != nil {
		return application.SubmitLabelTransactionCommand{}, err
	}
	return application.SubmitLabelTransactionCommand{Tenant: tenant, TransactionID: transaction}, nil
}

// IntakeLabelResultUncertainty 译结果不确定（`/label-transactions/result-uncertainties`）。
func (intake *OperatorDecisionIntake) IntakeLabelResultUncertainty(ctx context.Context, request *http.Request) (application.MarkLabelResultUncertainCommand, error) {
	tenant, transaction, err := intake.labelStepOf(ctx, request, OperatorDecisionLabelTransactionOperation)
	if err != nil {
		return application.MarkLabelResultUncertainCommand{}, err
	}
	return application.MarkLabelResultUncertainCommand{Tenant: tenant, TransactionID: transaction}, nil
}

// IntakeLabelChannelResult 译照渠道回执录入的渠道结果（`/label-transactions/channel-results`）。按录入渠道结果这一种决定认证。
func (intake *OperatorDecisionIntake) IntakeLabelChannelResult(ctx context.Context, request *http.Request, now time.Time) (application.RecordLabelChannelResultManuallyCommand, error) {
	none := application.RecordLabelChannelResultManuallyCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionLabelChannelResultEntry)
	if err != nil {
		return none, err
	}
	var payload labelChannelResultPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, err
	}
	transaction, err := domain.NewLabelTransactionID(payload.Transaction)
	if err != nil {
		return none, fmt.Errorf("%w: transaction: %v", ErrMalformedRequest, err)
	}
	// 渠道结果定的是整笔交易，逐件结果只是它的明细：整笔覆盖的件都要看得见。
	if err := intake.requireVisibleLabelTransaction(ctx, operator, transaction); err != nil {
		return none, err
	}
	original, err := optionalReferenceText("original", payload.Original)
	if err != nil {
		return none, err
	}
	if original == "" {
		return none, fmt.Errorf("%w: original is required for a manually entered channel result", ErrMalformedRequest)
	}
	outcome, err := parseLabelResultOutcome(payload.Outcome)
	if err != nil {
		return none, err
	}
	observedAt, err := parsePastInstant("observedAt", payload.ObservedAt, now)
	if err != nil {
		return none, err
	}
	results := make([]domain.LabelTransactionParcelResultSpec, 0, len(payload.Parcels))
	for index, row := range payload.Parcels {
		parcel, err := domain.NewDeclaredParcelID(row.Parcel)
		if err != nil {
			return none, fmt.Errorf("%w: parcels[%d].parcel: %v", ErrMalformedRequest, index, err)
		}
		spec := domain.LabelTransactionParcelResultSpec{Parcel: parcel, Accepted: row.Accepted}
		if strings.TrimSpace(row.Identifier) != "" {
			if spec.Identifier, err = domain.NewChannelParcelIdentifier(row.Identifier); err != nil {
				return none, fmt.Errorf("%w: parcels[%d].identifier: %v", ErrMalformedRequest, index, err)
			}
		}
		if strings.TrimSpace(row.Reason) != "" {
			if spec.Reason, err = domain.NewChannelResultReasonReference(row.Reason); err != nil {
				return none, fmt.Errorf("%w: parcels[%d].reason: %v", ErrMalformedRequest, index, err)
			}
		}
		results = append(results, spec)
	}
	return application.RecordLabelChannelResultManuallyCommand{
		Result: application.RecordLabelChannelResultCommand{
			Tenant:        operator.Tenant,
			TransactionID: transaction,
			Outcome:       outcome,
			ParcelResults: results,
			ObservedAt:    observedAt,
		},
		Entry: application.ManualLabelEntry{EnteredBy: operatorEvidence(operator), Original: original},
	}, nil
}

// IntakeLabelFollowUpAction 译后续动作（`/label-transactions/follow-up-actions`）。
func (intake *OperatorDecisionIntake) IntakeLabelFollowUpAction(ctx context.Context, request *http.Request, now time.Time) (application.AppendLabelFollowUpActionCommand, error) {
	none := application.AppendLabelFollowUpActionCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionLabelTransactionOperation)
	if err != nil {
		return none, err
	}
	var payload labelFollowUpPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, err
	}
	transaction, err := domain.NewLabelTransactionID(payload.Transaction)
	if err != nil {
		return none, fmt.Errorf("%w: transaction: %v", ErrMalformedRequest, err)
	}
	kind, err := parseFollowUpActionKind(payload.Kind)
	if err != nil {
		return none, err
	}
	reason, err := domain.NewChannelResultReasonReference(payload.Reason)
	if err != nil {
		return none, fmt.Errorf("%w: reason: %v", ErrMalformedRequest, err)
	}
	occurredAt, err := parsePastInstant("occurredAt", payload.OccurredAt, now)
	if err != nil {
		return none, err
	}
	parcels, err := declaredParcelsOf(payload.Parcels)
	if err != nil {
		return none, err
	}
	// 点了件的后续动作只动点到的那几件；没点即整笔范围。
	if err := intake.requireVisibleLabelTransaction(ctx, operator, transaction, parcels...); err != nil {
		return none, err
	}
	return application.AppendLabelFollowUpActionCommand{
		Tenant:        operator.Tenant,
		TransactionID: transaction,
		Kind:          kind,
		Parcels:       parcels,
		Reason:        reason,
		OccurredAt:    occurredAt,
	}, nil
}

// IntakeLabelDocumentAttachment 译操作员上传的面单文件（`/label-transactions/label-documents`）。按录入渠道结果这一种
// 决定认证：这份件是渠道交出的东西，替渠道把它交进来与替渠道录结果是同一种资格。
func (intake *OperatorDecisionIntake) IntakeLabelDocumentAttachment(ctx context.Context, request *http.Request, now time.Time) (application.AttachLabelDocumentCommand, error) {
	none := application.AttachLabelDocumentCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionLabelChannelResultEntry)
	if err != nil {
		return none, err
	}
	var payload labelDocumentAttachmentPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, err
	}
	transaction, err := domain.NewLabelTransactionID(payload.Transaction)
	if err != nil {
		return none, fmt.Errorf("%w: transaction: %v", ErrMalformedRequest, err)
	}
	role, err := domain.NewLabelDocumentRole(strings.TrimSpace(payload.Role))
	if err != nil {
		return none, fmt.Errorf("%w: role: %v", ErrMalformedRequest, err)
	}
	format, err := domain.NewLabelDocumentFormat(strings.ToUpper(strings.TrimSpace(payload.Format)))
	if err != nil {
		return none, fmt.Errorf("%w: format: %v", ErrMalformedRequest, err)
	}
	granularity, err := parseLabelDocumentGranularity(payload.Granularity)
	if err != nil {
		return none, err
	}
	parcels, err := declaredParcelsOf(payload.Parcels)
	if err != nil {
		return none, err
	}
	// 上传的件盖着它点名的那几件；没点即盖着整笔。
	if err := intake.requireVisibleLabelTransaction(ctx, operator, transaction, parcels...); err != nil {
		return none, err
	}
	observedAt, err := parsePastInstant("observedAt", payload.ObservedAt, now)
	if err != nil {
		return none, err
	}
	original, err := optionalReferenceText("original", payload.Original)
	if err != nil {
		return none, err
	}
	if original == "" {
		return none, fmt.Errorf("%w: original is required for an uploaded label document", ErrMalformedRequest)
	}
	body, err := decodeLabelDocumentBody(payload.Body)
	if err != nil {
		return none, err
	}
	mediaType := strings.TrimSpace(payload.MediaType)
	if mediaType == "" {
		mediaType = labelDocumentMediaTypeOf(format)
	}
	return application.AttachLabelDocumentCommand{
		Tenant:         operator.Tenant,
		TransactionID:  transaction,
		Role:           role,
		Format:         format,
		MediaType:      mediaType,
		Granularity:    granularity,
		CoveredParcels: parcels,
		Body:           body,
		ObservedAt:     observedAt,
		Entry:          application.ManualLabelEntry{EnteredBy: operatorEvidence(operator), Original: original},
	}, nil
}

// decodeLabelDocumentBody 解 base64 的本体，解码后超上限或为空都是坏报文。
func decodeLabelDocumentBody(raw string) ([]byte, error) {
	encoded := strings.TrimSpace(raw)
	if encoded == "" {
		return nil, fmt.Errorf("%w: body is required", ErrMalformedRequest)
	}
	if base64.StdEncoding.DecodedLen(len(encoded)) > maxLabelDocumentBodyBytes {
		return nil, fmt.Errorf("%w: body exceeds %d bytes", ErrMalformedRequest, maxLabelDocumentBodyBytes)
	}
	body, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, fmt.Errorf("%w: body is not base64: %v", ErrMalformedRequest, err)
	}
	if len(body) == 0 || len(body) > maxLabelDocumentBodyBytes {
		return nil, fmt.Errorf("%w: body is empty or exceeds %d bytes", ErrMalformedRequest, maxLabelDocumentBodyBytes)
	}
	return body, nil
}

// labelDocumentMediaTypeOf 按格式词推媒体类型。只认几种公开的面单格式；认不出的按字节流，下载口照样能交出文件，
// 只是浏览器不内嵌显示。
func labelDocumentMediaTypeOf(format domain.LabelDocumentFormat) string {
	switch strings.ToUpper(format.String()) {
	case "PDF":
		return "application/pdf"
	case "PNG":
		return "image/png"
	case "JPG", "JPEG":
		return "image/jpeg"
	case "GIF":
		return "image/gif"
	case "TIF", "TIFF":
		return "image/tiff"
	case "ZPL", "ZPLII", "EPL", "EPL2":
		return "text/plain; charset=utf-8"
	case "SVG":
		return "image/svg+xml"
	default:
		return "application/octet-stream"
	}
}

func parseLabelDocumentGranularity(raw string) (domain.LabelDocumentGranularity, error) {
	for _, granularity := range []domain.LabelDocumentGranularity{domain.LabelDocumentPerParcel, domain.LabelDocumentPerBatch} {
		if granularity.String() == strings.TrimSpace(raw) {
			return granularity, nil
		}
	}
	return domain.LabelDocumentGranularityInvalid, fmt.Errorf("%w: granularity %q is not PER_PARCEL or PER_BATCH", ErrMalformedRequest, raw)
}

// labelStepOf 是只指名交易的几步共用的认证与解码。这几步动的都是整笔交易，覆盖的每一件都要看得见。
func (intake *OperatorDecisionIntake) labelStepOf(ctx context.Context, request *http.Request, decision OperatorDecision) (domain.TenantID, domain.LabelTransactionID, error) {
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), decision)
	if err != nil {
		return domain.TenantID{}, domain.LabelTransactionID{}, err
	}
	var payload labelTransactionStepPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return domain.TenantID{}, domain.LabelTransactionID{}, err
	}
	transaction, err := domain.NewLabelTransactionID(payload.Transaction)
	if err != nil {
		return domain.TenantID{}, domain.LabelTransactionID{}, fmt.Errorf("%w: transaction: %v", ErrMalformedRequest, err)
	}
	if err := intake.requireVisibleLabelTransaction(ctx, operator, transaction); err != nil {
		return domain.TenantID{}, domain.LabelTransactionID{}, err
	}
	return operator.Tenant, transaction, nil
}

// labelEstablishmentOf 收两形建立共有的几格：交易标识、覆盖包裹（逐件按租户核它当前已接受的委托，且落在操作者看得见的
// 客户账户上）、原交易关系。关系两格成对：给了一格没给另一格是坏报文。指名的原交易同样要整笔看得见——换单接的是它覆盖的件。
func (intake *OperatorDecisionIntake) labelEstablishmentOf(
	ctx context.Context,
	operator OperatorIdentity,
	rawTransaction string,
	rawParcels []string,
	rawPrior, rawLink string,
) (application.EstablishLabelTransactionCommand, error) {
	none := application.EstablishLabelTransactionCommand{}
	transaction, err := domain.NewLabelTransactionID(rawTransaction)
	if err != nil {
		return none, fmt.Errorf("%w: transaction: %v", ErrMalformedRequest, err)
	}
	if len(rawParcels) == 0 {
		return none, fmt.Errorf("%w: parcels: at least one covered parcel is required", ErrMalformedRequest)
	}
	command := application.EstablishLabelTransactionCommand{Tenant: operator.Tenant, TransactionID: transaction}
	hasPrior, hasLink := strings.TrimSpace(rawPrior) != "", strings.TrimSpace(rawLink) != ""
	if hasPrior != hasLink {
		return none, fmt.Errorf("%w: priorTransaction and priorLink come together", ErrMalformedRequest)
	}
	if hasPrior {
		if command.PriorTransactionID, err = domain.NewLabelTransactionID(rawPrior); err != nil {
			return none, fmt.Errorf("%w: priorTransaction: %v", ErrMalformedRequest, err)
		}
		if command.PriorLinkKind, err = parseLabelLinkKind(rawLink); err != nil {
			return none, err
		}
		if err := intake.requireVisibleLabelTransaction(ctx, operator, command.PriorTransactionID); err != nil {
			return none, err
		}
	}
	for index, raw := range rawParcels {
		parcel, _, err := intake.locateVisibleParcel(ctx, operator, raw)
		if err != nil {
			if errors.Is(err, ErrMalformedRequest) {
				return none, fmt.Errorf("%w: parcels[%d]: %v", ErrMalformedRequest, index, err)
			}
			return none, err
		}
		command.CoveredParcels = append(command.CoveredParcels, parcel)
	}
	return command, nil
}

// labelBasisOf 把手工指名的七类依据译成择优结果同一份对象：候选名缺席时用渠道账号充当。空白格由构造门拒。
func labelBasisOf(payload labelBasisPayload) (domain.SelectedChannelBasis, error) {
	none := domain.SelectedChannelBasis{}
	candidateName := strings.TrimSpace(payload.Candidate)
	if candidateName == "" {
		candidateName = strings.TrimSpace(payload.ChannelAccount)
	}
	var spec domain.SelectedChannelBasisSpec
	var err error
	if spec.Candidate, err = domain.NewChannelCandidateID(candidateName); err != nil {
		return none, fmt.Errorf("%w: basis.channelAccount: %v", ErrMalformedRequest, err)
	}
	if spec.ChannelAccount, err = domain.NewChannelAccountReference(payload.ChannelAccount); err != nil {
		return none, fmt.Errorf("%w: basis.channelAccount: %v", ErrMalformedRequest, err)
	}
	if spec.AccountHolder, err = domain.NewChannelAccountHolderReference(payload.AccountHolder); err != nil {
		return none, fmt.Errorf("%w: basis.accountHolder: %v", ErrMalformedRequest, err)
	}
	if spec.ServiceProvider, err = domain.NewChannelServiceProviderReference(payload.ChannelServicer); err != nil {
		return none, fmt.Errorf("%w: basis.channelServicer: %v", ErrMalformedRequest, err)
	}
	if spec.SettlementCounterparty, err = domain.NewSettlementCounterpartyReference(payload.SettlementCounterparty); err != nil {
		return none, fmt.Errorf("%w: basis.settlementCounterparty: %v", ErrMalformedRequest, err)
	}
	if spec.Contract, err = domain.NewChannelContractReference(payload.Contract); err != nil {
		return none, fmt.Errorf("%w: basis.contract: %v", ErrMalformedRequest, err)
	}
	if spec.Rate, err = domain.NewChannelRateReference(payload.Rate); err != nil {
		return none, fmt.Errorf("%w: basis.rate: %v", ErrMalformedRequest, err)
	}
	if spec.ResponsibilityBasis, err = domain.NewResponsibilityBasisSnapshotReference(payload.ResponsibilityBasis); err != nil {
		return none, fmt.Errorf("%w: basis.responsibilityBasis: %v", ErrMalformedRequest, err)
	}
	if strings.TrimSpace(payload.Evaluation) != "" {
		if spec.Evaluation, err = domain.NewChannelCostEvaluationReference(payload.Evaluation); err != nil {
			return none, fmt.Errorf("%w: basis.evaluation: %v", ErrMalformedRequest, err)
		}
	}
	basis, err := domain.NewSelectedChannelBasis(spec)
	if err != nil {
		return none, fmt.Errorf("%w: basis: %v", ErrMalformedRequest, err)
	}
	return basis, nil
}

func declaredParcelsOf(raw []string) ([]domain.DeclaredParcelID, error) {
	parcels := make([]domain.DeclaredParcelID, 0, len(raw))
	for index, value := range raw {
		parcel, err := domain.NewDeclaredParcelID(value)
		if err != nil {
			return nil, fmt.Errorf("%w: parcels[%d]: %v", ErrMalformedRequest, index, err)
		}
		parcels = append(parcels, parcel)
	}
	return parcels, nil
}

// optionalReferenceText 收一格可缺席的引用文字：去两端空白，长度与控制字符的门同订舱答复手工口。
func optionalReferenceText(field, raw string) (string, error) {
	text := strings.TrimSpace(raw)
	if len(text) > 500 || strings.IndexFunc(text, unicode.IsControl) >= 0 {
		return "", fmt.Errorf("%w: %s is too long or carries control characters", ErrMalformedRequest, field)
	}
	return text, nil
}

// parsePastInstant 解一格必带、不得晚于现在的时刻：渠道结果与后续动作都是渠道那边已经发生的事。
func parsePastInstant(field, raw string, now time.Time) (time.Time, error) {
	if strings.TrimSpace(raw) == "" {
		return time.Time{}, fmt.Errorf("%w: %s is required", ErrMalformedRequest, field)
	}
	instant, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(raw))
	if err != nil {
		return time.Time{}, fmt.Errorf("%w: %s: %v", ErrMalformedRequest, field, err)
	}
	if instant.After(now) {
		return time.Time{}, fmt.Errorf("%w: %s is in the future", ErrMalformedRequest, field)
	}
	return instant.UTC(), nil
}

func parseLabelResultOutcome(raw string) (domain.LabelTransactionState, error) {
	for _, state := range []domain.LabelTransactionState{domain.LabelTransactionSucceeded, domain.LabelTransactionPartiallySucceeded, domain.LabelTransactionFailed} {
		if state.String() == raw {
			return state, nil
		}
	}
	return domain.LabelTransactionStateInvalid, fmt.Errorf("%w: outcome %q is not a channel result (SUCCEEDED, PARTIALLY_SUCCEEDED, FAILED)", ErrMalformedRequest, raw)
}

func parseFollowUpActionKind(raw string) (domain.FollowUpActionKind, error) {
	for _, kind := range []domain.FollowUpActionKind{domain.ChannelVoidAction, domain.ChannelRefundAction, domain.ChannelReplacementAction} {
		if kind.String() == raw {
			return kind, nil
		}
	}
	return domain.FollowUpActionKindInvalid, fmt.Errorf("%w: kind %q is not a follow-up action (CHANNEL_VOID, CHANNEL_REFUND, REPLACEMENT)", ErrMalformedRequest, raw)
}

func parseLabelLinkKind(raw string) (domain.LabelTransactionLinkKind, error) {
	for _, kind := range []domain.LabelTransactionLinkKind{domain.LabelTransactionRetry, domain.LabelTransactionReplacement} {
		if kind.String() == strings.TrimSpace(raw) {
			return kind, nil
		}
	}
	return domain.LabelTransactionLinkKindInvalid, fmt.Errorf("%w: priorLink %q is not a link kind (RETRY, REPLACEMENT)", ErrMalformedRequest, raw)
}

// NewEstablishLabelTransactionEndpoint 交回手工建立口（POST /label-transactions/establishments）。
func NewEstablishLabelTransactionEndpoint(intake LabelTransactionIntake, operator LabelTransactionOperator) http.Handler {
	return labelTransactionEndpoint(intake.IntakeLabelEstablishment, operator.EstablishManually)
}

// NewSubmitLabelTransactionEndpoint 交回提交渠道口（POST /label-transactions/channel-submissions）。
func NewSubmitLabelTransactionEndpoint(intake LabelTransactionIntake, operator LabelTransactionOperator) http.Handler {
	return labelTransactionEndpoint(intake.IntakeLabelSubmission, operator.SubmitToChannel)
}

// NewMarkLabelResultUncertainEndpoint 交回结果不确定口（POST /label-transactions/result-uncertainties）。
func NewMarkLabelResultUncertainEndpoint(intake LabelTransactionIntake, operator LabelTransactionOperator) http.Handler {
	return labelTransactionEndpoint(intake.IntakeLabelResultUncertainty, operator.MarkResultUncertain)
}

// NewRecordLabelChannelResultEndpoint 交回渠道结果录入口（POST /label-transactions/channel-results）。
func NewRecordLabelChannelResultEndpoint(intake LabelTransactionIntake, operator LabelTransactionOperator, now func() time.Time) http.Handler {
	return labelTransactionEndpoint(
		func(ctx context.Context, request *http.Request) (application.RecordLabelChannelResultManuallyCommand, error) {
			return intake.IntakeLabelChannelResult(ctx, request, now())
		},
		operator.RecordChannelResultManually)
}

// NewAppendLabelFollowUpActionEndpoint 交回后续动作口（POST /label-transactions/follow-up-actions）。
func NewAppendLabelFollowUpActionEndpoint(intake LabelTransactionIntake, operator LabelTransactionOperator, now func() time.Time) http.Handler {
	return labelTransactionEndpoint(
		func(ctx context.Context, request *http.Request) (application.AppendLabelFollowUpActionCommand, error) {
			return intake.IntakeLabelFollowUpAction(ctx, request, now())
		},
		operator.AppendFollowUpAction)
}

// NewAttachLabelDocumentEndpoint 交回上传面单文件口（POST /label-transactions/label-documents）。
func NewAttachLabelDocumentEndpoint(intake LabelTransactionIntake, operator LabelTransactionOperator, now func() time.Time) http.Handler {
	return labelTransactionEndpoint(
		func(ctx context.Context, request *http.Request) (application.AttachLabelDocumentCommand, error) {
			return intake.IntakeLabelDocumentAttachment(ctx, request, now())
		},
		operator.AttachLabelDocument)
}

// LabelDocumentReader 是下载口读本体的窄面：ports.LabelDocumentStore 的读半边。
type LabelDocumentReader interface {
	FindLabelDocument(ctx context.Context, tenant domain.TenantID, digest domain.LabelDocumentDigest) (ports.LabelDocumentBody, bool, error)
}

var _ LabelDocumentReader = ports.LabelDocumentStore(nil)

const codeLabelDocumentNotFound = "LABEL_DOCUMENT_NOT_FOUND"

// NewReadLabelDocumentEndpoint 交回面单文件下载口（GET /label-documents?digest=…）。租户只取自查阅信封；摘要是本体的
// 唯一定位——它是读面上那条载荷记录交出来的那一格，调用方拿它来取，不另发一个文件号。答复是原样字节加媒体类型，
// `Content-Disposition: inline` 让浏览器能直接打印 PDF；不在册答 404。
func NewReadLabelDocumentEndpoint(intake LabelTransactionQueryIntake, reader LabelDocumentReader, visibility ports.LabelDocumentVisibility) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		query, err := intake.IntakeLabelTransactionQuery(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		digest, err := domain.NewLabelDocumentDigest(strings.TrimSpace(request.URL.Query().Get("digest")))
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		// 文件盖着的件有一件看不见，与本体不在同答：摘要是内容寻址，不能凭它试出别的客户的面单在不在。
		visible, err := visibility.LabelDocumentVisible(request.Context(), query.Scope, digest)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		if !visible {
			writeProblem(response, http.StatusNotFound, codeLabelDocumentNotFound)
			return
		}
		body, found, err := reader.FindLabelDocument(request.Context(), query.Scope.TenantID(), digest)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		if !found {
			writeProblem(response, http.StatusNotFound, codeLabelDocumentNotFound)
			return
		}
		response.Header().Set("Content-Type", body.MediaType)
		response.Header().Set("Content-Disposition", fmt.Sprintf("inline; filename=%q", labelDocumentFileName(digest, body.Format)))
		response.Header().Set("Cache-Control", "private, max-age=0")
		response.Header().Set("X-Content-Type-Options", "nosniff")
		response.WriteHeader(http.StatusOK)
		_, _ = response.Write(body.Bytes)
	})
}

// labelDocumentFileName 给浏览器一个能存的名字：摘要去掉算法前缀取前十六位，扩展名按格式词小写。
func labelDocumentFileName(digest domain.LabelDocumentDigest, format domain.LabelDocumentFormat) string {
	value := digest.String()
	if index := strings.IndexByte(value, ':'); index >= 0 {
		value = value[index+1:]
	}
	if len(value) > 16 {
		value = value[:16]
	}
	return "label-" + value + "." + strings.ToLower(format.String())
}

// NewEstablishSelectedLabelTransactionEndpoint 交回择优建立口（POST /label-transactions/selected-establishments）。择优或翻译
// 停下时按段标答 503：那两格的续办是登记参数（约束、价卡、账号使用授权、供应商协议）或救依赖，不是改请求。
func NewEstablishSelectedLabelTransactionEndpoint(intake LabelTransactionIntake, operator LabelTransactionOperator, now func() time.Time) http.Handler {
	return selectedEstablishmentEndpoint(
		func(ctx context.Context, request *http.Request) (application.EstablishSelectedLabelTransactionCommand, error) {
			return intake.IntakeLabelSelectedEstablishment(ctx, request, now())
		},
		operator.EstablishSelected)
}

// selectedEstablishmentEndpoint 是择优建立口与并列裁决口共用的传输层分流。
func selectedEstablishmentEndpoint(
	intake func(context.Context, *http.Request) (application.EstablishSelectedLabelTransactionCommand, error),
	establish func(context.Context, application.EstablishSelectedLabelTransactionCommand) (application.SelectedLabelTransactionResult, error),
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		result, err := establish(request.Context(), command)
		switch {
		case errors.Is(err, application.ErrChannelSelectionStopped):
			writeProblem(response, http.StatusServiceUnavailable, codeChannelSelectionStopped)
			return
		case errors.Is(err, application.ErrChannelBasisTranslationStopped):
			writeJSON(response, http.StatusServiceUnavailable, problemResponse{Error: problemDetail{
				Code: codeChannelBasisTranslationStopped, Reason: ports.ChannelBasisStopReasonOf(err),
			}})
			return
		case err != nil:
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeSelectedLabelTransactionOutcome(response, result)
	})
}

// labelTransactionEndpoint 是五口共用的传输层分流（与继续尝试决定口同款）：非 POST 405；接入失败按 Intake 映射；编排没形成
// 答案 5xx `NO_ANSWER_FORMED`。接入与编排两段各自交错误，分流按段看，不在一个返回位上混两种来路。
func labelTransactionEndpoint[Command any](
	intake func(context.Context, *http.Request) (Command, error),
	handle func(context.Context, Command) (application.LabelTransactionResult, error),
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		result, err := handle(request.Context(), command)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeLabelTransactionOutcome(response, result)
	})
}

// labelTransactionResponse 是五口共用的封闭响应形状。`outcome` 取应用结果枚举的原名；交易在场时带它此刻的身份几格；
// `包裹未开放`时带哪几件。
type labelTransactionResponse struct {
	Outcome       string                `json:"outcome"`
	Transaction   *labelTransactionBody `json:"transaction,omitempty"`
	ClosedParcels []string              `json:"closedParcels,omitempty"`
	// Cause 与 Field 只随`未受理`在场：哪一格不成立、为什么。前端原样示出，不据此分支。
	Cause string `json:"cause,omitempty"`
	Field string `json:"field,omitempty"`
}

type labelTransactionBody struct {
	TransactionID string                   `json:"transactionId"`
	State         string                   `json:"state"`
	Revision      int64                    `json:"revision"`
	Parcels       []string                 `json:"parcels"`
	ParcelResults []labelParcelResultBody  `json:"parcelResults,omitempty"`
	FollowUps     []labelFollowUpBody      `json:"followUpActions,omitempty"`
	Established   string                   `json:"establishedAt"`
	Submitted     string                   `json:"submittedAt,omitempty"`
	Observed      string                   `json:"resultObservedAt,omitempty"`
	PriorLink     *labelPriorLinkBody      `json:"priorLink,omitempty"`
	Basis         labelTransactionBasisRow `json:"basis"`
	Documents     []labelDocumentBody      `json:"labelDocuments,omitempty"`
}

// labelDocumentBody 是一条载荷记录的传输形。bodyStored 为真时拿 digest 去下载口取本体。
type labelDocumentBody struct {
	Role        string   `json:"role"`
	Format      string   `json:"format"`
	Granularity string   `json:"granularity"`
	Parcels     []string `json:"parcels"`
	Digest      string   `json:"digest"`
	BodyStored  bool     `json:"bodyStored"`
	ObservedAt  string   `json:"observedAt"`
}

type labelTransactionBasisRow struct {
	ChannelAccount         string `json:"channelAccount"`
	AccountHolder          string `json:"accountHolder"`
	ChannelServicer        string `json:"channelServicer"`
	SettlementCounterparty string `json:"settlementCounterparty"`
	Contract               string `json:"contract"`
	Rate                   string `json:"rate"`
	ResponsibilityBasis    string `json:"responsibilityBasis"`
}

type labelParcelResultBody struct {
	Parcel     string `json:"parcel"`
	Accepted   bool   `json:"accepted"`
	Identifier string `json:"identifier,omitempty"`
	Reason     string `json:"reason,omitempty"`
}

type labelFollowUpBody struct {
	Kind       string   `json:"kind"`
	Parcels    []string `json:"parcels,omitempty"`
	Reason     string   `json:"reason"`
	OccurredAt string   `json:"occurredAt"`
}

type labelPriorLinkBody struct {
	Transaction string `json:"transaction"`
	Kind        string `json:"kind"`
}

// selectedLabelTransactionResponse 是择优建立口的响应：前置步停在哪一格、选中的候选、建立一步的答复。selectionDecision 只随
// 并列与无人参选两格在场：这一次落下的那条决定的号与逐候选结果（出局的带因由），让答复本身说得出为什么没建成、该去哪条
// 决定接着办；没有金额，同择优决定查阅面。
type selectedLabelTransactionResponse struct {
	Outcome           string                        `json:"outcome"`
	Selected          string                        `json:"selectedCandidate,omitempty"`
	Establishment     *labelTransactionResponse     `json:"establishment,omitempty"`
	SelectionDecision *selectionDecisionSummaryBody `json:"selectionDecision,omitempty"`
}

// selectionDecisionSummaryBody 是答复里那条决定的摘要：号、结论与逐候选几格，形状取查阅面的同名几格。
type selectionDecisionSummaryBody struct {
	DecisionID string                          `json:"decisionId"`
	Conclusion string                          `json:"conclusion"`
	Mapping    string                          `json:"mapping"`
	Parcel     string                          `json:"parcel,omitempty"`
	Candidates []channelSelectionCandidateBody `json:"candidates"`
}

func selectionDecisionSummaryOf(decision domain.ChannelSelectionDecision) *selectionDecisionSummaryBody {
	body := &selectionDecisionSummaryBody{
		DecisionID: decision.ID().String(),
		Conclusion: decision.Conclusion().String(),
		Mapping:    decision.Subject().Mapping().String(),
		Candidates: make([]channelSelectionCandidateBody, 0, len(decision.Results())),
	}
	if parcel, recorded := decision.Parcel(); recorded {
		body.Parcel = parcel.String()
	}
	for _, result := range decision.Results() {
		candidate := channelSelectionCandidateBody{Candidate: result.Candidate().String(), Outcome: result.Outcome().String()}
		if evaluation, present := result.Evaluation(); present {
			candidate.Evaluation = evaluation.String()
		}
		if grade, excluded := result.Exclusion(); excluded {
			candidate.Exclusion = grade.String()
		}
		body.Candidates = append(body.Candidates, candidate)
	}
	return body
}

func labelTransactionResponseOf(result application.LabelTransactionResult) (labelTransactionResponse, bool) {
	outcome := result.Outcome().String()
	if outcome == "" {
		return labelTransactionResponse{}, false
	}
	body := labelTransactionResponse{Outcome: outcome, Cause: result.NotAcceptedCause(), Field: result.NotAcceptedField()}
	if transaction, present := result.Transaction(); present {
		body.Transaction = labelTransactionBodyOf(transaction)
	}
	for _, parcel := range result.ClosedParcels() {
		body.ClosedParcels = append(body.ClosedParcels, parcel.String())
	}
	return body, true
}

func labelTransactionBodyOf(transaction domain.LabelTransaction) *labelTransactionBody {
	body := &labelTransactionBody{
		TransactionID: transaction.ID().String(),
		State:         transaction.State().String(),
		Revision:      transaction.Revision(),
		Parcels:       []string{},
		Established:   transaction.EstablishedAt().UTC().Format(time.RFC3339Nano),
		Basis: labelTransactionBasisRow{
			ChannelAccount:         transaction.ChannelAccount().String(),
			AccountHolder:          transaction.AccountHolder().String(),
			ChannelServicer:        transaction.ServiceProvider().String(),
			SettlementCounterparty: transaction.SettlementCounterparty().String(),
			Contract:               transaction.Contract().String(),
			Rate:                   transaction.Rate().String(),
			ResponsibilityBasis:    transaction.ResponsibilityBasis().String(),
		},
	}
	for _, parcel := range transaction.CoveredParcels() {
		body.Parcels = append(body.Parcels, parcel.String())
	}
	for _, result := range transaction.ParcelResults() {
		body.ParcelResults = append(body.ParcelResults, labelParcelResultBody{
			Parcel: result.Parcel().String(), Accepted: result.Accepted(),
			Identifier: result.Identifier().String(), Reason: result.Reason().String(),
		})
	}
	for _, action := range transaction.FollowUpActions() {
		row := labelFollowUpBody{Kind: action.Kind().String(), Reason: action.Reason().String(), OccurredAt: action.OccurredAt().UTC().Format(time.RFC3339Nano)}
		for _, parcel := range action.Parcels() {
			row.Parcels = append(row.Parcels, parcel.String())
		}
		body.FollowUps = append(body.FollowUps, row)
	}
	if !transaction.SubmittedAt().IsZero() {
		body.Submitted = transaction.SubmittedAt().UTC().Format(time.RFC3339Nano)
	}
	if !transaction.ResultObservedAt().IsZero() {
		body.Observed = transaction.ResultObservedAt().UTC().Format(time.RFC3339Nano)
	}
	if link, present := transaction.PriorLink(); present {
		body.PriorLink = &labelPriorLinkBody{Transaction: link.PriorTransactionID().String(), Kind: link.Kind().String()}
	}
	for _, record := range transaction.LabelDocuments() {
		row := labelDocumentBody{
			Role:        record.Role().String(),
			Format:      record.Format().String(),
			Granularity: record.Granularity().String(),
			Parcels:     []string{},
			Digest:      record.Digest().String(),
			BodyStored:  record.BodyStored(),
			ObservedAt:  record.ObservedAt().UTC().Format(time.RFC3339Nano),
		}
		for _, parcel := range record.CoveredParcels() {
			row.Parcels = append(row.Parcels, parcel.String())
		}
		body.Documents = append(body.Documents, row)
	}
	return body
}

func writeLabelTransactionOutcome(response http.ResponseWriter, result application.LabelTransactionResult) {
	body, named := labelTransactionResponseOf(result)
	if !named {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	status := http.StatusOK
	if result.Outcome() == application.LabelTransactionApplied {
		status = http.StatusCreated
	}
	writeJSON(response, status, body)
}

func writeSelectedLabelTransactionOutcome(response http.ResponseWriter, result application.SelectedLabelTransactionResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	body := selectedLabelTransactionResponse{Outcome: outcome}
	if selected, present := result.Selected(); present {
		body.Selected = selected.Candidate().String()
	}
	if decision, present := result.SelectionDecision(); present {
		body.SelectionDecision = selectionDecisionSummaryOf(decision)
	}
	status := http.StatusOK
	if establishment, present := result.Establishment(); present {
		inner, named := labelTransactionResponseOf(establishment)
		if !named {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		body.Establishment = &inner
		if establishment.Outcome() == application.LabelTransactionApplied {
			status = http.StatusCreated
		}
	}
	writeJSON(response, status, body)
}
