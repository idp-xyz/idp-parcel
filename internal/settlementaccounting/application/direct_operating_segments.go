package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 成本不全：网络服务包裹走过的某几段还到不了成本。三种按财务要去哪里补分开，读口连同点名的段一起交出。
const (
	// DirectReasonSegmentUncommissioned：有一段没采用运输委托，那一段不会有发生项，也就不会有预期成本。
	DirectReasonSegmentUncommissioned DirectOperatingReason = "SEGMENT_UNCOMMISSIONED"
	// DirectReasonSegmentOpen：有一段采用了委托、还没关段。
	DirectReasonSegmentOpen DirectOperatingReason = "SEGMENT_OPEN"
	// DirectReasonSegmentCostUnformed：有一段关了段，这一件的实际履约发生项在未形成册上还挂着（协议声明不计费的不算）。
	DirectReasonSegmentCostUnformed DirectOperatingReason = "SEGMENT_COST_UNFORMED"
)

// segmentReasonOrder 是同一件上几段各缺不同一样时，整件答哪一个原因：先补委托，再关段，最后补发生项。点名的段照样全列。
var segmentReasonOrder = []DirectOperatingReason{
	DirectReasonSegmentUncommissioned,
	DirectReasonSegmentOpen,
	DirectReasonSegmentCostUnformed,
}

// WithSegments 装上按包裹读它走过的各段的读口。生产装配必须装上；不装，网络服务包裹只认得已有发生项的段，没采用委托的段
// 静默算成零成本。
func (handler *DeriveDirectOperatingResultsHandler) WithSegments(segments ports.ParcelSegmentsView) *DeriveDirectOperatingResultsHandler {
	handler.segments = segments
	return handler
}

// segmentGapsOf 读这件网络服务包裹走过的各段，交回到不了成本的那几段，按 segmentReasonOrder 再按段号排。面单渠道只有一段
// 承运，成本由面单交易来，不走这里。
func (handler *DeriveDirectOperatingResultsHandler) segmentGapsOf(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
	facts ports.ParcelDirectFacts,
) ([]ports.SegmentGap, error) {
	if handler.segments == nil || facts.ServiceForm != ports.ServiceFormNetworkService {
		return nil, nil
	}
	segments, err := handler.segments.SegmentsOfParcel(ctx, tenant, parcel)
	if err != nil {
		return nil, fmt.Errorf("direct operating results: segments of %s: %w", parcel, err)
	}
	gaps := []ports.SegmentGap{}
	for _, reason := range segmentReasonOrder {
		for _, segment := range segments {
			if segmentReason(segment) == reason {
				gaps = append(gaps, ports.SegmentGap{Segment: segment.Segment, Reason: string(reason)})
			}
		}
	}
	return gaps, nil
}

func segmentReason(segment ports.ParcelSegment) DirectOperatingReason {
	switch {
	case !segment.Commissioned:
		return DirectReasonSegmentUncommissioned
	case !segment.Closed:
		return DirectReasonSegmentOpen
	case segment.CostUnformed:
		return DirectReasonSegmentCostUnformed
	default:
		return ""
	}
}

// segmentDisposition 答成本不全，原因取最前的那一段的，点名全部到不了成本的段。
func (handler *DeriveDirectOperatingResultsHandler) segmentDisposition(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
	basis domain.OperatingBasis,
	gaps []ports.SegmentGap,
) error {
	return handler.dispositions.SaveDirectOperatingDisposition(ctx, tenant, parcel.String(), basis,
		DirectOperatingIncompleteCost.String(), gaps[0].Reason, gaps, handler.clock.Now())
}
