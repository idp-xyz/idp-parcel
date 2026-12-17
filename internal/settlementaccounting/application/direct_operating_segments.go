package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 成本不全：网络服务包裹走过的某几段，这一件的成本还到不了。按要谁去做什么分开，读口连同点名的段一起交出。看的是这一件，不是整段：
// 同一段上别的货还没走完，不耽误这一件算毛利。
const (
	// DirectReasonSegmentUncommissioned：有一段既没采用运输委托、也没声明本公司自营，说不出那一段的成本从哪里来。没采用的段不会有
	// 发生项，也就不会有预期成本；声明了自营的段本就没有供应商成本，直接毛利不含租户自营作业的成本，所以它不落在这一格。
	DirectReasonSegmentUncommissioned DirectOperatingReason = "SEGMENT_UNCOMMISSIONED"
	// DirectReasonSegmentNotLeft：有一段这一件进去了还没离段。包裹都终局了它还在段上，是那一次交接或离段漏登了；离了段才知道运费怎么算。
	DirectReasonSegmentNotLeft DirectOperatingReason = "SEGMENT_NOT_LEFT"
	// DirectReasonSegmentOpen：有一段采用了委托，这一件离了段，系统却不会自己去算它的运费（明确终止离段的就是这样），段也没关。关段是
	// 「这一段没有别的费用要登了」的那一句，关了才算到齐。
	DirectReasonSegmentOpen DirectOperatingReason = "SEGMENT_OPEN"
	// DirectReasonSegmentCostUnformed：有一段这一件离了段，它的实际履约发生项在未形成册上还挂着（协议声明不计费的不算）。
	DirectReasonSegmentCostUnformed DirectOperatingReason = "SEGMENT_COST_UNFORMED"
	// DirectReasonSegmentCostPending：有一段这一件刚离段，运费还在算。算出来的那一笔会带起重算，不用人做什么；当成到齐就会在那一会儿
	// 把毛利算高。
	DirectReasonSegmentCostPending DirectOperatingReason = "SEGMENT_COST_PENDING"
)

// segmentReasonOrder 是同一件上几段各缺不同一样时，整件答哪一个原因：要人做的在前，按做的先后排——补委托、补离段、关段、补发生项；
// 等系统算完的在最后。点名的段照样全列。
var segmentReasonOrder = []DirectOperatingReason{
	DirectReasonSegmentUncommissioned,
	DirectReasonSegmentNotLeft,
	DirectReasonSegmentOpen,
	DirectReasonSegmentCostUnformed,
	DirectReasonSegmentCostPending,
}

// WithSegments 装上按包裹读它走过的各段的读口。生产装配必须装上；不装，网络服务包裹只认得已有发生项的段，没采用委托的段
// 静默算成零成本。
func (handler *DeriveDirectOperatingResultsHandler) WithSegments(segments ports.ParcelSegmentsView) *DeriveDirectOperatingResultsHandler {
	handler.segments = segments
	return handler
}

// segmentCoverage 是一件网络服务包裹走过的各段在成本上的说法：到不了成本的那几段，以及是不是每一段都声明了本公司自营。
type segmentCoverage struct {
	gaps []ports.SegmentGap
	// selfPerformedOnly：走过的段至少一段，且段段都是自营。这样的包裹本就没有供应商一侧，缺供应商一侧不答判不出；
	// 有一段采用了委托，供应商一侧没到就还是缺，不当零。
	selfPerformedOnly bool
}

// segmentCoverageOf 读这件网络服务包裹走过的各段，交回到不了成本的那几段（按 segmentReasonOrder 再按段号排）与是否段段自营。
// 面单渠道只有一段承运，成本由面单交易来，不走这里。
func (handler *DeriveDirectOperatingResultsHandler) segmentCoverageOf(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
	facts ports.ParcelDirectFacts,
) (segmentCoverage, error) {
	if handler.segments == nil || facts.ServiceForm != ports.ServiceFormNetworkService {
		return segmentCoverage{}, nil
	}
	segments, err := handler.segments.SegmentsOfParcel(ctx, tenant, parcel)
	if err != nil {
		return segmentCoverage{}, fmt.Errorf("direct operating results: segments of %s: %w", parcel, err)
	}
	coverage := segmentCoverage{gaps: []ports.SegmentGap{}, selfPerformedOnly: len(segments) > 0}
	for _, segment := range segments {
		if !segment.SelfPerformed || segment.Commissioned {
			coverage.selfPerformedOnly = false
		}
	}
	for _, reason := range segmentReasonOrder {
		for _, segment := range segments {
			if segmentReason(segment) == reason {
				coverage.gaps = append(coverage.gaps, ports.SegmentGap{Segment: segment.Segment, Reason: string(reason)})
			}
		}
	}
	return coverage, nil
}

// segmentReason 答这一件在这一段上缺哪一样，不缺答空。自营的段离了就算：没有供应商成本要等，也就不用等关段。
func segmentReason(segment ports.ParcelSegment) DirectOperatingReason {
	switch {
	case !segment.Commissioned && !segment.SelfPerformed:
		return DirectReasonSegmentUncommissioned
	case segment.NotLeft:
		return DirectReasonSegmentNotLeft
	case segment.SelfPerformed:
		return ""
	case segment.CostUnformed:
		return DirectReasonSegmentCostUnformed
	case segment.CostPending:
		return DirectReasonSegmentCostPending
	case segment.CostNotAsked && !segment.Closed:
		return DirectReasonSegmentOpen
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

// customsDisposition 答成本不全，点名报关费还说不清的每一批。整件答哪一个原因：先补由谁报关，再补协议怎么收费。
func (handler *DeriveDirectOperatingResultsHandler) customsDisposition(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
	basis domain.OperatingBasis,
	unsettled []ports.UnsettledCustomsCharge,
) error {
	gaps := make([]ports.SegmentGap, 0, len(unsettled))
	whole := DirectReasonCustomsChargeUnresolved
	for _, charge := range unsettled {
		reason := DirectReasonCustomsChargeUnresolved
		if !charge.HandlerStated {
			reason, whole = DirectReasonCustomsHandlerUnstated, DirectReasonCustomsHandlerUnstated
		}
		gaps = append(gaps, ports.SegmentGap{Reason: string(reason), Declaration: charge.Declaration})
	}
	return handler.dispositions.SaveDirectOperatingDisposition(ctx, tenant, parcel.String(), basis,
		DirectOperatingIncompleteCost.String(), string(whole), gaps, handler.clock.Now())
}
