package tfhttp

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

// 人工登记运输事实的运营决定面（dox/decisions.md「产品形态」）：运输全部外包的租户没有场外作业设备，货交给承运方、承运方派送
// 签收，凭的是交接单与签收单。交接、派送结果、有效交付三口各接设备口后面的同一条编排，判断与结果一字不差；不同的只有两样——
// 认证换成一种运营决定，录入人取出示的操作者、所凭原件必填，两格同笔记进留痕册。三口共用一种决定：照单据录承运方做了什么
// 是同一种权力，拆成三格只多出三份授予，不多挡住任何人。

const OperatorDecisionManualTransportFactEntry OperatorDecision = "MANUAL_TRANSPORT_FACT_ENTRY"

// ManualControlFactIntake 把三口的运营决定接到设备口的端点骨架上：端点在类型上只依赖自己那一口的 Intake，这里各实现一口。
type ManualControlFactIntake struct {
	intake *OperatorDecisionIntake
}

// NewManualControlFactIntake 用运营决定口的认证方立人工登记三口的 Intake。
func NewManualControlFactIntake(intake *OperatorDecisionIntake) ManualControlFactIntake {
	return ManualControlFactIntake{intake: intake}
}

var (
	_ HandoverRegistrationIntake = ManualControlFactIntake{}
	_ DeliveryAttemptIntake      = ManualControlFactIntake{}
	_ DeliveryRegistrationIntake = ManualControlFactIntake{}
)

// manualHandoverPayload 是交接首登的线格式加所凭原件。
type manualHandoverPayload struct {
	HandoverRegistrationPayload
	OriginalDocument string `json:"originalDocument"`
}

// manualDeliveryAttemptPayload 是派送尝试的线格式加所凭原件。
type manualDeliveryAttemptPayload struct {
	DeliveryAttemptPayload
	OriginalDocument string `json:"originalDocument"`
}

// manualEffectiveDeliveryPayload 是有效交付的线格式加所凭原件。
type manualEffectiveDeliveryPayload struct {
	EffectiveDeliveryPayload
	OriginalDocument string `json:"originalDocument"`
}

// entrant 先认证、再按封闭形状解载荷：没有这一种决定的人连报文形状都不该探得到。录入人取出示的操作者，载荷里不收。
func (manual ManualControlFactIntake) entrant(ctx context.Context, request *http.Request, payload any) (OperatorIdentity, error) {
	operator, err := manual.intake.identityFor(ctx, request, OperatorDecisionManualTransportFactEntry)
	if err != nil {
		return OperatorIdentity{}, err
	}
	if strings.TrimSpace(operator.Operator) == "" {
		return OperatorIdentity{}, ErrOperatorIdentityMissing
	}
	if err := decodeClosedPayload(request.Body, payload); err != nil {
		return OperatorIdentity{}, err
	}
	return operator, nil
}

func originalRequired(original string) error {
	if strings.TrimSpace(original) == "" {
		return fmt.Errorf("%w: originalDocument is required for a manual entry", ErrMalformedRequest)
	}
	return nil
}

// IntakeHandoverRegistration 译人工登记交接（`/transport-fulfillment-handover-manual-entries`）。
func (manual ManualControlFactIntake) IntakeHandoverRegistration(ctx context.Context, request *http.Request) (application.RegisterTransportHandoverCommand, error) {
	var payload manualHandoverPayload
	operator, err := manual.entrant(ctx, request, &payload)
	if err != nil {
		return application.RegisterTransportHandoverCommand{}, err
	}
	if err := originalRequired(payload.OriginalDocument); err != nil {
		return application.RegisterTransportHandoverCommand{}, err
	}
	command, err := payload.HandoverRegistrationPayload.Command(operator.Tenant)
	if err != nil {
		return application.RegisterTransportHandoverCommand{}, err
	}
	command.EnteredBy, command.Original = operator.Operator, payload.OriginalDocument
	return command, nil
}

// IntakeDeliveryAttempt 译人工登记派送结果（`/transport-fulfillment-delivery-attempt-manual-entries`）。
func (manual ManualControlFactIntake) IntakeDeliveryAttempt(ctx context.Context, request *http.Request) (application.RecordDeliveryAttemptCommand, error) {
	var payload manualDeliveryAttemptPayload
	operator, err := manual.entrant(ctx, request, &payload)
	if err != nil {
		return application.RecordDeliveryAttemptCommand{}, err
	}
	if err := originalRequired(payload.OriginalDocument); err != nil {
		return application.RecordDeliveryAttemptCommand{}, err
	}
	command, err := payload.DeliveryAttemptPayload.Command(operator.Tenant)
	if err != nil {
		return application.RecordDeliveryAttemptCommand{}, err
	}
	command.EnteredBy, command.Original = operator.Operator, payload.OriginalDocument
	return command, nil
}

// IntakeRegistration 译人工登记有效交付（`/transport-fulfillment-delivery-manual-entries`）。
func (manual ManualControlFactIntake) IntakeRegistration(ctx context.Context, request *http.Request) (application.RegisterEffectiveDeliveryCommand, error) {
	var payload manualEffectiveDeliveryPayload
	operator, err := manual.entrant(ctx, request, &payload)
	if err != nil {
		return application.RegisterEffectiveDeliveryCommand{}, err
	}
	if err := originalRequired(payload.OriginalDocument); err != nil {
		return application.RegisterEffectiveDeliveryCommand{}, err
	}
	command, err := payload.EffectiveDeliveryPayload.Command(operator.Tenant)
	if err != nil {
		return application.RegisterEffectiveDeliveryCommand{}, err
	}
	command.EnteredBy, command.Original = operator.Operator, payload.OriginalDocument
	return command, nil
}
