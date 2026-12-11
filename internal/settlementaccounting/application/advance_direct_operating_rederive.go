package application

import (
	"context"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// DirectOperatingRederiveBatch 是派发进程每一拍重算的件数（发生项那一段是发生项个数）。产品常量，不是租户取值：一拍要在
// 一个事务里做完，取得够小，存量再大一拍也不会超时；够大，几万件的户几分钟内走完。
const DirectOperatingRederiveBatch = 200

// TenantOperatingRederiveRequester 是登记口记下「这一户要按新口径重算」的那一口，与登记同一事务；由重算请求册满足。
type TenantOperatingRederiveRequester interface {
	RequestDirectOperatingRederive(ctx context.Context, tenant domain.TenantID, at time.Time) error
}

// AdvanceDirectOperatingRederiveHandler 每一拍认领一份还没走完的重算请求，按游标重算下一批，游标与这一批的派生同一事务
// 提交：中途停下，下一拍从提交了的那一处接着走，不漏也不从头。派生用的是事实到来时的同一只编排，判据只有一份。
type AdvanceDirectOperatingRederiveHandler struct {
	requests        ports.DirectOperatingRederiveRequests
	source          ports.DirectOperatingRederiveSource
	segmentRequests ports.SegmentRederiveRequests
	segments        ports.ParcelSegmentsView
	derive          *DeriveDirectOperatingResultsHandler
	clock           ports.Clock
	batch           int
}

func NewAdvanceDirectOperatingRederiveHandler(
	requests ports.DirectOperatingRederiveRequests,
	source ports.DirectOperatingRederiveSource,
	derive *DeriveDirectOperatingResultsHandler,
	clock ports.Clock,
	batch int,
) (*AdvanceDirectOperatingRederiveHandler, error) {
	if requests == nil || source == nil || derive == nil || clock == nil {
		return nil, fmt.Errorf("%w: advance direct operating rederive", ErrNilDependency)
	}
	if batch < 1 {
		return nil, fmt.Errorf("advance direct operating rederive: batch must be positive, got %d", batch)
	}
	return &AdvanceDirectOperatingRederiveHandler{requests: requests, source: source, derive: derive, clock: clock, batch: batch}, nil
}

// WithSegments 装上按段的那一路：段的采用、解除、关段或发生项变了时记下的请求，与展开一段走过哪几件包裹的读口。生产装配
// 必须装上；不装，段变了之后走过它的包裹要等下一件自己的事实才重算。
func (handler *AdvanceDirectOperatingRederiveHandler) WithSegments(
	requests ports.SegmentRederiveRequests,
	segments ports.ParcelSegmentsView,
) *AdvanceDirectOperatingRederiveHandler {
	handler.segmentRequests, handler.segments = requests, segments
	return handler
}

// AdvanceOnce 先认领按段的请求、把走过那几段的包裹重算到一批的件数，再推进一份整户请求的一批，交回这一拍重算了几件；
// 都没有答 0。按段的在前：那是刚发生的变化，等整户请求走完就要等很久。调用方给事务。
func (handler *AdvanceDirectOperatingRederiveHandler) AdvanceOnce(ctx context.Context) (int, error) {
	bySegment, err := handler.advanceSegments(ctx)
	if err != nil {
		return 0, err
	}
	byTenant, err := handler.advanceTenant(ctx)
	if err != nil {
		return 0, err
	}
	return bySegment + byTenant, nil
}

// advanceSegments 一段一段认领，展开成走过它的包裹按当前判据重算，删掉那一段的请求；重算到一批的件数、或认领满一批的段数
// 就停。一段走过的包裹一次算完，不拆到两拍：拆了就得给段记游标。
func (handler *AdvanceDirectOperatingRederiveHandler) advanceSegments(ctx context.Context) (int, error) {
	if handler.segmentRequests == nil || handler.segments == nil {
		return 0, nil
	}
	rederived := 0
	for claimed := 0; claimed < handler.batch && rederived < handler.batch; claimed++ {
		claim, found, err := handler.segmentRequests.ClaimSegmentRederive(ctx)
		if err != nil {
			return 0, fmt.Errorf("advance direct operating rederive: claim segment: %w", err)
		}
		if !found {
			break
		}
		parcels, err := handler.segments.ParcelsOfSegment(ctx, claim.Tenant, claim.Segment)
		if err != nil {
			return 0, fmt.Errorf("advance direct operating rederive: parcels of segment %s: %w", claim.Segment, err)
		}
		if err := handler.derive.RederiveParcels(ctx, claim.Tenant, parcels); err != nil {
			return 0, fmt.Errorf("advance direct operating rederive: segment %s: %w", claim.Segment, err)
		}
		if err := handler.segmentRequests.FinishSegmentRederive(ctx, claim); err != nil {
			return 0, fmt.Errorf("advance direct operating rederive: finish segment %s: %w", claim.Segment, err)
		}
		rederived += len(parcels)
	}
	return rederived, nil
}

// advanceTenant 推进一份整户请求的一批；没有可认领的请求答 0。
func (handler *AdvanceDirectOperatingRederiveHandler) advanceTenant(ctx context.Context) (int, error) {
	claim, found, err := handler.requests.ClaimDirectOperatingRederive(ctx)
	if err != nil {
		return 0, fmt.Errorf("advance direct operating rederive: claim: %w", err)
	}
	if !found {
		return 0, nil
	}
	next := claim.Position
	var (
		parcels  []domain.ParcelReference
		finished bool
	)
	switch claim.Position.Phase {
	case ports.DirectOperatingRederiveParcels:
		parcels, err = handler.source.DirectParcelsAfter(ctx, claim.Tenant, claim.Position.AfterParcel, handler.batch)
		if err != nil {
			return 0, fmt.Errorf("advance direct operating rederive: parcels: %w", err)
		}
		if len(parcels) > 0 {
			next.AfterParcel = parcels[len(parcels)-1].String()
		}
		if len(parcels) < handler.batch {
			next = ports.DirectOperatingRederivePosition{Phase: ports.DirectOperatingRederiveOccurrences}
		}
	case ports.DirectOperatingRederiveOccurrences:
		occurrences, err := handler.source.CostOccurrencesAfter(ctx, claim.Tenant,
			claim.Position.AfterOccurrence, claim.Position.AfterVersion, handler.batch)
		if err != nil {
			return 0, fmt.Errorf("advance direct operating rederive: occurrences: %w", err)
		}
		if parcels, err = handler.carriedOutsideDirect(ctx, claim.Tenant, occurrences); err != nil {
			return 0, err
		}
		if len(occurrences) > 0 {
			last := occurrences[len(occurrences)-1]
			next.AfterOccurrence, next.AfterVersion = last.Occurrence.String(), last.Version.String()
		}
		finished = len(occurrences) < handler.batch
	default:
		return 0, fmt.Errorf("advance direct operating rederive: unknown phase %q", claim.Position.Phase)
	}
	if err := handler.derive.RederiveParcels(ctx, claim.Tenant, parcels); err != nil {
		return 0, fmt.Errorf("advance direct operating rederive: %w", err)
	}
	if err := handler.requests.AdvanceDirectOperatingRederive(ctx, claim, next, claim.Rederived+len(parcels), finished,
		handler.clock.Now()); err != nil {
		return 0, fmt.Errorf("advance direct operating rederive: advance: %w", err)
	}
	return len(parcels), nil
}

// carriedOutsideDirect 展开这几版发生项载着的包裹，去掉重复与直接金额那一段已经算过的。
func (handler *AdvanceDirectOperatingRederiveHandler) carriedOutsideDirect(
	ctx context.Context,
	tenant domain.TenantID,
	occurrences []ports.CostOccurrenceKey,
) ([]domain.ParcelReference, error) {
	seen := map[string]bool{}
	var carried []domain.ParcelReference
	for _, key := range occurrences {
		parcels, err := handler.source.ParcelsOfOccurrence(ctx, tenant, key.Occurrence, key.Version)
		if err != nil {
			return nil, fmt.Errorf("advance direct operating rederive: occurrence parcels: %w", err)
		}
		for _, parcel := range parcels {
			if !seen[parcel.String()] {
				seen[parcel.String()] = true
				carried = append(carried, parcel)
			}
		}
	}
	if len(carried) == 0 {
		return nil, nil
	}
	outside, err := handler.source.WithoutDirectParcels(ctx, tenant, carried)
	if err != nil {
		return nil, fmt.Errorf("advance direct operating rederive: direct parcels: %w", err)
	}
	return outside, nil
}
