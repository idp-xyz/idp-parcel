package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// 本段由本公司自营这本册的存取口。另立文件、不并进 ports.go，理由同 SegmentCommissionAdoptionStore 的文件头：那些接口有别处
// 写的替身，往上面加方法替身就编不过。

// SegmentSelfPerformanceKey 是自营声明的幂等键：一段此刻至多一份当前声明，键只到段；解除之后的再声明是下一代，代次由册排。
type SegmentSelfPerformanceKey struct {
	TenantID domain.TenantID
	Segment  domain.FulfillmentSegmentReference
}

// SegmentSelfPerformanceRecord 是一代声明越过提交边界留下的东西。ContentDigest 收依据原话，同段再来时据它分已有与冲突。
type SegmentSelfPerformanceRecord struct {
	Key           SegmentSelfPerformanceKey
	ContentDigest string
	Declaration   domain.SegmentSelfPerformance
	RecordedAt    time.Time
	// Generation 是这一段的第几代声明。Save 只落「上一代已解除（或从没声明过）且恰是这一代」的行。
	Generation int
	// Withdrawal 是这一代的解除；没解除为 nil。读回时连读，Save 不写它。
	Withdrawal *SegmentSelfPerformanceWithdrawalRecord
}

// Current 答这一代此刻是不是这一段的当前声明：没解除即是（各代排成一条线，只有最后一代可能没解除）。
func (record SegmentSelfPerformanceRecord) Current() bool { return record.Withdrawal == nil }

// SegmentSelfPerformanceWithdrawalRecord 是一次解除越过提交边界留下的东西。
type SegmentSelfPerformanceWithdrawalRecord struct {
	Key        SegmentSelfPerformanceKey
	Withdrawal domain.SegmentSelfPerformanceWithdrawal
	RecordedAt time.Time
}

type SelfPerformanceSaveOutcome uint8

const (
	SelfPerformanceSaveOutcomeInvalid SelfPerformanceSaveOutcome = iota
	SelfPerformanceSaved
	SelfPerformanceAlreadyRegistered
)

// SegmentSelfPerformanceView 读一段最近一代自营声明（解除了的也交，Withdrawal 在场）。采用委托据它判这一段是不是正声明着自营。
type SegmentSelfPerformanceView interface {
	// FindLatestSelfPerformance 交这一段代次最大的那一代；从没声明过答 found=false。
	FindLatestSelfPerformance(ctx context.Context, key SegmentSelfPerformanceKey) (SegmentSelfPerformanceRecord, bool, error)
}

// SegmentSelfPerformanceStore 是自营声明册：声明与解除都只插不改，解除另记一行挂在被解除的那一代上。
type SegmentSelfPerformanceStore interface {
	SegmentSelfPerformanceView
	// FindSelfPerformanceGeneration 交这一段那一代声明连同它的解除；没有那一代答 found=false。解除按（段、代次）认重放，据它作答。
	FindSelfPerformanceGeneration(ctx context.Context, key SegmentSelfPerformanceKey, generation int) (SegmentSelfPerformanceRecord, bool, error)
	// SaveSelfPerformance 落这一段的 record.Generation 那一代。这一段还有当前声明、或那一代已被另一笔并发首交先落，答
	// SelfPerformanceAlreadyRegistered，不覆盖先到者，由编排读回再按摘要分已有与冲突。
	SaveSelfPerformance(ctx context.Context, record SegmentSelfPerformanceRecord) (SelfPerformanceSaveOutcome, error)
	// SaveSelfPerformanceWithdrawal 撞上同一段同一代已有的解除答 SelfPerformanceAlreadyRegistered。
	SaveSelfPerformanceWithdrawal(ctx context.Context, record SegmentSelfPerformanceWithdrawalRecord) (SelfPerformanceSaveOutcome, error)
}

// SegmentCurrentAdoptionView 是自营声明读采用册的那一口：只问这一段此刻有没有当前采用。
type SegmentCurrentAdoptionView interface {
	FindBySegment(ctx context.Context, key SegmentCommissionAdoptionKey) (SegmentCommissionAdoptionRecord, bool, error)
}
