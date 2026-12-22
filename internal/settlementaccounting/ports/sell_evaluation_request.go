package ports

import (
	"context"
	"errors"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// SellEvaluationRequestKey 是 SELL 评价请求册的身份键：租户 + 铸造 ID（ADR-0190 决定一）。
type SellEvaluationRequestKey struct {
	TenantID domain.TenantID
	Request  domain.SellEvaluationRequestID
}

// SellEvaluationRequestRecord 是一次「发起 SELL 评价」越过提交边界留下的东西。RecordedAt 是编排时钟给的登记时刻，
// 随记录往返，也是信封的发生时刻。
//
// State、FormedCharge 与 StopCause 是册上的结论格：登记只收`已提交`、不带费用标识与停因；改记其余各格归记结论的那一口。
// 读口原样交回，按包裹找当前有效的预估客户费用看的就是状态与费用标识这一对——FormedCharge 只在`已形成`时非空，
// 是头一笔；一次计价分属几个费用项目时，其余各笔在 FurtherCharges，要全部费用就用 FormedCharges；
// StopCause 只在停下的各格非零（ADR-0229 决定三）。
type SellEvaluationRequestRecord struct {
	Key          SellEvaluationRequestKey
	Request      domain.SellEvaluationRequest
	RecordedAt   time.Time
	State        domain.SellEvaluationRequestState
	FormedCharge domain.CustomerChargeID
	StopCause    domain.EvaluationStopCause
	// SourceStops 是问到过的每一个销售价格来源各自的停因。空即这份请求只带一个范围，停因就是 StopCause。
	SourceStops    []domain.SellPriceSourceStop
	FurtherCharges []domain.CustomerChargeID
}

// FormedCharges 是这份请求形成的全部费用，头一笔在前；没有形成时为空。
func (record SellEvaluationRequestRecord) FormedCharges() []domain.CustomerChargeID {
	if record.FormedCharge.String() == "" {
		return nil
	}
	return append([]domain.CustomerChargeID{record.FormedCharge}, record.FurtherCharges...)
}

// SellEvaluationRequestRegistry 是 SELL 评价请求的登记面。Save 的写入代数与 BUY 那本同一条（ADR-0031），所以共用
// EvaluationRequestSaveOutcome：撞身份键、撞（自然键、代次）或撞前一代唯一约束都答`已存在`、不覆盖先到者；幂等由库上的
// 唯一约束守，自然键是（租户、包裹、计费时点），一份请求至多一个下一代（ADR-0229 决定一）。FindByNaturalKey 交回这条
// 代次链上最新的那一代，让编排在撞上时读回先到者、交回原 ID，而不是答失败。Save 收到状态不是`已提交`、带了费用标识
// 或停因的记录即拒——那是把结论冒充成登记。
type SellEvaluationRequestRegistry interface {
	Save(ctx context.Context, record SellEvaluationRequestRecord) (EvaluationRequestSaveOutcome, error)
	FindByNaturalKey(
		ctx context.Context,
		tenant domain.TenantID,
		key domain.SellEvaluationRequestNaturalKey,
	) (SellEvaluationRequestRecord, bool, error)
}

// SellEvaluationRequestView 是请求册的只读半边。计价收到信封后按 ID 回读请求，SELL 消费门按评价回指的 ID 读回包裹与
// 结算账户——走这里，拿不到 Save。FindCurrentByParcel 答一件包裹眼下的那份请求：自然键容得下同一件包裹在不同时点
// 各有一份、同一时点各代一份，而一户只采用一种时点、续办出来的下一代总是登记得更晚，所以交回登记最晚的那份，同刻
// 再按代次、再按 ID 定序，让同一组行永远答同一份。与登记面同一个适配器实现，行模型只有一份。
type SellEvaluationRequestView interface {
	FindByID(ctx context.Context, key SellEvaluationRequestKey) (SellEvaluationRequestRecord, bool, error)
	FindCurrentByParcel(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.ParcelReference,
	) (SellEvaluationRequestRecord, bool, error)
}

// SellEvaluationRequestConclusionEffect 是在请求册上记一份结论的落点。
type SellEvaluationRequestConclusionEffect uint8

const (
	SellEvaluationRequestConclusionEffectInvalid SellEvaluationRequestConclusionEffect = iota
	// SellEvaluationRequestConcluded：请求原是`已提交`，这份结论写下了。
	SellEvaluationRequestConcluded
	// SellEvaluationRequestConclusionReplayed：册上已是同一份结论（状态与费用标识都相同），没有再写。
	SellEvaluationRequestConclusionReplayed
	// SellEvaluationRequestConcludedOtherwise：册上已是另一份结论，不覆盖——一份请求只下一次结论；补登之后要再问，
	// 是另起下一代（ADR-0229 决定二），不改这一份。
	SellEvaluationRequestConcludedOtherwise
)

func (effect SellEvaluationRequestConclusionEffect) String() string {
	switch effect {
	case SellEvaluationRequestConcluded:
		return "CONCLUDED"
	case SellEvaluationRequestConclusionReplayed:
		return "REPLAYED"
	case SellEvaluationRequestConcludedOtherwise:
		return "CONCLUDED_OTHERWISE"
	default:
		return ""
	}
}

// SellEvaluationRequestConclusionRecorder 是请求册的改记口，归形成那一半（ADR-0190 决定五）与记计价没形成评价的那一口
// （ADR-0229 决定三）：把一份`已提交`的请求改记为结论，`已形成`时同一行写下费用标识，停下时写下停因。只从`已提交`
// 往外走，撞上已有结论按内容分重放与另有结论，都不覆盖。要求环境事务：`已形成`的费用标识有外键指向客户费用，费用行
// 与这一笔改记必须同生同灭。请求不在册上是错误，不是一种落点——编排只在同一事务里读到了这份请求之后才来记。
type SellEvaluationRequestConclusionRecorder interface {
	RecordConclusion(
		ctx context.Context,
		key SellEvaluationRequestKey,
		conclusion domain.SellEvaluationRequestConclusion,
	) (SellEvaluationRequestConclusionEffect, error)
}

// SellEvaluationRequestIdentityFactory 为新请求签发铸造 ID。
type SellEvaluationRequestIdentityFactory interface {
	MintSellEvaluationRequestID(ctx context.Context) (domain.SellEvaluationRequestID, error)
}

// SellEvaluationRequestIntent 把一份已登记的 SELL 评价请求交给 parcel-pricing。载荷只带（租户、请求 ID），请求内容
// 只有登记册一处权威，消费方按 ID 读 SellEvaluationRequestView。重放重发同一份（ADR-0043）。
type SellEvaluationRequestIntent struct {
	Record SellEvaluationRequestRecord
}

// ErrSellEvaluationRequestHandoffRejected 表示交接口铸出的信封被框架的确定性校验拒收（租户或包裹标识超长时作用域或
// 分区键过不了上限）。同一份请求重交永远同一个结果，不该按依赖故障重试到预算耗尽：发起编排据此整笔回滚、交出硬失败，
// 请求行不会脱离信封独自留下。
var ErrSellEvaluationRequestHandoffRejected = errors.New("settlement accounting: sell evaluation request envelope rejected by envelope validation")

// SellEvaluationRequestHandoff 把 SELL 评价请求写入 Outbox，与请求行同一事务。信封被确定性拒收时交回的错误
// errors.Is ErrSellEvaluationRequestHandoffRejected；别的失败都是依赖不可用。
type SellEvaluationRequestHandoff interface {
	HandOffSellEvaluationRequest(ctx context.Context, intent SellEvaluationRequestIntent) error
}
