package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 报价作废的端口。一条发出至多一条，只增不改。读口不要求事务。

// QuotationVoidAppendOutcome 是写入落点。只有 APPENDED 落行。
type QuotationVoidAppendOutcome uint8

const (
	QuotationVoidAppendOutcomeInvalid QuotationVoidAppendOutcome = iota
	QuotationVoidAppended
	QuotationVoidAppendReplay
	// QuotationVoidAppendConflict：已经作废过，原因不同。
	QuotationVoidAppendConflict
	// QuotationVoidAppendReplied：这条发出已经有客户答复。
	QuotationVoidAppendReplied
)

func (outcome QuotationVoidAppendOutcome) String() string {
	switch outcome {
	case QuotationVoidAppended:
		return "APPENDED"
	case QuotationVoidAppendReplay:
		return "REPLAY"
	case QuotationVoidAppendConflict:
		return "CONFLICT"
	case QuotationVoidAppendReplied:
		return "REPLIED"
	default:
		return ""
	}
}

// QuotationVoidStore 是作废册。Append 无事务即拒，并与答复册的 Append 互斥：两笔同时来，只有先提交的那一笔落行。
type QuotationVoidStore interface {
	AppendQuotationVoid(ctx context.Context, void domain.QuotationVoid) (QuotationVoidAppendOutcome, error)
	GetQuotationVoid(ctx context.Context, tenant domain.TenantID, id domain.QuotationID) (domain.QuotationVoid, bool, error)
}
