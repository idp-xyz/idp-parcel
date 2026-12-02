package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// 本文件是渠道端点登记册（domain.LabelChannelEndpoint）的口，加「按交易译出面单请求内容」的口。两者一起是出向编排在
// 发起调用之前要问的两样：这个账号的连接器配了没有、这笔交易的内容齐不齐。

// LabelChannelEndpointRecord 是登记册上的一条：端点本体加登记时刻与登记人。只增修订：同一账号再登一条即新修订，旧的留着。
type LabelChannelEndpointRecord struct {
	Endpoint     domain.LabelChannelEndpoint
	Revision     int64
	RegisteredAt time.Time
	RegisteredBy string
}

// LabelChannelEndpointRegistry 存取渠道端点。
//
// Register 只在事务里写，交回这一笔落成的修订号。FindCurrent 按（租户，渠道账号）取最新修订；没登过即 found 为假，不是错误。
type LabelChannelEndpointRegistry interface {
	Register(ctx context.Context, endpoint domain.LabelChannelEndpoint, registeredAt time.Time, registeredBy string) (int64, error)
	FindCurrent(ctx context.Context, tenant domain.TenantID, account domain.ChannelAccountReference) (LabelChannelEndpointRecord, bool, error)
	ListCurrent(ctx context.Context, tenant domain.TenantID) ([]LabelChannelEndpointRecord, error)
}

// LabelRequestContentOutcome 是译内容的封闭答案：齐了 / 缺格（哪几格在 Missing 里）/ 委托资料读不到（包裹不属任何已接受委托）。
type LabelRequestContentOutcome uint8

const (
	LabelRequestContentOutcomeInvalid LabelRequestContentOutcome = iota
	LabelRequestContentComplete
	LabelRequestContentIncomplete
	LabelRequestContentSourceMissing
)

func (outcome LabelRequestContentOutcome) String() string {
	switch outcome {
	case LabelRequestContentComplete:
		return "COMPLETE"
	case LabelRequestContentIncomplete:
		return "INCOMPLETE"
	case LabelRequestContentSourceMissing:
		return "SOURCE_MISSING"
	default:
		return ""
	}
}

// LabelRequestContentAnswer 是译出的内容连同答案格与缺的字段。缺格时 Content 仍交回已译出的部分，给读面看是哪一格空着。
type LabelRequestContentAnswer struct {
	Outcome LabelRequestContentOutcome
	Content LabelRequestContent
	Missing []string
}

// LabelRequestContentSource 从交易覆盖包裹所属的委托资料译出面单请求内容：寄收件两方读地址要素，逐件读声明测量，按产品
// 自己的要素名读，不经任何映射。
//
// 哪些字段算必填在这里判：寄收件的姓名、街道一、城市、邮编、国家，逐件的重量，覆盖的各件同属一份委托。渠道还要别的
// （州、电话……）由适配器再拒，那是渠道的要求不是产品的。
type LabelRequestContentSource interface {
	LoadLabelRequestContent(
		ctx context.Context,
		endpoint domain.LabelChannelEndpoint,
		transaction domain.LabelTransaction,
	) (LabelRequestContentAnswer, error)
}
