package application

import (
	"context"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 作废一条已经发出的报价。作废人与时刻由调用方交已经取定的信封和时钟，载荷里的自报值到不了这里。
// 只看有没有答复，不看有效期与所引价格：过期的一条仍可能被补记答复，作废它正是为了不让人再补。

// VoidQuotationOutcome 是作废的业务结论。RECORDED 才新落一行。
type VoidQuotationOutcome uint8

const (
	VoidQuotationOutcomeInvalid VoidQuotationOutcome = iota
	QuotationVoidRecorded
	QuotationVoidReplay
	QuotationVoidAlreadyVoided
	QuotationVoidAlreadyReplied
	QuotationVoidNotAccepted
	QuotationVoidNotFound
)

func (outcome VoidQuotationOutcome) String() string {
	switch outcome {
	case QuotationVoidRecorded:
		return "RECORDED"
	case QuotationVoidReplay:
		return "ALREADY_RECORDED"
	case QuotationVoidAlreadyVoided:
		return "ALREADY_VOIDED"
	case QuotationVoidAlreadyReplied:
		return "ALREADY_REPLIED"
	case QuotationVoidNotAccepted:
		return "NOT_ACCEPTED"
	case QuotationVoidNotFound:
		return "NOT_FOUND"
	default:
		return ""
	}
}

// VoidQuotationCommand 是一次作废。
type VoidQuotationCommand struct {
	Tenant      domain.TenantID
	QuotationID domain.QuotationID
	Reason      string
	VoidedBy    domain.OperatorSubjectReference
	VoidedAt    time.Time
}

// VoidQuotationResult 是作废的答案。重放时 Void 是原先记下的那一条。
type VoidQuotationResult struct {
	Outcome    VoidQuotationOutcome
	Conclusion string
	Void       domain.QuotationVoid
}

// VoidQuotationHandler 编排发出记录与作废册。有没有答复由作废册在锁住发出那一行之后判。
type VoidQuotationHandler struct {
	sends ports.QuotationSendStore
	voids ports.QuotationVoidStore
}

func NewVoidQuotationHandler(sends ports.QuotationSendStore, voids ports.QuotationVoidStore) (*VoidQuotationHandler, error) {
	if sends == nil || voids == nil {
		return nil, fmt.Errorf("party commercial: voiding a quotation needs the send store and the void store")
	}
	return &VoidQuotationHandler{sends: sends, voids: voids}, nil
}

func (handler *VoidQuotationHandler) Handle(ctx context.Context, command VoidQuotationCommand) (VoidQuotationResult, error) {
	var none VoidQuotationResult
	if command.Tenant.String() == "" || command.QuotationID.String() == "" || command.VoidedBy.String() == "" || command.VoidedAt.IsZero() {
		return none, fmt.Errorf("party commercial: voiding a quotation needs tenant, quotation, operator and time")
	}
	if _, err := domain.NewQuotationVoidReason(command.Reason); err != nil {
		return VoidQuotationResult{Outcome: QuotationVoidNotAccepted, Conclusion: "未受理：作废原因去空白后不能空，也不能含控制字符"}, nil
	}
	if command.VoidedBy.String() != strings.TrimSpace(command.VoidedBy.String()) {
		return VoidQuotationResult{Outcome: QuotationVoidNotAccepted, Conclusion: "未受理：作废人不能带首尾空白"}, nil
	}
	_, found, err := handler.sends.GetQuotationSend(ctx, command.Tenant, command.QuotationID)
	if err != nil {
		return none, err
	}
	if !found {
		return VoidQuotationResult{Outcome: QuotationVoidNotFound, Conclusion: "没有这一条发出记录"}, nil
	}
	void, err := domain.NewQuotationVoid(domain.QuotationVoidSpec{
		QuotationID: command.QuotationID, Tenant: command.Tenant, Reason: command.Reason,
		VoidedBy: command.VoidedBy, VoidedAt: command.VoidedAt,
	})
	if err != nil {
		return none, err
	}
	outcome, err := handler.voids.AppendQuotationVoid(ctx, void)
	if err != nil {
		return none, err
	}
	switch outcome {
	case ports.QuotationVoidAppended:
		return VoidQuotationResult{Outcome: QuotationVoidRecorded, Conclusion: "已作废", Void: void}, nil
	case ports.QuotationVoidAppendReplied:
		return VoidQuotationResult{Outcome: QuotationVoidAlreadyReplied, Conclusion: "客户已经答复，不能作废"}, nil
	case ports.QuotationVoidAppendReplay, ports.QuotationVoidAppendConflict:
		stored, found, loadErr := handler.voids.GetQuotationVoid(ctx, command.Tenant, command.QuotationID)
		if loadErr != nil {
			return none, loadErr
		}
		if !found {
			return none, fmt.Errorf("party commercial: quotation void did not read back")
		}
		if outcome == ports.QuotationVoidAppendReplay {
			return VoidQuotationResult{Outcome: QuotationVoidReplay, Conclusion: "已经作废过", Void: stored}, nil
		}
		return VoidQuotationResult{Outcome: QuotationVoidAlreadyVoided, Conclusion: "已经作废过，原来的原因没有改", Void: stored}, nil
	default:
		return none, fmt.Errorf("party commercial: quotation void append outcome %s", outcome)
	}
}
