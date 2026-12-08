package nodeopshttp

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/nodeoperations/application"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// OperatorDecisionManualReceptionEntry 是照现场单据手工登记一次收寄。词与接入身份的决定种类相同。
const OperatorDecisionManualReceptionEntry OperatorDecision = "MANUAL_RECEPTION_ENTRY"

// ManualReceptionIntake 把一次运营决定译成手工收寄命令。录入人取出示的操作者，不取载荷；节点由录入人写，不来自认证。
type ManualReceptionIntake interface {
	IntakeManualReception(context.Context, *http.Request) (application.ReceiveDeliveredUnitCommand, error)
}

var _ ManualReceptionIntake = (*OperatorDecisionIntake)(nil)
var _ ManualReceptionIntake = UnconfiguredIntake{}

// manualReceptionDocument 是手工登记收寄的载荷：作业端载荷之上多两格，节点与原件号都由录入人写。来源标识也由录入的那一侧起
// （管理台每开一次表单起一个），重录同一笔用同一个，答已有结果。
type manualReceptionDocument struct {
	receptionDocument
	Node             string `json:"node"`
	OriginalDocument string `json:"originalDocument"`
}

func (UnconfiguredIntake) IntakeManualReception(context.Context, *http.Request) (application.ReceiveDeliveredUnitCommand, error) {
	return application.ReceiveDeliveredUnitCommand{}, ErrAccessChannelNotConfigured
}

// IntakeManualReception 先认证、后解载荷：没有这一种决定的人看不到载荷校验的结果。
func (intake *OperatorDecisionIntake) IntakeManualReception(ctx context.Context, request *http.Request) (application.ReceiveDeliveredUnitCommand, error) {
	none := application.ReceiveDeliveredUnitCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionManualReceptionEntry)
	if err != nil {
		return none, err
	}
	var document manualReceptionDocument
	if err := decodeClosedDocument(request, &document); err != nil {
		return none, err
	}
	if strings.TrimSpace(document.OriginalDocument) == "" {
		return none, fmt.Errorf("%w: originalDocument is required", ErrMalformedRequest)
	}
	node, err := domain.NewNodeReference(document.Node)
	if err != nil {
		return none, fmt.Errorf("%w: node: %v", ErrMalformedRequest, err)
	}
	command, err := receptionCommandOf(operator.Tenant, node, document.receptionDocument)
	if err != nil {
		return none, err
	}
	command.EnteredBy = operator.Operator
	command.OriginalDocument = document.OriginalDocument
	return command, nil
}

// manualReceptionIntake 把 ManualReceptionIntake 接到收寄口的骨架上：两口答同一份结果形状，只是认证与载荷不同。
type manualReceptionIntake struct {
	intake ManualReceptionIntake
}

func (adapter manualReceptionIntake) IntakeReception(ctx context.Context, request *http.Request) (application.ReceiveDeliveredUnitCommand, error) {
	return adapter.intake.IntakeManualReception(ctx, request)
}

// NewReceiveManuallyEnteredUnitEndpoint 交回手工登记收寄口（`/node-operations/manual-receptions`）。
func NewReceiveManuallyEnteredUnitEndpoint(intake ManualReceptionIntake, handler ReceptionHandler) http.Handler {
	return NewReceiveDeliveredUnitEndpoint(manualReceptionIntake{intake: intake}, handler)
}
