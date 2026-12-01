package application

import (
	"context"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件是面单交易上由人经手那两步的编排（dox/decisions.md「产品形态」：依赖外部的环节先有手工录入这条路）。
//
// 没有渠道连接器的租户走这条路：操作员照合同手工指名渠道依据建立交易（不经择优），在渠道门户上下单后把交易标成
// 已提交渠道，再照渠道的回执或邮件录入渠道结果。两步进的都是 LabelTransactionHandler 的同一只编排——建立的七类依据、
// 状态门、重放、覆盖核对与定案一条不少；本编排只多做一件：那一步落下之后，与它同笔记下「是谁照着哪份原件录的」。
// 留痕与交易同一事务：留痕写不下整步回滚，不留「交易已落、来历不明」的中间态。

// ManualLabelEntry 是手工那一步的来历：录入人（认证出的操作者）与所凭原件。
type ManualLabelEntry struct {
	EnteredBy string
	Original  string
}

// EstablishLabelTransactionManuallyCommand 是手工指名渠道依据的建立：Establishment 与择优建立交给 Establish 的
// 是同一份命令，Basis 由操作员指名而不是译自择优结果。
type EstablishLabelTransactionManuallyCommand struct {
	Establishment EstablishLabelTransactionCommand
	Entry         ManualLabelEntry
}

// RecordLabelChannelResultManuallyCommand 是照渠道回执录入的渠道结果。原件必填：渠道结果是渠道那边的事实，人替
// 渠道作答必须说得出凭什么。
type RecordLabelChannelResultManuallyCommand struct {
	Result RecordLabelChannelResultCommand
	Entry  ManualLabelEntry
}

// ManualLabelTransactionDeps 收拢两件：底下那只编排与留痕册。时钟取编排的同一只，留痕时间与交易动作时间同源。
type ManualLabelTransactionDeps struct {
	Steps   *LabelTransactionHandler
	Entries ports.ManualLabelEntryLedger
	Clock   ports.Clock
}

// ManualLabelTransactionHandler 是手工两步的编排。
type ManualLabelTransactionHandler struct {
	deps ManualLabelTransactionDeps
}

func NewManualLabelTransactionHandler(deps ManualLabelTransactionDeps) (*ManualLabelTransactionHandler, error) {
	switch {
	case deps.Steps == nil:
		return nil, fmt.Errorf("%w: label transaction handler", ErrNilDependency)
	case deps.Entries == nil:
		return nil, fmt.Errorf("%w: manual label entry ledger", ErrNilDependency)
	case deps.Clock == nil:
		return nil, fmt.Errorf("%w: clock", ErrNilDependency)
	}
	return &ManualLabelTransactionHandler{deps: deps}, nil
}

// EstablishManually 照操作员指名的依据建立一笔交易，落下即留痕。重放（同标识已在）不再留第二条：这一次什么都没建。
func (handler *ManualLabelTransactionHandler) EstablishManually(
	ctx context.Context,
	command EstablishLabelTransactionManuallyCommand,
) (LabelTransactionResult, error) {
	if strings.TrimSpace(command.Entry.EnteredBy) == "" {
		return LabelTransactionResult{outcome: LabelTransactionNotAccepted}, nil
	}
	result, err := handler.deps.Steps.Establish(ctx, command.Establishment)
	if err != nil || result.Outcome() != LabelTransactionApplied {
		return result, err
	}
	if err := handler.record(ctx, command.Establishment.Tenant, command.Establishment.TransactionID, ports.ManualLabelEstablishment, command.Entry); err != nil {
		return LabelTransactionResult{}, fmt.Errorf("establish label transaction manually: %w", err)
	}
	return result, nil
}

// RecordChannelResultManually 照渠道回执录入渠道结果，落下即留痕。原件空白答`输入未受理`，不进编排。
func (handler *ManualLabelTransactionHandler) RecordChannelResultManually(
	ctx context.Context,
	command RecordLabelChannelResultManuallyCommand,
) (LabelTransactionResult, error) {
	if strings.TrimSpace(command.Entry.EnteredBy) == "" || strings.TrimSpace(command.Entry.Original) == "" {
		return LabelTransactionResult{outcome: LabelTransactionNotAccepted}, nil
	}
	result, err := handler.deps.Steps.RecordChannelResult(ctx, command.Result)
	if err != nil || result.Outcome() != LabelTransactionApplied {
		return result, err
	}
	if err := handler.record(ctx, command.Result.Tenant, command.Result.TransactionID, ports.ManualLabelChannelResult, command.Entry); err != nil {
		return LabelTransactionResult{}, fmt.Errorf("record label channel result manually: %w", err)
	}
	return result, nil
}

func (handler *ManualLabelTransactionHandler) record(
	ctx context.Context,
	tenant domain.TenantID,
	transaction domain.LabelTransactionID,
	step ports.ManualLabelEntryStep,
	entry ManualLabelEntry,
) error {
	return handler.deps.Entries.RecordManualLabelEntry(ctx, ports.ManualLabelEntry{
		Tenant:      tenant,
		Transaction: transaction,
		Step:        step,
		EnteredBy:   strings.TrimSpace(entry.EnteredBy),
		Original:    strings.TrimSpace(entry.Original),
		EnteredAt:   handler.deps.Clock.Now(),
	})
}
