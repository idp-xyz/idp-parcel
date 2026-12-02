package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// 本文件是「在渠道上作废一张已买的面单」：一件包裹在一笔交易上有受理的面单，经渠道的作废口作废它，渠道受理之后在交易上
// 追加一条`渠道作废`后续动作。它与出向编排共用渠道端点与适配器的解析；渠道没有作废口时如实答「该渠道无作废口」。
//
// 次序是先调渠道、后记动作：记了而渠道没作废，交易上就有一条假的作废；渠道作废了而动作没记下（那一步出错或被拒）
// 自己占一格，不当成「没形成答案」——操作员得知道渠道那边已经作废，照它走后续动作口补记，那一口本来就是给
// 「渠道那边已经发生」的事用的。
//
// 一次一件：渠道的作废按面单号走，一件一张。

// LabelVoidOutcome 是作废一步的结果代数，按调用方的恢复动作分格。
type LabelVoidOutcome uint8

const (
	LabelVoidOutcomeInvalid LabelVoidOutcome = iota
	// LabelVoidRecorded：渠道受理了作废，`渠道作废`已记在交易上。
	LabelVoidRecorded
	// LabelVoidRefused：渠道答了不作废（拒绝，或请求没到渠道），交易上什么也没记；原因在 Evidence()。
	LabelVoidRefused
	// LabelVoidUncertain：渠道没答清楚，交易上什么也没记；到渠道门户核实之后走后续动作口记下。
	LabelVoidUncertain
	// LabelVoidNotOfferedByChannel：这家渠道的适配器没有作废口。
	LabelVoidNotOfferedByChannel
	// LabelVoidChannelNotConfigured：渠道账号没登端点，或那家适配器不在产品里。
	LabelVoidChannelNotConfigured
	// LabelVoidNoAcceptedLabel：这件包裹在这笔交易上没有受理的面单，无可作废。
	LabelVoidNoAcceptedLabel
	// LabelVoidAlreadyRecorded：这件包裹在这笔交易上已经记过`渠道作废`，不再调渠道。
	LabelVoidAlreadyRecorded
	// LabelVoidStepRefused：交易不在。
	LabelVoidStepRefused
	// LabelVoidChannelVoidedNotRecorded：渠道已经作废，追加动作那一步出错或被 06 编排拒了（被拒时原答复在 Step()），
	// 交易上没有这条`渠道作废`。
	LabelVoidChannelVoidedNotRecorded
)

func (outcome LabelVoidOutcome) String() string {
	switch outcome {
	case LabelVoidRecorded:
		return "VOID_RECORDED"
	case LabelVoidRefused:
		return "VOID_REFUSED"
	case LabelVoidUncertain:
		return "VOID_UNCERTAIN"
	case LabelVoidNotOfferedByChannel:
		return "VOID_NOT_OFFERED_BY_CHANNEL"
	case LabelVoidChannelNotConfigured:
		return "CHANNEL_NOT_CONFIGURED"
	case LabelVoidNoAcceptedLabel:
		return "NO_ACCEPTED_LABEL"
	case LabelVoidAlreadyRecorded:
		return "VOID_ALREADY_RECORDED"
	case LabelVoidStepRefused:
		return "STEP_REFUSED"
	case LabelVoidChannelVoidedNotRecorded:
		return "VOIDED_AT_CHANNEL_NOT_RECORDED"
	default:
		return ""
	}
}

type LabelVoidResult struct {
	outcome     LabelVoidOutcome
	step        LabelTransactionResult
	disposition outbound.Disposition
	evidence    string
}

func (result LabelVoidResult) Outcome() LabelVoidOutcome { return result.outcome }

// Step 是追加动作那一步的答复；没走到那一步的各格是读回的那一笔。
func (result LabelVoidResult) Step() LabelTransactionResult { return result.step }

// Disposition 只在调过渠道的各格在场。
func (result LabelVoidResult) Disposition() outbound.Disposition { return result.disposition }

func (result LabelVoidResult) Evidence() string { return result.evidence }

// VoidLabelAtChannelCommand 指名交易与其中一件包裹；Reason 记在`渠道作废`动作上。
type VoidLabelAtChannelCommand struct {
	Tenant        domain.TenantID
	TransactionID domain.LabelTransactionID
	Parcel        domain.DeclaredParcelID
	Reason        domain.ChannelResultReasonReference
}

// LabelVoidSteps 是本编排要的 06 那一步，**已套事务壳**。
type LabelVoidSteps interface {
	AppendFollowUpAction(ctx context.Context, command AppendLabelFollowUpActionCommand) (LabelTransactionResult, error)
}

// VoidLabelAtChannelHandler 复用出向编排的依赖（交易仓储、渠道端点、适配器表、时钟）。
type VoidLabelAtChannelHandler struct {
	dispatch *DispatchLabelToChannelHandler
	steps    LabelVoidSteps
}

func NewVoidLabelAtChannelHandler(dispatch *DispatchLabelToChannelHandler, steps LabelVoidSteps) (*VoidLabelAtChannelHandler, error) {
	if dispatch == nil {
		return nil, fmt.Errorf("%w: dispatch handler", ErrNilDependency)
	}
	if steps == nil {
		return nil, fmt.Errorf("%w: label void steps", ErrNilDependency)
	}
	return &VoidLabelAtChannelHandler{dispatch: dispatch, steps: steps}, nil
}

// Void 见文件头注。
func (handler *VoidLabelAtChannelHandler) Void(ctx context.Context, command VoidLabelAtChannelCommand) (LabelVoidResult, error) {
	deps := handler.dispatch.deps
	transaction, found, err := deps.Transactions.FindByID(ctx, command.Tenant, command.TransactionID)
	if err != nil {
		return LabelVoidResult{}, fmt.Errorf("void label at channel: %w", err)
	}
	if !found {
		return LabelVoidResult{outcome: LabelVoidStepRefused, step: LabelTransactionResult{outcome: LabelTransactionNotAccepted}}, nil
	}
	readBack := labelTransactionAlreadyApplied(transaction)
	identifier, accepted := acceptedLabelIdentifier(transaction, command.Parcel)
	if !accepted {
		return LabelVoidResult{outcome: LabelVoidNoAcceptedLabel, step: readBack}, nil
	}
	if channelVoidRecorded(transaction, command.Parcel) {
		return LabelVoidResult{outcome: LabelVoidAlreadyRecorded, step: readBack}, nil
	}
	endpoint, gateway, configured, err := handler.dispatch.resolve(ctx, transaction)
	if err != nil {
		return LabelVoidResult{}, err
	}
	if !configured {
		return LabelVoidResult{outcome: LabelVoidChannelNotConfigured, step: readBack}, nil
	}
	voider, offered := gateway.(ports.LabelChannelVoider)
	if !offered {
		return LabelVoidResult{outcome: LabelVoidNotOfferedByChannel, step: readBack}, nil
	}
	request, err := labelChannelRequestOf(endpoint, transaction, ports.LabelRequestContent{})
	if err != nil {
		return LabelVoidResult{}, fmt.Errorf("void label at channel: %w", err)
	}
	// 从这里起不随调用方的取消而停，理由同出向编排：渠道作废了而动作没记下，比多等一会儿糟。
	ctx = context.WithoutCancel(ctx)
	answer, err := voider.VoidLabel(ctx, request, identifier)
	if err != nil {
		return LabelVoidResult{}, fmt.Errorf("%w: void: %w", ErrLabelChannelCallFailed, err)
	}
	switch answer.Disposition() {
	case outbound.Accepted:
		appended, err := handler.steps.AppendFollowUpAction(ctx, AppendLabelFollowUpActionCommand{
			Tenant:        command.Tenant,
			TransactionID: command.TransactionID,
			Kind:          domain.ChannelVoidAction,
			Parcels:       []domain.DeclaredParcelID{command.Parcel},
			Reason:        command.Reason,
			OccurredAt:    deps.Clock.Now(),
		})
		if err != nil {
			return LabelVoidResult{outcome: LabelVoidChannelVoidedNotRecorded, step: readBack, disposition: answer.Disposition()}, nil
		}
		if appended.Outcome() != LabelTransactionApplied {
			return LabelVoidResult{outcome: LabelVoidChannelVoidedNotRecorded, step: appended, disposition: answer.Disposition()}, nil
		}
		return LabelVoidResult{outcome: LabelVoidRecorded, step: appended, disposition: answer.Disposition()}, nil
	case outbound.Rejected, outbound.ProvenNotAccepted:
		return LabelVoidResult{outcome: LabelVoidRefused, step: readBack, disposition: answer.Disposition(), evidence: answer.Evidence()}, nil
	case outbound.AnswerUndetermined:
		return LabelVoidResult{outcome: LabelVoidUncertain, step: readBack, disposition: answer.Disposition()}, nil
	default:
		return LabelVoidResult{}, fmt.Errorf("%w: void disposition %q", ErrLabelChannelCallFailed, answer.Disposition().String())
	}
}

// acceptedLabelIdentifier 交回这件包裹在交易上受理的面单号；没有逐件结果、未受理或没带号都答没有。
func acceptedLabelIdentifier(transaction domain.LabelTransaction, parcel domain.DeclaredParcelID) (string, bool) {
	for _, result := range transaction.ParcelResults() {
		if result.Parcel() == parcel && result.Accepted() && result.Identifier().String() != "" {
			return result.Identifier().String(), true
		}
	}
	return "", false
}

// channelVoidRecorded 报告这件包裹是否已被一条`渠道作废`覆盖：指名了它，或那条动作是整笔范围（不带包裹）。
func channelVoidRecorded(transaction domain.LabelTransaction, parcel domain.DeclaredParcelID) bool {
	for _, action := range transaction.FollowUpActions() {
		if action.Kind() != domain.ChannelVoidAction {
			continue
		}
		parcels := action.Parcels()
		if len(parcels) == 0 {
			return true
		}
		for _, covered := range parcels {
			if covered == parcel {
				return true
			}
		}
	}
	return false
}
