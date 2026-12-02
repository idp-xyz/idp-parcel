package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// 本文件是`结果不确定`的收口（ADR-0090 决定六）：对停在那一格的交易，经渠道的查询口问原提交落在哪一格，再按答案记结果。
// 它与出向编排共用处置翻译；差别只在入口——这里只收`结果不确定`的交易，且渠道没查询口时如实答「该源无查询口」、交人对账，
// 不以重发顶替。

// LabelSettlementOutcome 是收口一步的结果代数。
type LabelSettlementOutcome uint8

const (
	LabelSettlementOutcomeInvalid LabelSettlementOutcome = iota
	// LabelSettlementResultRecorded：查到了原提交的答复，结果已记。
	LabelSettlementResultRecorded
	// LabelSettlementStillUncertain：查询口答了，但原提交仍说不出受理没有；稍后再查。
	LabelSettlementStillUncertain
	// LabelSettlementQueryNotOffered：这家渠道没有查询口，这一笔只能交人对账（照回执录结果）。
	LabelSettlementQueryNotOffered
	// LabelSettlementChannelNotConfigured：渠道账号没登端点或那家适配器不在产品里。
	LabelSettlementChannelNotConfigured
	// LabelSettlementStepRefused：交易不在`结果不确定`，或 06 编排拒了记结果那一步。
	LabelSettlementStepRefused
)

func (outcome LabelSettlementOutcome) String() string {
	switch outcome {
	case LabelSettlementResultRecorded:
		return "RESULT_RECORDED"
	case LabelSettlementStillUncertain:
		return "STILL_UNCERTAIN"
	case LabelSettlementQueryNotOffered:
		return "QUERY_NOT_OFFERED_BY_CHANNEL"
	case LabelSettlementChannelNotConfigured:
		return "CHANNEL_NOT_CONFIGURED"
	case LabelSettlementStepRefused:
		return "STEP_REFUSED"
	default:
		return ""
	}
}

type LabelSettlementResult struct {
	outcome     LabelSettlementOutcome
	step        LabelTransactionResult
	disposition outbound.Disposition
}

func (result LabelSettlementResult) Outcome() LabelSettlementOutcome   { return result.outcome }
func (result LabelSettlementResult) Step() LabelTransactionResult      { return result.step }
func (result LabelSettlementResult) Disposition() outbound.Disposition { return result.disposition }

type SettleLabelSubmissionCommand struct {
	Tenant        domain.TenantID
	TransactionID domain.LabelTransactionID
}

// SettleLabelSubmissionHandler 复用出向编排的依赖；只多一条入口规则。
type SettleLabelSubmissionHandler struct {
	dispatch *DispatchLabelToChannelHandler
}

func NewSettleLabelSubmissionHandler(dispatch *DispatchLabelToChannelHandler) (*SettleLabelSubmissionHandler, error) {
	if dispatch == nil {
		return nil, fmt.Errorf("%w: dispatch handler", ErrNilDependency)
	}
	return &SettleLabelSubmissionHandler{dispatch: dispatch}, nil
}

// Settle 见文件头注。查询调用本身的技术失败原样上抛（再查一次即可），原提交查出的格才进交易。
func (handler *SettleLabelSubmissionHandler) Settle(ctx context.Context, command SettleLabelSubmissionCommand) (LabelSettlementResult, error) {
	deps := handler.dispatch.deps
	transaction, found, err := deps.Transactions.FindByID(ctx, command.Tenant, command.TransactionID)
	if err != nil {
		return LabelSettlementResult{}, fmt.Errorf("settle label submission: %w", err)
	}
	if !found {
		return LabelSettlementResult{outcome: LabelSettlementStepRefused, step: LabelTransactionResult{outcome: LabelTransactionNotAccepted}}, nil
	}
	if transaction.State() != domain.LabelTransactionResultUncertain {
		return LabelSettlementResult{outcome: LabelSettlementStepRefused, step: labelTransactionRefused(LabelTransactionStepNotAdmitted, &transaction)}, nil
	}
	endpoint, gateway, configured, err := handler.dispatch.resolve(ctx, transaction)
	if err != nil {
		return LabelSettlementResult{}, err
	}
	if !configured {
		return LabelSettlementResult{outcome: LabelSettlementChannelNotConfigured, step: labelTransactionAlreadyApplied(transaction)}, nil
	}
	content, err := deps.Content.LoadLabelRequestContent(ctx, endpoint, transaction)
	if err != nil {
		return LabelSettlementResult{}, fmt.Errorf("settle label submission: %w", err)
	}
	request, err := labelChannelRequestOf(endpoint, transaction, content.Content)
	if err != nil {
		return LabelSettlementResult{}, fmt.Errorf("settle label submission: %w", err)
	}
	answer, err := gateway.QuerySubmission(ctx, request)
	if err != nil {
		return LabelSettlementResult{}, fmt.Errorf("settle label submission: query: %w", err)
	}
	if answer.Support == ports.LabelChannelQueryNotOfferedByChannel {
		return LabelSettlementResult{outcome: LabelSettlementQueryNotOffered, step: labelTransactionAlreadyApplied(transaction)}, nil
	}
	switch answer.Outcome.Disposition() {
	case outbound.Accepted, outbound.Rejected, outbound.ProvenNotAccepted:
		settled, err := handler.dispatch.settle(ctx, DispatchLabelToChannelCommand(command), transaction, answer.Outcome, answer.ParcelOutcomes, nil)
		if err != nil {
			return LabelSettlementResult{}, err
		}
		outcome := LabelSettlementResultRecorded
		if settled.Outcome() != LabelDispatchResultRecorded {
			outcome = LabelSettlementStepRefused
		}
		return LabelSettlementResult{outcome: outcome, step: settled.Step(), disposition: answer.Outcome.Disposition()}, nil
	case outbound.AnswerUndetermined:
		return LabelSettlementResult{outcome: LabelSettlementStillUncertain, step: labelTransactionAlreadyApplied(transaction), disposition: answer.Outcome.Disposition()}, nil
	default:
		return LabelSettlementResult{}, fmt.Errorf("%w: query disposition %q", ErrLabelChannelCallFailed, answer.Outcome.Disposition().String())
	}
}
