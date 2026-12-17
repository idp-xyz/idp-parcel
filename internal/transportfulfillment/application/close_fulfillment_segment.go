package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// SegmentCloseOutcome 是关段的结果代数。
//
// `仍有在场参与`单独成格而不并进`输入不受理`：两者的续办动作不同——前者去结束剩下的那几条参与
// （或者什么都不做，段本来就该继续存在），后者改输入。`早已关闭`是业务答案不是失败：声明重放、
// 并发下另一方先关，都答这一格。
type SegmentCloseOutcome uint8

const (
	SegmentCloseOutcomeInvalid SegmentCloseOutcome = iota
	SegmentClosedNow
	SegmentAlreadyClosed
	SegmentStillHasActiveParticipations
	SegmentToCloseNotFound
	SegmentCloseNotAccepted
	SegmentCloseUndecided
)

func (outcome SegmentCloseOutcome) String() string {
	switch outcome {
	case SegmentClosedNow:
		return "SEGMENT_CLOSED"
	case SegmentAlreadyClosed:
		return "SEGMENT_ALREADY_CLOSED"
	case SegmentStillHasActiveParticipations:
		return "SEGMENT_STILL_ACTIVE"
	case SegmentToCloseNotFound:
		return "SEGMENT_NOT_FOUND"
	case SegmentCloseNotAccepted:
		return "INPUT_NOT_ACCEPTED"
	case SegmentCloseUndecided:
		return "SEGMENT_CLOSE_UNDECIDED"
	default:
		return ""
	}
}

// CloseFulfillmentSegmentCommand 是「不再接受新对象」那个声明本身。
//
// CONTEXT 生命周期「实际履约段与履约参与关系」一节要求「全部有效参与关系已经结束且不再接受新对象」才结束段。前半是参与关系
// 的状态，读回来就知道；后半是一个决定，任何状态都推导不出来——所以它由人给，
// 结束最后一条参与时不顺手做（票 tf-unwired-seven/07 的裁定）。这条命令是逐段给；租户也可以登一版自动关段规则预先给
// （AutoCloseFulfillmentSegmentsHandler）。
//
// ClosedAt 由调用方给：决定是何时做的不由写库那一刻定，与终止那一路的 EndedAt 同理。**不带依据
// 字段**——领域与表上都没有它，加它是改模型不是加编排。
//
// ClosedBy 是作出关段决定的操作者（「发行方#sub」），由 Intake 取自信封（ADR-0303），可缺：它只随关闭留痕，
// 本编排的任何一格都不读它——另一位操作者再关一次照旧答`早已关闭`，在册的仍是先关的那一位。
type CloseFulfillmentSegmentCommand struct {
	TenantID domain.TenantID
	Segment  string
	ClosedAt time.Time
	ClosedBy string
}

type CloseFulfillmentSegmentResult struct {
	outcome      SegmentCloseOutcome
	continuation string
	closedAt     time.Time
	// cause 与 field 只随`未受理`：哪一格不成立、为什么，给提交的人改单用。管理台原样示出，不据此分支。
	cause string
	field string
}

// NotAcceptedCause 与 NotAcceptedField 只随`未受理`在场：前者一句中文原因，后者是请求里不成立的那一格（输入层面的拒绝才有）。
func (result CloseFulfillmentSegmentResult) NotAcceptedCause() string { return result.cause }
func (result CloseFulfillmentSegmentResult) NotAcceptedField() string { return result.field }

func segmentCloseNotAccepted(cause, field string) CloseFulfillmentSegmentResult {
	return CloseFulfillmentSegmentResult{outcome: SegmentCloseNotAccepted, cause: cause, field: field}
}

func (result CloseFulfillmentSegmentResult) Outcome() SegmentCloseOutcome {
	return result.outcome
}

// ClosedAt 只在`早已关闭`时给出在册的关闭时刻（票 operator-channel/20）。段是单向的，第二个时刻没有落点，所以这一格
// 不设冲突；回显它是让带着另一个时刻重投的调用方自己比得出差异——与建派送任务口交回原任务同理。
func (result CloseFulfillmentSegmentResult) ClosedAt() (time.Time, bool) {
	return result.closedAt, !result.closedAt.IsZero()
}

// ContinuationReference 只在`未决`时非空。
func (result CloseFulfillmentSegmentResult) ContinuationReference() string {
	return result.continuation
}

type CloseFulfillmentSegmentDeps struct {
	Segments ports.ActualFulfillmentSegmentRegistry
}

type CloseFulfillmentSegmentHandler struct {
	deps CloseFulfillmentSegmentDeps
}

func NewCloseFulfillmentSegmentHandler(deps CloseFulfillmentSegmentDeps) *CloseFulfillmentSegmentHandler {
	return &CloseFulfillmentSegmentHandler{deps: deps}
}

// Close 按声明关闭一个实际履约段。
//
// **整段读回、领域判定、再走窄口。** 窄口 `CloseSegment` 的前置条件只表达得出「尚未关闭」，
// 表达不了「全部参与已结束」——那是跨行条件（`ErrSegmentStillActive`），ADR-0097 里唯一一条靠
// 纪律而非结构守的约束，端口注释要求编排先读回整段走领域再落库。本编排就是那条纪律的唯一生产
// 调用方，不得绕过领域直接调窄口。
func (handler *CloseFulfillmentSegmentHandler) Close(
	ctx context.Context,
	command CloseFulfillmentSegmentCommand,
) (CloseFulfillmentSegmentResult, error) {
	if strings.TrimSpace(command.TenantID.String()) == "" {
		return segmentCloseNotAccepted("请求没带租户", ""), nil
	}
	if command.ClosedAt.IsZero() {
		return segmentCloseNotAccepted("没给关闭时刻", "closedAt"), nil
	}
	segment, err := domain.NewFulfillmentSegmentReference(command.Segment)
	if err != nil {
		return segmentCloseNotAccepted("运输段标识不成立", "segment"), nil
	}
	closedBy, err := domain.OptionalRegistrantReference(command.ClosedBy)
	if err != nil {
		return segmentCloseNotAccepted("关段人标识不成立", "closedBy"), nil
	}

	key := ports.FulfillmentSegmentKey{TenantID: command.TenantID, Segment: segment}
	record, found, err := handler.deps.Segments.FindByKey(ctx, key)
	if err != nil {
		return segmentCloseUndecided(command), nil
	}
	if !found {
		return CloseFulfillmentSegmentResult{outcome: SegmentToCloseNotFound}, nil
	}

	closed, err := record.Segment.CloseSegment(command.ClosedAt, closedBy)
	switch {
	case errors.Is(err, domain.ErrSegmentClosed):
		return segmentAlreadyClosed(record.Segment), nil
	case errors.Is(err, domain.ErrSegmentStillActive):
		// 一个仍在控制中的对象足以让段继续存在；这是正当结果，登记册一动不动。
		return CloseFulfillmentSegmentResult{outcome: SegmentStillHasActiveParticipations}, nil
	case err != nil:
		return segmentCloseNotAccepted("关闭时刻早于段里的进入或离开，或这一段的内容判不过关段", "closedAt"), nil
	}

	closedAt, _ := closed.ClosedAt()
	saved, err := handler.deps.Segments.CloseSegment(ctx, key, closedAt, closedBy)
	if err != nil {
		return segmentCloseUndecided(command), nil
	}
	switch saved {
	case ports.SegmentClosed:
		return CloseFulfillmentSegmentResult{outcome: SegmentClosedNow}, nil
	case ports.SegmentAlreadyClosed:
		// 并发下另一方先关：业务答案，不是本次失败。读回赢家带回它的关闭时刻，不拿本次命令的时刻冒充在册那一份
		// （同 OpenDispatchTaskHandler.Open 的并发输家）。
		winner, found, err := handler.deps.Segments.FindByKey(ctx, key)
		if err != nil || !found {
			return segmentCloseUndecided(command), nil
		}
		return segmentAlreadyClosed(winner.Segment), nil
	default:
		return segmentCloseUndecided(command), nil
	}
}

func segmentAlreadyClosed(segment domain.ActualFulfillmentSegment) CloseFulfillmentSegmentResult {
	closedAt, _ := segment.ClosedAt()
	return CloseFulfillmentSegmentResult{outcome: SegmentAlreadyClosed, closedAt: closedAt}
}

func segmentCloseUndecided(command CloseFulfillmentSegmentCommand) CloseFulfillmentSegmentResult {
	digest := sha256.Sum256([]byte(strings.Join([]string{
		"SEGMENT_CLOSE_UNAVAILABLE",
		command.TenantID.String(),
		command.Segment,
	}, "\x00")))
	return CloseFulfillmentSegmentResult{
		outcome:      SegmentCloseUndecided,
		continuation: "CONT-" + hex.EncodeToString(digest[:8]),
	}
}
