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

// 本文件是渠道连接器那一侧的运营入口：发往渠道（出向编排）、收口不确定（查询口）、在渠道上作废、登记与查看渠道端点。
// 发往、收口与作废按经办这一种授予；登记端点另一种授予——它决定钱从哪个账号出。

const (
	// OperatorDecisionLabelChannelEndpointRegistration 是登记渠道端点。
	OperatorDecisionLabelChannelEndpointRegistration OperatorDecision = "LABEL_CHANNEL_ENDPOINT_REGISTRATION"
	codeLabelChannelCallFailed                                        = "LABEL_CHANNEL_CALL_FAILED"
)

// labelChannelEndpointPayload 是登记渠道端点的线格式。timeoutMs 是一次调用等多久（毫秒，必填、无默认）；credentialVar 是凭据在
// 运行环境里的变量名（必带 IDP_PARCEL_LABEL_ 前缀与信封那个租户的租户段，值不进来）；settings 是这家渠道要的固定取值，键由适配器定义。
type labelChannelEndpointPayload struct {
	ChannelAccount string            `json:"channelAccount"`
	Kind           string            `json:"kind"`
	Endpoint       string            `json:"endpoint"`
	CredentialVar  string            `json:"credentialVar"`
	TimeoutMs      int64             `json:"timeoutMs"`
	Settings       map[string]string `json:"settings"`
}

// LabelChannelEndpointRegistrationCommand 是译好的登记命令。
type LabelChannelEndpointRegistrationCommand struct {
	Endpoint     domain.LabelChannelEndpoint
	RegisteredBy string
}

// labelChannelVoidPayload 是在渠道上作废的线格式：指名交易与其中一件包裹，reason 记在`渠道作废`动作上。
type labelChannelVoidPayload struct {
	Transaction string `json:"transaction"`
	Parcel      string `json:"parcel"`
	Reason      string `json:"reason"`
}

// LabelChannelIntake 译渠道侧各写口的请求。
type LabelChannelIntake interface {
	IntakeLabelChannelDispatch(ctx context.Context, request *http.Request) (application.DispatchLabelToChannelCommand, error)
	IntakeLabelChannelSettlement(ctx context.Context, request *http.Request) (application.SettleLabelSubmissionCommand, error)
	IntakeLabelChannelVoid(ctx context.Context, request *http.Request) (application.VoidLabelAtChannelCommand, error)
	IntakeLabelChannelEndpointRegistration(ctx context.Context, request *http.Request) (LabelChannelEndpointRegistrationCommand, error)
}

var _ LabelChannelIntake = (*OperatorDecisionIntake)(nil)

// LabelChannelOperator 是渠道侧转交的编排：发往、收口、作废三只，登记一只（事务壳在组合根）。登记交回落成的那一条。
type LabelChannelOperator interface {
	Dispatch(ctx context.Context, command application.DispatchLabelToChannelCommand) (application.LabelDispatchResult, error)
	Settle(ctx context.Context, command application.SettleLabelSubmissionCommand) (application.LabelSettlementResult, error)
	Void(ctx context.Context, command application.VoidLabelAtChannelCommand) (application.LabelVoidResult, error)
	RegisterEndpoint(ctx context.Context, command LabelChannelEndpointRegistrationCommand) (ports.LabelChannelEndpointRecord, error)
}

// LabelChannelEndpointsReader 是查看口读的窄面。
type LabelChannelEndpointsReader interface {
	ListCurrent(ctx context.Context, tenant domain.TenantID) ([]ports.LabelChannelEndpointRecord, error)
}

func (intake *OperatorDecisionIntake) IntakeLabelChannelDispatch(ctx context.Context, request *http.Request) (application.DispatchLabelToChannelCommand, error) {
	tenant, transaction, err := intake.labelStepOf(ctx, request, OperatorDecisionLabelTransactionOperation)
	if err != nil {
		return application.DispatchLabelToChannelCommand{}, err
	}
	return application.DispatchLabelToChannelCommand{Tenant: tenant, TransactionID: transaction}, nil
}

func (intake *OperatorDecisionIntake) IntakeLabelChannelSettlement(ctx context.Context, request *http.Request) (application.SettleLabelSubmissionCommand, error) {
	tenant, transaction, err := intake.labelStepOf(ctx, request, OperatorDecisionLabelTransactionOperation)
	if err != nil {
		return application.SettleLabelSubmissionCommand{}, err
	}
	return application.SettleLabelSubmissionCommand{Tenant: tenant, TransactionID: transaction}, nil
}

// IntakeLabelChannelVoid 译在渠道上作废（`/label-transactions/channel-voids`）。
func (intake *OperatorDecisionIntake) IntakeLabelChannelVoid(ctx context.Context, request *http.Request) (application.VoidLabelAtChannelCommand, error) {
	none := application.VoidLabelAtChannelCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionLabelTransactionOperation)
	if err != nil {
		return none, err
	}
	var payload labelChannelVoidPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, err
	}
	transaction, err := domain.NewLabelTransactionID(payload.Transaction)
	if err != nil {
		return none, fmt.Errorf("%w: transaction: %v", ErrMalformedRequest, err)
	}
	parcel, err := domain.NewDeclaredParcelID(payload.Parcel)
	if err != nil {
		return none, fmt.Errorf("%w: parcel: %v", ErrMalformedRequest, err)
	}
	reason, err := domain.NewChannelResultReasonReference(payload.Reason)
	if err != nil {
		return none, fmt.Errorf("%w: reason: %v", ErrMalformedRequest, err)
	}
	// 作废动的只是点名的那一件。
	if err := intake.requireVisibleLabelTransaction(ctx, operator, transaction, parcel); err != nil {
		return none, err
	}
	return application.VoidLabelAtChannelCommand{Tenant: operator.Tenant, TransactionID: transaction, Parcel: parcel, Reason: reason}, nil
}

// IntakeLabelChannelEndpointRegistration 译登记渠道端点（`/label-channel-endpoint-registrations`）。租户取信封；形状门在领域构造器。
func (intake *OperatorDecisionIntake) IntakeLabelChannelEndpointRegistration(ctx context.Context, request *http.Request) (LabelChannelEndpointRegistrationCommand, error) {
	none := LabelChannelEndpointRegistrationCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionLabelChannelEndpointRegistration)
	if err != nil {
		return none, err
	}
	var payload labelChannelEndpointPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, err
	}
	account, err := domain.NewChannelAccountReference(strings.TrimSpace(payload.ChannelAccount))
	if err != nil {
		return none, fmt.Errorf("%w: channelAccount: %v", ErrMalformedRequest, err)
	}
	kind, err := domain.NewLabelChannelKind(payload.Kind)
	if err != nil {
		return none, fmt.Errorf("%w: kind: %v", ErrMalformedRequest, err)
	}
	endpoint, err := domain.NewLabelChannelEndpoint(domain.LabelChannelEndpointSpec{
		Tenant:         operator.Tenant,
		ChannelAccount: account,
		Kind:           kind,
		Endpoint:       payload.Endpoint,
		CredentialVar:  payload.CredentialVar,
		Timeout:        time.Duration(payload.TimeoutMs) * time.Millisecond,
		Settings:       payload.Settings,
	})
	if err != nil {
		return none, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	return LabelChannelEndpointRegistrationCommand{Endpoint: endpoint, RegisteredBy: operatorEvidence(operator)}, nil
}

// labelDispatchResponse 是发往渠道口的响应：停在哪一格、渠道处置的原词与依据、缺的格、交易此刻的样子。
type labelDispatchResponse struct {
	Outcome     string                `json:"outcome"`
	Disposition string                `json:"disposition,omitempty"`
	Evidence    string                `json:"evidence,omitempty"`
	Missing     []string              `json:"missing,omitempty"`
	Step        string                `json:"stepOutcome,omitempty"`
	Transaction *labelTransactionBody `json:"transaction,omitempty"`
}

// NewDispatchLabelToChannelEndpoint 交回发往渠道口（POST /label-transactions/channel-dispatches）。渠道调用没进行到处置答 502
// `LABEL_CHANNEL_CALL_FAILED`：交易停在`已提交渠道`，操作员按实情标不确定或录结果。
func NewDispatchLabelToChannelEndpoint(intake LabelChannelIntake, operator LabelChannelOperator) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeLabelChannelDispatch(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		result, err := operator.Dispatch(request.Context(), command)
		switch {
		case errors.Is(err, application.ErrLabelChannelCallFailed):
			writeProblem(response, http.StatusBadGateway, codeLabelChannelCallFailed)
			return
		case err != nil:
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		outcome := result.Outcome().String()
		if outcome == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		body := labelDispatchResponse{Outcome: outcome, Missing: result.Missing(), Step: result.Step().Outcome().String(), Evidence: result.Evidence()}
		if result.Disposition().String() != "" {
			body.Disposition = result.Disposition().String()
		}
		if transaction, present := result.Step().Transaction(); present {
			body.Transaction = labelTransactionBodyOf(transaction)
		}
		// 交易上记下了东西（结果或不确定）答 201，拦在发起之前或被状态门挡住答 200——与经办各口「记下 201、没动 200」同一口径。
		status := http.StatusOK
		if result.Outcome() == application.LabelDispatchResultRecorded || result.Outcome() == application.LabelDispatchResultUncertain {
			status = http.StatusCreated
		}
		writeJSON(response, status, body)
	})
}

type labelSettlementResponse struct {
	Outcome     string                `json:"outcome"`
	Disposition string                `json:"disposition,omitempty"`
	Step        string                `json:"stepOutcome,omitempty"`
	Transaction *labelTransactionBody `json:"transaction,omitempty"`
}

// NewSettleLabelSubmissionEndpoint 交回收口不确定口（POST /label-transactions/channel-settlements）。
func NewSettleLabelSubmissionEndpoint(intake LabelChannelIntake, operator LabelChannelOperator) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeLabelChannelSettlement(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		result, err := operator.Settle(request.Context(), command)
		switch {
		case errors.Is(err, application.ErrLabelChannelCallFailed):
			writeProblem(response, http.StatusBadGateway, codeLabelChannelCallFailed)
			return
		case err != nil:
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		outcome := result.Outcome().String()
		if outcome == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		body := labelSettlementResponse{Outcome: outcome, Step: result.Step().Outcome().String()}
		if result.Disposition().String() != "" {
			body.Disposition = result.Disposition().String()
		}
		if transaction, present := result.Step().Transaction(); present {
			body.Transaction = labelTransactionBodyOf(transaction)
		}
		status := http.StatusOK
		if result.Outcome() == application.LabelSettlementResultRecorded {
			status = http.StatusCreated
		}
		writeJSON(response, status, body)
	})
}

type labelVoidResponse struct {
	Outcome     string                `json:"outcome"`
	Disposition string                `json:"disposition,omitempty"`
	Evidence    string                `json:"evidence,omitempty"`
	Step        string                `json:"stepOutcome,omitempty"`
	Transaction *labelTransactionBody `json:"transaction,omitempty"`
}

// NewVoidLabelAtChannelEndpoint 交回在渠道上作废口（POST /label-transactions/channel-voids）。渠道受理并记下答 201，其余各格
// 答 200；渠道调用没进行到处置答 502。
func NewVoidLabelAtChannelEndpoint(intake LabelChannelIntake, operator LabelChannelOperator) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeLabelChannelVoid(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		result, err := operator.Void(request.Context(), command)
		switch {
		case errors.Is(err, application.ErrLabelChannelCallFailed):
			writeProblem(response, http.StatusBadGateway, codeLabelChannelCallFailed)
			return
		case err != nil:
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		outcome := result.Outcome().String()
		if outcome == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		body := labelVoidResponse{Outcome: outcome, Step: result.Step().Outcome().String(), Evidence: result.Evidence(), Disposition: result.Disposition().String()}
		if transaction, present := result.Step().Transaction(); present {
			body.Transaction = labelTransactionBodyOf(transaction)
		}
		status := http.StatusOK
		if result.Outcome() == application.LabelVoidRecorded {
			status = http.StatusCreated
		}
		writeJSON(response, status, body)
	})
}

type labelChannelEndpointBody struct {
	ChannelAccount string            `json:"channelAccount"`
	Kind           string            `json:"kind"`
	Endpoint       string            `json:"endpoint"`
	CredentialVar  string            `json:"credentialVar"`
	TimeoutMs      int64             `json:"timeoutMs"`
	Settings       map[string]string `json:"settings"`
	Revision       int64             `json:"revision"`
	RegisteredAt   string            `json:"registeredAt"`
	RegisteredBy   string            `json:"registeredBy"`
}

type labelChannelEndpointRegistrationResponse struct {
	Outcome  string                   `json:"outcome"`
	Endpoint labelChannelEndpointBody `json:"endpoint"`
}

const outcomeLabelChannelEndpointRegistered = "REGISTERED"

// NewRegisterLabelChannelEndpointEndpoint 交回登记渠道端点口（POST /label-channel-endpoint-registrations）。每次登记是一条新修订。
func NewRegisterLabelChannelEndpointEndpoint(intake LabelChannelIntake, operator LabelChannelOperator) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeLabelChannelEndpointRegistration(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		record, err := operator.RegisterEndpoint(request.Context(), command)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeJSON(response, http.StatusCreated, labelChannelEndpointRegistrationResponse{
			Outcome:  outcomeLabelChannelEndpointRegistered,
			Endpoint: labelChannelEndpointBodyOf(record),
		})
	})
}

type labelChannelEndpointsListResponse struct {
	Outcome string                     `json:"outcome"`
	Rows    []labelChannelEndpointBody `json:"rows"`
}

const outcomeLabelChannelEndpointsListed = "LABEL_CHANNEL_ENDPOINTS_LISTED"

// NewQueryLabelChannelEndpointsEndpoint 交回渠道端点查看口（GET /label-channel-endpoints）：每个账号的最新修订。凭据只显示变量名。
func NewQueryLabelChannelEndpointsEndpoint(intake LabelTransactionQueryIntake, reader LabelChannelEndpointsReader) http.Handler {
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
		// 渠道端点按渠道账号登，是租户这一层的配置，不挂客户账户：不按客户可见范围收窄。
		records, err := reader.ListCurrent(request.Context(), query.Scope.TenantID())
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		rows := make([]labelChannelEndpointBody, 0, len(records))
		for _, record := range records {
			rows = append(rows, labelChannelEndpointBodyOf(record))
		}
		writeJSON(response, http.StatusOK, labelChannelEndpointsListResponse{Outcome: outcomeLabelChannelEndpointsListed, Rows: rows})
	})
}

func labelChannelEndpointBodyOf(record ports.LabelChannelEndpointRecord) labelChannelEndpointBody {
	endpoint := record.Endpoint
	return labelChannelEndpointBody{
		ChannelAccount: endpoint.ChannelAccount().String(),
		Kind:           endpoint.Kind().String(),
		Endpoint:       endpoint.Endpoint(),
		CredentialVar:  endpoint.CredentialVar(),
		TimeoutMs:      endpoint.Timeout().Milliseconds(),
		Settings:       endpoint.Settings(),
		Revision:       record.Revision,
		RegisteredAt:   record.RegisteredAt.UTC().Format(time.RFC3339Nano),
		RegisteredBy:   record.RegisteredBy,
	}
}
