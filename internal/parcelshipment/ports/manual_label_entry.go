package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// ManualLabelEntryStep 是面单交易上由人经手的那两步（dox/decisions.md「产品形态」：依赖外部的环节先有手工口）。
// 建立那一步的手工形是操作员照合同指名渠道依据而不经择优；记录渠道结果的手工形是照渠道门户、回执或邮件录入。
// 提交渠道、结果不确定与后续动作不在这里——那三步本来就是我方对交易的动作，没有「照着什么录」可言。
type ManualLabelEntryStep string

const (
	ManualLabelEstablishment ManualLabelEntryStep = "ESTABLISHMENT"
	ManualLabelChannelResult ManualLabelEntryStep = "CHANNEL_RESULT"
)

// ManualLabelEntry 是一条留痕：这一笔交易的这一步是谁、凭哪份原件录的。Original 在记录渠道结果时必填（渠道那边
// 的回执或邮件），在手工建立时可缺席——指名依据是操作员自己的决定，不一定对着一份原件。
type ManualLabelEntry struct {
	Tenant      domain.TenantID
	Transaction domain.LabelTransactionID
	Step        ManualLabelEntryStep
	EnteredBy   string
	Original    string
	EnteredAt   time.Time
}

// ManualLabelEntryLedger 是手工留痕册的写口。只在事务里写：与那一步落下的交易同笔。一笔交易一步至多一条，撞键照错误上抛。
type ManualLabelEntryLedger interface {
	RecordManualLabelEntry(ctx context.Context, entry ManualLabelEntry) error
}
