package application

import (
	"context"
	"errors"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// AutoClosureBatch 是一个租户一拍至多关几段。余下的下一拍接着关：刚开自动关段的租户可能积了上千段，一拍里全关会让别的租户等。
const AutoClosureBatch = 200

type AutoCloseFulfillmentSegmentsDeps struct {
	Rules    ports.SegmentAutoClosureRuleView
	Quiet    ports.QuietSegments
	Segments ports.ActualFulfillmentSegmentRegistry
	Clock    ports.Clock
}

// AutoCloseFulfillmentSegmentsHandler 按租户登记的自动关段规则关段。决定是租户登记规则时作出的，这里只照着执行，所以段上记的是规则
// 的版次，不编一个操作者出来。
//
// 分成三步交给调用方拼：列规则与列段不要事务，关一段一笔事务——一段关不上不回滚别的段。
type AutoCloseFulfillmentSegmentsHandler struct {
	deps AutoCloseFulfillmentSegmentsDeps
}

func NewAutoCloseFulfillmentSegmentsHandler(deps AutoCloseFulfillmentSegmentsDeps) *AutoCloseFulfillmentSegmentsHandler {
	return &AutoCloseFulfillmentSegmentsHandler{deps: deps}
}

// Rules 交回各租户此刻开着的规则。
func (handler *AutoCloseFulfillmentSegmentsHandler) Rules(ctx context.Context) ([]domain.SegmentAutoClosureRule, error) {
	rules, err := handler.deps.Rules.EnabledRules(ctx)
	if err != nil {
		return nil, fmt.Errorf("auto close segments: rules: %w", err)
	}
	return rules, nil
}

// Due 列按这一版规则此刻该关的段。
func (handler *AutoCloseFulfillmentSegmentsHandler) Due(
	ctx context.Context,
	rule domain.SegmentAutoClosureRule,
) ([]domain.FulfillmentSegmentReference, error) {
	segments, err := handler.deps.Quiet.ListQuietSegments(ctx, rule.TenantID(), rule.QuietSince(handler.deps.Clock.Now()), AutoClosureBatch)
	if err != nil {
		return nil, fmt.Errorf("auto close segments: due of %s: %w", rule.TenantID(), err)
	}
	return segments, nil
}

// Close 关一段，跑在调用方的事务里；答这一次真关上了没有。锁住段再判一次安静，然后照人工关段同一条纪律：读回整段、过领域的关段门、
// 再走窄口。轮到它时段已经关了或又有货进来，是正当结果，不是失败。
func (handler *AutoCloseFulfillmentSegmentsHandler) Close(
	ctx context.Context,
	rule domain.SegmentAutoClosureRule,
	segment domain.FulfillmentSegmentReference,
) (bool, error) {
	fail := func(err error) (bool, error) {
		return false, fmt.Errorf("auto close segment %s/%s: %w", rule.TenantID(), segment, err)
	}
	key := ports.FulfillmentSegmentKey{TenantID: rule.TenantID(), Segment: segment}
	now := handler.deps.Clock.Now()
	quiet, err := handler.deps.Quiet.LockQuietSegment(ctx, key, rule.QuietSince(now))
	if err != nil {
		return fail(err)
	}
	if !quiet {
		return false, nil
	}
	record, found, err := handler.deps.Segments.FindByKey(ctx, key)
	if err != nil {
		return fail(err)
	}
	if !found {
		return false, nil
	}
	closed, err := record.Segment.CloseSegmentByRule(now, rule)
	if errors.Is(err, domain.ErrSegmentClosed) || errors.Is(err, domain.ErrSegmentStillActive) {
		return false, nil
	}
	if err != nil {
		return fail(err)
	}
	closedAt, _ := closed.ClosedAt()
	outcome, err := handler.deps.Quiet.CloseSegmentByRule(ctx, key, closedAt, rule.Version())
	if err != nil {
		return fail(err)
	}
	return outcome == ports.SegmentClosed, nil
}
