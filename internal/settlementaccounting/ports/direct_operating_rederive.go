package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// DirectOperatingRederivePhase 是一份重算请求走到哪一段：先是直接记在包裹上的金额，再是有预期成本的发生项载着的包裹。
type DirectOperatingRederivePhase string

const (
	DirectOperatingRederiveParcels     DirectOperatingRederivePhase = "PARCELS"
	DirectOperatingRederiveOccurrences DirectOperatingRederivePhase = "OCCURRENCES"
)

// CostOccurrenceKey 是一版有预期成本的发生项。
type CostOccurrenceKey struct {
	Occurrence domain.ChargeOccurrenceID
	Version    domain.OccurrenceVersion
}

// DirectOperatingRederivePosition 是游标：Phase 那一段里上一批最后一个，零值即这一段从头走。
type DirectOperatingRederivePosition struct {
	Phase           DirectOperatingRederivePhase
	AfterParcel     string
	AfterOccurrence string
	AfterVersion    string
}

// DirectOperatingRederiveClaim 是认领到的一份还没走完的请求。认领它的事务持着这一行，直到这一批连同游标一起提交。
type DirectOperatingRederiveClaim struct {
	Tenant      domain.TenantID
	RequestedAt time.Time
	Position    DirectOperatingRederivePosition
	Rederived   int
}

// DirectOperatingRederiveRequests 是重算请求册：一户一行，再登一次重置回起点。
type DirectOperatingRederiveRequests interface {
	// RequestDirectOperatingRederive 记下或重置这一户的请求，与登记同一事务。
	RequestDirectOperatingRederive(ctx context.Context, tenant domain.TenantID, at time.Time) error
	// ClaimDirectOperatingRederive 认领请求最早的一份还没走完的、别的事务没持着的请求；没有答 false。
	ClaimDirectOperatingRederive(ctx context.Context) (DirectOperatingRederiveClaim, bool, error)
	// AdvanceDirectOperatingRederive 把认领的那一份推到 next，已重算件数记为 rederived；finished 即走完。
	AdvanceDirectOperatingRederive(
		ctx context.Context,
		claim DirectOperatingRederiveClaim,
		next DirectOperatingRederivePosition,
		rederived int,
		finished bool,
		at time.Time,
	) error
}

// SegmentRederiveClaim 是认领到的一段：它的采用、关段或发生项变了，走过它的包裹要按当前判据重算。
type SegmentRederiveClaim struct {
	Tenant  domain.TenantID
	Segment string
}

// SegmentRederiveRequests 是重算请求册上按段的那一路：一段一行，重算之前再变一次不排第二份。
type SegmentRederiveRequests interface {
	// RequestSegmentRederive 记下这一段要重算，与那一次变化同一事务。
	RequestSegmentRederive(ctx context.Context, tenant domain.TenantID, segment string, at time.Time) error
	// ClaimSegmentRederive 认领请求最早的、别的事务没持着的一段；没有答 false。
	ClaimSegmentRederive(ctx context.Context) (SegmentRederiveClaim, bool, error)
	// FinishSegmentRederive 在认领的事务里删掉这一段的请求。
	FinishSegmentRederive(ctx context.Context, claim SegmentRederiveClaim) error
}

// DirectOperatingRederiveSource 按包裹标识与发生项键的升序分批列要重算的存量：有客户费用或承运商调整成本直接记在上面的
// 包裹，再是有预期成本的各版发生项载着的包裹。
type DirectOperatingRederiveSource interface {
	DirectParcelsAfter(ctx context.Context, tenant domain.TenantID, after string, limit int) ([]domain.ParcelReference, error)
	CostOccurrencesAfter(ctx context.Context, tenant domain.TenantID, afterOccurrence, afterVersion string, limit int) ([]CostOccurrenceKey, error)
	ParcelsOfOccurrence(
		ctx context.Context,
		tenant domain.TenantID,
		occurrence domain.ChargeOccurrenceID,
		version domain.OccurrenceVersion,
	) ([]domain.ParcelReference, error)
	// WithoutDirectParcels 交回 parcels 里不在直接金额那一段的：那一段已经重算过的，发生项那一段不再算第二遍。
	WithoutDirectParcels(ctx context.Context, tenant domain.TenantID, parcels []domain.ParcelReference) ([]domain.ParcelReference, error)
}

// DirectOperatingRederiveStanding 是一户此刻还没走完的重算：读口据它告诉人毛利可能还是旧口径。
type DirectOperatingRederiveStanding struct {
	RequestedAt time.Time
	Rederived   int
}
