package shipmenthttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 本文件是运单代录的撤回口与取消口（dox/decisions.md「运单代录」）：运营照客户的指令原件替客户撤回运单、取消包裹。
// 提交口在 on_behalf_submission.go。
// 两口挂操作者渠道「运营决定」能力面，认证的是「运单代录」这一种决定；进的是与客户渠道同一只编排，差的只有三样——
// 委托按委托标识在整个租户里找（不靠客户端来源拼），请求方写成代录的操作者，另记一行留痕（代录人与所凭原件）。
//
// 代录只办代录人看得见的客户账户（「数据可见范围」的客户账户一类）：代录是替某个客户办事，看不见这个客户的人不该能替它办。
// 看不见的与查不到的同答不可见，不让人凭委托标识试出别的客户有没有这一票；它与没有「运单代录」授予的那一格分开答。

// OperatorDecisionShipmentRequestRecordOnBehalf 是运单代录各口共用的那一种运营决定。
const OperatorDecisionShipmentRequestRecordOnBehalf OperatorDecision = "SHIPMENT_REQUEST_RECORD_ON_BEHALF"

// requestKeyPrefixOnBehalfWithdrawal 铸代录撤回请求自己的来源请求键：一份委托只有一个代录撤回的请求身份，同一原因再点一次是
// 重放，换了原因是来源冲突。它是来源请求键的命令前缀，叫法照首方族那一组（accessidentity 的 requestKeyPrefix…），不是标识前缀。
const requestKeyPrefixOnBehalfWithdrawal = "withdrawal-on-behalf:"

// OnBehalfIntake 是代录撤回与代录取消的 Intake。租户与代录人只取认证结果；载荷只有内容，多带任何一格即拒。
type OnBehalfIntake struct {
	authenticator OperatorAuthenticator
	targets       ports.OperatorDecisionTargets
	clock         ports.Clock
}

func NewOnBehalfIntake(authenticator OperatorAuthenticator, targets ports.OperatorDecisionTargets, clock ports.Clock) (*OnBehalfIntake, error) {
	if authenticator == nil || targets == nil || clock == nil {
		return nil, errors.New("parcel shipment http: on-behalf intake needs an authenticator, a target lookup and a clock")
	}
	return &OnBehalfIntake{authenticator: authenticator, targets: targets, clock: clock}, nil
}

// onBehalfWithdrawalPayload 是代录撤回的线格式。original 是客户那份撤回指令的原件引用（邮件、工单、通话记录的编号），必填。
type onBehalfWithdrawalPayload struct {
	ShipmentRequestID string `json:"shipmentRequestId"`
	Reason            string `json:"reason"`
	Original          string `json:"original"`
}

// onBehalfCancellationPayload 是代录取消的线格式，一次指名一件包裹。requestedAt 是客户提出取消的时刻：它进取消的内容摘要，
// 所以由载荷给、重放原样带上，不取服务端时钟。
type onBehalfCancellationPayload struct {
	ShipmentRequestID string `json:"shipmentRequestId"`
	ParcelID          string `json:"parcelId"`
	Reason            string `json:"reason"`
	RequestedAt       string `json:"requestedAt"`
	Original          string `json:"original"`
}

// locate 按认证出的租户与载荷指名的委托找出它原提交的来源身份。查不到、或它的客户账户不在代录人的可见范围里，同答
// ErrShipmentRequestNotVisible。
func (intake *OnBehalfIntake) locate(ctx context.Context, operator OperatorIdentity, rawID string) (domain.ShipmentRequestID, ports.OperatorDecisionTarget, error) {
	requestID, err := domain.NewShipmentRequestID(strings.TrimSpace(rawID))
	if err != nil {
		return domain.ShipmentRequestID{}, ports.OperatorDecisionTarget{}, malformedField("shipmentRequestId", err)
	}
	target, found, err := intake.targets.FindOperatorDecisionTarget(ctx, operator.Tenant, requestID)
	if err != nil {
		return domain.ShipmentRequestID{}, ports.OperatorDecisionTarget{}, fmt.Errorf("parcel shipment http: locate shipment request: %w", err)
	}
	if !found || !operator.Customers.Sees(target.Identity.CustomerAccountID()) {
		return domain.ShipmentRequestID{}, ports.OperatorDecisionTarget{}, ErrShipmentRequestNotVisible
	}
	return requestID, target, nil
}

// originalOf 收所凭原件：去掉首尾空白后不得为空。没有原件的代录不受理——「凭什么算数」这一格不能空着。
func originalOf(raw string) (string, error) {
	original := strings.TrimSpace(raw)
	if original == "" {
		return "", malformedField("original", errors.New("is blank"))
	}
	return original, nil
}

// IntakeWithdrawalOnBehalf 把一次代录撤回译成撤回命令与留痕。先认证、后读载荷。
func (intake *OnBehalfIntake) IntakeWithdrawalOnBehalf(
	ctx context.Context,
	request *http.Request,
) (application.WithdrawShipmentRequestCommand, ports.OnBehalfRecord, error) {
	none := application.WithdrawShipmentRequestCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionShipmentRequestRecordOnBehalf)
	if err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	var payload onBehalfWithdrawalPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	requestID, target, err := intake.locate(ctx, operator, payload.ShipmentRequestID)
	if err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	reason, err := domain.NewWithdrawalReasonReference(strings.TrimSpace(payload.Reason))
	if err != nil {
		return none, ports.OnBehalfRecord{}, malformedField("reason", err)
	}
	original, err := originalOf(payload.Original)
	if err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	requester, err := domain.NewOnBehalfWithdrawalRequester(operator.Operator)
	if err != nil {
		return none, ports.OnBehalfRecord{}, fmt.Errorf("parcel shipment http: on-behalf requester: %w", err)
	}
	source, err := domain.NewSource(operator.Operator)
	if err != nil {
		return none, ports.OnBehalfRecord{}, fmt.Errorf("parcel shipment http: on-behalf source: %w", err)
	}
	key, err := domain.NewSourceRequestKey(requestKeyPrefixOnBehalfWithdrawal + requestID.String())
	if err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	withdrawalIdentity, err := domain.NewSourceIdentity(operator.Tenant, target.Identity.CustomerAccountID(), source, key)
	if err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	digest, err := domain.CanonicalizeCustomerWithdrawal(domain.CustomerWithdrawalSpec{
		OriginalAccessRequestID: target.Identity.RequestKey().String(),
		ShipmentRequestID:       requestID.String(),
		Reason:                  reason,
	})
	if err != nil {
		return none, ports.OnBehalfRecord{}, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	now := intake.clock.Now().UTC()
	return application.WithdrawShipmentRequestCommand{
			Identity:           target.Identity,
			WithdrawalIdentity: withdrawalIdentity,
			PayloadDigest:      digest,
			OccurredAt:         now,
			ReceivedAt:         now,
			ShipmentRequestID:  requestID,
			SubmissionVersion:  target.CurrentVersion,
			Requester:          requester,
			Reason:             reason,
		}, ports.OnBehalfRecord{
			TenantID:          operator.Tenant,
			Kind:              domain.OnBehalfWithdrawal,
			RequestKey:        key.String(),
			ShipmentRequestID: requestID,
			CustomerAccount:   target.Identity.CustomerAccountID(),
			RecordedBy:        operator.Operator,
			Original:          original,
			RecordedAt:        now,
		}, nil
}

// IntakeCancellationOnBehalf 把一次代录取消译成取消命令与留痕。
func (intake *OnBehalfIntake) IntakeCancellationOnBehalf(
	ctx context.Context,
	request *http.Request,
) (application.CancelParcelCommand, ports.OnBehalfRecord, error) {
	none := application.CancelParcelCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionShipmentRequestRecordOnBehalf)
	if err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	var payload onBehalfCancellationPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	requestID, target, err := intake.locate(ctx, operator, payload.ShipmentRequestID)
	if err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	parcel, err := domain.NewDeclaredParcelID(strings.TrimSpace(payload.ParcelID))
	if err != nil {
		return none, ports.OnBehalfRecord{}, malformedField("parcelId", err)
	}
	reason, err := domain.NewCancellationReasonReference(strings.TrimSpace(payload.Reason))
	if err != nil {
		return none, ports.OnBehalfRecord{}, malformedField("reason", err)
	}
	requestedAt, err := time.Parse(time.RFC3339, strings.TrimSpace(payload.RequestedAt))
	if err != nil {
		return none, ports.OnBehalfRecord{}, malformedField("requestedAt", err)
	}
	now := intake.clock.Now().UTC()
	if requestedAt.After(now.Add(cancellationFutureSkew)) {
		return none, ports.OnBehalfRecord{}, malformedField("requestedAt", fmt.Errorf("is in the future"))
	}
	original, err := originalOf(payload.Original)
	if err != nil {
		return none, ports.OnBehalfRecord{}, err
	}
	requester, err := domain.NewOnBehalfCancellationRequester(operator.Operator)
	if err != nil {
		return none, ports.OnBehalfRecord{}, fmt.Errorf("parcel shipment http: on-behalf requester: %w", err)
	}
	return application.CancelParcelCommand{
			Identity:          target.Identity,
			ShipmentRequestID: requestID,
			CustomerAccount:   target.Identity.CustomerAccountID(),
			Parcel:            parcel,
			Requester:         requester,
			Reason:            reason,
			RequestedAt:       requestedAt.UTC(),
		}, ports.OnBehalfRecord{
			TenantID:          operator.Tenant,
			Kind:              domain.OnBehalfParcelCancellation,
			RequestKey:        target.Identity.RequestKey().String(),
			Parcel:            parcel.String(),
			ShipmentRequestID: requestID,
			CustomerAccount:   target.Identity.CustomerAccountID(),
			RecordedBy:        operator.Operator,
			Original:          original,
			RecordedAt:        now,
		}, nil
}

// OnBehalfWithdrawalHandler 与 OnBehalfCancellationHandler 是两口转交的编排：与客户渠道同一只，另把留痕在同一笔事务里
// 落下。事务边界归装配点。
type OnBehalfWithdrawalHandler interface {
	Handle(ctx context.Context, command application.WithdrawShipmentRequestCommand, record ports.OnBehalfRecord) (application.WithdrawShipmentRequestResult, error)
}

type OnBehalfCancellationHandler interface {
	Handle(ctx context.Context, command application.CancelParcelCommand, record ports.OnBehalfRecord) (application.CancelParcelResult, error)
}

// NewWithdrawShipmentRequestOnBehalfEndpoint 交回代录撤回的 HTTP 入口。答复形状与客户渠道的撤回口同一份。
func NewWithdrawShipmentRequestOnBehalfEndpoint(intake *OnBehalfIntake, handler OnBehalfWithdrawalHandler) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		problem := legacyProblems(response)
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			problem(http.StatusMethodNotAllowed, codeMethodNotAllowed, "")
			return
		}
		command, record, err := intake.IntakeWithdrawalOnBehalf(request.Context(), request)
		if err != nil {
			answerIntakeFailure(problem, err)
			return
		}
		result, err := handler.Handle(request.Context(), command, record)
		if err != nil {
			answerCommandFailure(problem, err)
			return
		}
		writeWithdrawalOutcome(response, problem, result)
	})
}

// NewCancelParcelOnBehalfEndpoint 交回代录取消的 HTTP 入口。答复形状与客户渠道的取消口同一份。
func NewCancelParcelOnBehalfEndpoint(intake *OnBehalfIntake, handler OnBehalfCancellationHandler) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		problem := legacyProblems(response)
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			problem(http.StatusMethodNotAllowed, codeMethodNotAllowed, "")
			return
		}
		command, record, err := intake.IntakeCancellationOnBehalf(request.Context(), request)
		if err != nil {
			answerIntakeFailure(problem, err)
			return
		}
		result, err := handler.Handle(request.Context(), command, record)
		if err != nil {
			answerCommandFailure(problem, err)
			return
		}
		writeCancellationOutcome(response, problem, result)
	})
}
