package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// ErrUnexpectedDeliverySave 说明交付库交回了封闭集合以外的写入结果。
var ErrUnexpectedDeliverySave = errors.New("transport fulfillment: unexpected effective delivery save outcome")

// DeliveryRegistrationOutcome 是交付生效提交的应用处理结果。`未生效`是业务负向格
// ——对象本次没有交付成（无人签收、地址错误、收件人拒收），登不出生效交付（领域硬句，编排不绕），
// 恢复动作是改约再派而不是改单或重试。`派送结果待确认`与它分格：那件对象这次交没交成还不知道
// （签收与地址冲突时它可能已在收件人手里），改约再派可能是错的动作；续办是先把那一格确定下来
// （同一次上门以更正、新的上门以新尝试，TF CONTEXT「揽收、派送与交付」），再登（ADR-0029 按恢复动作分格）。
type DeliveryRegistrationOutcome uint8

const (
	DeliveryRegistrationOutcomeInvalid DeliveryRegistrationOutcome = iota
	DeliveryRegistered
	DeliveryExistingVersion
	DeliveryRegistrationConflict
	DeliveryNotEffective
	DeliveryResultPendingConfirmation
	DeliveryCorrected
	DeliveryNotAccepted
	DeliveryUndecided
	// DeliveryRevoked：这次尝试的签收已经撤销，不能在它上面重登或更正；重新派送要登新的派送尝试。
	DeliveryRevoked
)

func (outcome DeliveryRegistrationOutcome) String() string {
	switch outcome {
	case DeliveryRegistered:
		return "DELIVERY_REGISTERED"
	case DeliveryExistingVersion:
		return "EXISTING_VERSION"
	case DeliveryRegistrationConflict:
		return "SOURCE_CONFLICT"
	case DeliveryNotEffective:
		return "NOT_EFFECTIVE"
	case DeliveryResultPendingConfirmation:
		return "DELIVERY_RESULT_PENDING_CONFIRMATION"
	case DeliveryCorrected:
		return "DELIVERY_CORRECTED"
	case DeliveryNotAccepted:
		return "SOURCE_NOT_ACCEPTED"
	case DeliveryUndecided:
		return "DELIVERY_UNDECIDED"
	case DeliveryRevoked:
		return "DELIVERY_IS_REVOKED"
	default:
		return ""
	}
}

// DeliveryUndecidedReason 指名提交停在哪一步等谁。
type DeliveryUndecidedReason uint8

const (
	DeliveryUndecidedReasonNone DeliveryUndecidedReason = iota
	DeliveryStoreUnavailable
	DeliveryViewUnavailable
	DeliveryIdentityUnavailable
)

func (reason DeliveryUndecidedReason) String() string {
	switch reason {
	case DeliveryStoreUnavailable:
		return "DELIVERY_STORE_UNAVAILABLE"
	case DeliveryViewUnavailable:
		return "DELIVERY_VIEW_UNAVAILABLE"
	case DeliveryIdentityUnavailable:
		return "DELIVERY_IDENTITY_UNAVAILABLE"
	default:
		return ""
	}
}

// RegisterEffectiveDeliveryCommand 携带首登入口的全部输入。POD 必备——没有符合当时
// 规则的交付证明就没有生效交付（CONTEXT 交付节）。
type RegisterEffectiveDeliveryCommand struct {
	TenantID  domain.TenantID
	Attempt   string
	Object    string
	Method    string
	Recipient string
	Proof     string
	// EnteredBy 与 Original 同 RegisterTransportHandoverCommand 那两格：承运方派送签收之后，操作员照签收单录进来。
	EnteredBy string
	Original  string
}

// CorrectDeliveryProofCommand 携带更正入口的全部输入：更正走 CorrectProof 换新版本
// 回指前版，原版本与原判断不动（领域已钉）。
type CorrectDeliveryProofCommand struct {
	TenantID           domain.TenantID
	Attempt            string
	Object             string
	PredecessorVersion string
	NewProof           string
	CorrectedAt        time.Time
}

type RegisterEffectiveDeliveryResult struct {
	outcome          DeliveryRegistrationOutcome
	reason           DeliveryUndecidedReason
	record           ports.EffectiveDeliveryRecord
	hasRecord        bool
	continuation     string
	handoff          string
	participationEnd ParticipationEndOutcome
}

// ParticipationEnd 是交付落库后同事务触发的「结束参与」那一半的答案（票 06 裁决 (i)：交付→结束参与是
// TF 自己的生命周期规则，归编排）。只在首登成立时非零；`NO_ACTIVE_PARTICIPATION` 是可观察的一格而不是
// 静默——交付登上了、但没有任何参与被它结束，调用方要知道。
func (result RegisterEffectiveDeliveryResult) ParticipationEnd() ParticipationEndOutcome {
	return result.participationEnd
}

func (result RegisterEffectiveDeliveryResult) Outcome() DeliveryRegistrationOutcome {
	return result.outcome
}

// UndecidedReason 只在`未决`时非零。
func (result RegisterEffectiveDeliveryResult) UndecidedReason() DeliveryUndecidedReason {
	return result.reason
}

func (result RegisterEffectiveDeliveryResult) Record() (ports.EffectiveDeliveryRecord, bool) {
	return result.record, result.hasRecord
}

func (result RegisterEffectiveDeliveryResult) ContinuationReference() string {
	return result.continuation
}

// DeliveryHandoffReference 非空说明记录已提交但意图还没交出去，重放会重发同一份。
func (result RegisterEffectiveDeliveryResult) DeliveryHandoffReference() string {
	return result.handoff
}

// ParticipationEnder 是结束参与那条编排在两条来源编排（交付、交接）眼里的形状。它是接口而不是具体
// 处理器，只为了测试能用替身把「触发发生了没有」与「结束参与自己的规则」分开测。
type ParticipationEnder interface {
	End(ctx context.Context, command EndFulfillmentParticipationCommand) (EndFulfillmentParticipationResult, error)
}

// ErrParticipationEndsNotWired 说明装配点没有交入 ParticipationEnds。它坐在 error 里而不坐在结果里：缺席与 End
// 失败同格——整笔不落（error → 5xx），因为 CONTEXT 交付节写的是有效交付**同时**结束参与，缺席时让交付落库就是
// 应用层自己写出一份违反它的库面状态。它也不在构造期 panic：那会把别的会话里一切按旧 Deps 构造处理器的测试
// 连栈炸掉。错误信息带 ParticipationEndNotWired 这一具名格，没人读响应体的宿主（消费者、CLI）只靠 error 也认得出它。
var ErrParticipationEndsNotWired = fmt.Errorf("transport fulfillment: %s — ParticipationEnds is required, ending the participation is a lifecycle rule not an option", ParticipationEndNotWired)

type RegisterEffectiveDeliveryDeps struct {
	Attempts   ports.DeliveryAttemptView
	Deliveries ports.EffectiveDeliveryStore
	Versions   ports.DeliveryIdentityFactory
	Downstream ports.EffectiveDeliveryHandoff
	Clock      ports.Clock
	// ParticipationEnds 让交付落库后同事务结束该对象的履约参与（票 06 裁决 (i)）。**生产装配必须交入**：
	// 「有效交付→结束参与」是CONTEXT 生命周期「实际履约段与履约参与关系」一节「载运对象形成有效交付、下一次权威交接或明确控制终止结果 → 该对象的履约参与关系结束」。缺席时不 panic、不落地——与 End 失败同格，整笔不落
	// （ErrParticipationEndsNotWired）；装配点有没有交入由真库装配测试钉（它断言的是 ENDED / NO_ACTIVE）。
	ParticipationEnds ParticipationEnder
	// ManualEntries 同 RegisterTransportHandoverDeps.ManualEntries。
	ManualEntries ports.ManualControlFactLedger
}

type RegisterEffectiveDeliveryHandler struct {
	deps RegisterEffectiveDeliveryDeps
}

func NewRegisterEffectiveDeliveryHandler(deps RegisterEffectiveDeliveryDeps) *RegisterEffectiveDeliveryHandler {
	return &RegisterEffectiveDeliveryHandler{deps: deps}
}

// Register 是 RegisterWithGateReading 不带读数的那一种。登不出新交付的各条路（重放、冲突、未生效、未受理、未决）用不上
// 读数，照常作答；要新落一份交付却没带读数是接线错误，上抛 ErrDeliveryGateReadingMisplaced——交付门禁读数的 at 取自段册
// 与交接册（ADR-0213 决定五），不在这一份交付上，编排凭命令定不出它，也就不替组合根补一格。
func (handler *RegisterEffectiveDeliveryHandler) Register(
	ctx context.Context,
	command RegisterEffectiveDeliveryCommand,
) (RegisterEffectiveDeliveryResult, error) {
	return handler.RegisterWithGateReading(ctx, command, domain.DeliveryGateReading{})
}

// RegisterWithGateReading 首登一次交付生效：幂等按（租户+对象+尝试）分重放/冲突 → 读回尝试与对象
// 结果 → FormEffectiveDelivery（失败结果进不来，领域硬句编排不绕）→ 带上交付门禁读数 → 原子提交 →
// 意图交 PS 终局。
//
// reading 是组合根在写事务之前用 DeliveryGateReader 问好的交付门禁读数（ADR-0213 决定五）。重放与冲突用不上它——在册
// 那一版早已带着首登时问来的读数，同身份再到只比内容，不另记一份；读数是判断，不进摘要。登不出交付的各条路同样不用它：
// 写事务之前读派送尝试读不动时读数也会交来，而那时还不知道是不是妥投。
func (handler *RegisterEffectiveDeliveryHandler) RegisterWithGateReading(
	ctx context.Context,
	command RegisterEffectiveDeliveryCommand,
	reading domain.DeliveryGateReading,
) (RegisterEffectiveDeliveryResult, error) {
	manual, paired := manualEntryOf(command.EnteredBy, command.Original)
	if !paired {
		return RegisterEffectiveDeliveryResult{outcome: DeliveryNotAccepted}, nil
	}
	if manual && handler.deps.ManualEntries == nil {
		return RegisterEffectiveDeliveryResult{}, fmt.Errorf("register effective delivery: %w", ErrManualEntryLedgerNotWired)
	}
	key, attemptRef, objectRef, result := handler.deliveryKey(command.TenantID, command.Attempt, command.Object)
	if result != nil {
		return *result, nil
	}
	_, digest, err := domain.CanonicalizeEffectiveDeliveryPayload(command.Method, command.Recipient, command.Proof)
	if err != nil {
		return RegisterEffectiveDeliveryResult{}, err
	}
	existing, found, err := handler.deps.Deliveries.FindByKey(ctx, key)
	if err != nil {
		return deliveryStoreUndecided(command.Object), nil
	}
	if found {
		if existing.Revocation != nil {
			return RegisterEffectiveDeliveryResult{outcome: DeliveryRevoked}, nil
		}
		switch domain.CompareStoredDigest(existing.ContentDigest, digest, unversionedDeliveryContentDigest(command)) {
		case domain.SamePayload:
			return handler.existingResult(ctx, existing), nil
		case domain.DifferentPayload:
			// 同一（对象+尝试）携带不同 POD/方式/接收方：首登不顶替，修 POD 走更正入口。
			return RegisterEffectiveDeliveryResult{outcome: DeliveryRegistrationConflict}, nil
		default:
			return deliveryStoreUndecided(command.Object), nil
		}
	}

	attempt, attemptResult, resultFound, err := handler.deps.Attempts.LoadDeliveryResult(ctx, command.TenantID, attemptRef, objectRef)
	if err != nil {
		return RegisterEffectiveDeliveryResult{outcome: DeliveryUndecided, reason: DeliveryViewUnavailable,
			continuation: deliveryContinuation("DELIVERY_VIEW_UNAVAILABLE", command.Object)}, nil
	}
	if !resultFound {
		return RegisterEffectiveDeliveryResult{outcome: DeliveryNotAccepted}, nil
	}

	spec, badInput := deliverySpecFrom(command)
	if badInput {
		return RegisterEffectiveDeliveryResult{outcome: DeliveryNotAccepted}, nil
	}
	version, err := handler.deps.Versions.NextDeliveryResultVersion(ctx)
	if err != nil {
		return RegisterEffectiveDeliveryResult{outcome: DeliveryUndecided, reason: DeliveryIdentityUnavailable,
			continuation: deliveryContinuation("DELIVERY_IDENTITY_UNAVAILABLE", command.Object)}, nil
	}
	spec.Version = version

	delivery, err := domain.FormEffectiveDelivery(attempt, attemptResult, spec)
	if errors.Is(err, domain.ErrDeliveryResultPendingConfirmation) {
		// 待确认：登不出生效交付，但不是没交成——单答一格，续办是先确定那一格。
		return RegisterEffectiveDeliveryResult{outcome: DeliveryResultPendingConfirmation}, nil
	}
	if errors.Is(err, domain.ErrNotAnEffectiveDelivery) {
		// 无人签收、地址错误、拒收：对象本次没有交付成——业务负向，登不出生效交付。
		return RegisterEffectiveDeliveryResult{outcome: DeliveryNotEffective}, nil
	}
	if err != nil {
		return RegisterEffectiveDeliveryResult{outcome: DeliveryNotAccepted}, nil
	}
	if delivery, err = withDeliveryGateReading(delivery, reading); err != nil {
		return RegisterEffectiveDeliveryResult{}, err
	}

	record := ports.EffectiveDeliveryRecord{
		Key:           key,
		ContentDigest: digest,
		Delivery:      delivery,
		RecordedAt:    handler.deps.Clock.Now(),
	}
	saved, err := handler.deps.Deliveries.Save(ctx, record)
	if err != nil {
		return deliveryStoreUndecided(command.Object), nil
	}
	switch saved {
	case ports.DeliverySaved:
		if manual {
			if err := handler.deps.ManualEntries.RecordManualEffectiveDelivery(ctx, key, delivery.Version(), ports.ManualControlFactEntry{
				EnteredBy: strings.TrimSpace(command.EnteredBy), Original: strings.TrimSpace(command.Original), EnteredAt: record.RecordedAt,
			}); err != nil {
				return RegisterEffectiveDeliveryResult{}, fmt.Errorf("register effective delivery: %w", err)
			}
		}
		out := RegisterEffectiveDeliveryResult{outcome: DeliveryRegistered, record: record, hasRecord: true}
		out.handoff = handler.handOff(ctx, record)
		if out.participationEnd, err = handler.endParticipation(ctx, command); err != nil {
			return RegisterEffectiveDeliveryResult{}, err
		}
		return out, nil
	case ports.DeliveryAlreadyRegistered:
		winner, found, err := handler.deps.Deliveries.FindByKey(ctx, key)
		if err != nil || !found {
			return deliveryStoreUndecided(command.Object), nil
		}
		return handler.existingResult(ctx, winner), nil
	default:
		return RegisterEffectiveDeliveryResult{}, fmt.Errorf("%w: %d", ErrUnexpectedDeliverySave, saved)
	}
}

// endParticipation 在交付落库后同事务结束该对象的履约参与（CONTEXT 生命周期「实际履约段与履约参与关系」一节「载运对象形成有效交付、下一次权威交接或明确控制终止结果 → 该对象的履约参与关系结束」，票 06 裁决 (i)）。
//
// 命令不带段：交付是关于对象的事实，段由结束参与那条编排按对象找。**结束失败则整笔不落**——编排返回
// error，依赖没应上的`未决`，以及装配点根本没交入 ParticipationEnds，都作 error 交回，让事务边界把交付一起
// 回滚：不要「交付落了参与没结」的半成品。零个在场参与不是失败，那一格原样透出。
func (handler *RegisterEffectiveDeliveryHandler) endParticipation(
	ctx context.Context,
	command RegisterEffectiveDeliveryCommand,
) (ParticipationEndOutcome, error) {
	if handler.deps.ParticipationEnds == nil {
		return ParticipationEndOutcomeInvalid, fmt.Errorf("end participation on delivery: %w", ErrParticipationEndsNotWired)
	}
	ended, err := handler.deps.ParticipationEnds.End(ctx, EndFulfillmentParticipationCommand{
		TenantID: command.TenantID,
		Object:   command.Object,
		Source:   ParticipationEndedByDelivery,
		Attempt:  command.Attempt,
	})
	if err != nil {
		return ParticipationEndOutcomeInvalid, fmt.Errorf("end participation on delivery: %w", err)
	}
	if ended.Outcome() == ParticipationEndUndecided {
		return ParticipationEndOutcomeInvalid, fmt.Errorf("end participation on delivery: %w: %s", ErrParticipationEndUnsettled, ended.ContinuationReference())
	}
	return ended.Outcome(), nil
}

// ErrParticipationEndUnsettled 说明结束参与那一半停在`未决`：与来源保全那侧不同，这里按票 06 裁决整笔回滚，
// 调用方重试整次交付。
var ErrParticipationEndUnsettled = errors.New("transport fulfillment: the participation end did not settle")

// Correct 对已登记的交付生效落 POD 更正版本：CorrectProof 换新版回指前版（领域已钉
// 同版本覆盖拒、更正早于交付拒），原版本链随本体保全；新版本随意图重新交付下游。
//
// 更正指名前版（票 operator-channel/41 裁定 (a)，与揽收更正同形）：链线性，一版至多被更正一次。指名的前版已不是
// 当前版时，这一份要么是已落下那次更正的重放，要么是与它相左的另一份——与当前版比，同内容答已有版本，异内容答
// 冲突，要改请对当前版提更正。锚在当前版而不追到前版的直接后继，是揽收更正那一套（票 tf-segment-lifecycle-closure/08）。
func (handler *RegisterEffectiveDeliveryHandler) Correct(
	ctx context.Context,
	command CorrectDeliveryProofCommand,
) (RegisterEffectiveDeliveryResult, error) {
	key, _, _, bad := handler.deliveryKey(command.TenantID, command.Attempt, command.Object)
	if bad != nil {
		return *bad, nil
	}
	newProof, err := domain.NewDeliveryProofReference(command.NewProof)
	if err != nil {
		return RegisterEffectiveDeliveryResult{outcome: DeliveryNotAccepted}, nil
	}
	predecessor, err := domain.NewDeliveryResultVersion(command.PredecessorVersion)
	if err != nil {
		return RegisterEffectiveDeliveryResult{outcome: DeliveryNotAccepted}, nil
	}

	current, found, err := handler.deps.Deliveries.FindByKey(ctx, key)
	if err != nil {
		return deliveryStoreUndecided(command.Object), nil
	}
	if !found {
		// 没有可更正的登记：更正不出无中生有的交付。
		return RegisterEffectiveDeliveryResult{outcome: DeliveryNotAccepted}, nil
	}
	if current.Revocation != nil {
		return RegisterEffectiveDeliveryResult{outcome: DeliveryRevoked}, nil
	}
	if current.Delivery.Version() != predecessor {
		return handler.answerAgainstCurrent(ctx, current, predecessor, newProof, command.CorrectedAt)
	}
	if command.CorrectedAt.IsZero() || command.CorrectedAt.Before(current.Delivery.OccurredAt()) {
		// 与 CorrectProof 同一道门，提到签号之前：签发在它之后，一份形成不了的更正不该烧掉一个版本号
		// （pickupCorrectionFrom 同一条理由）。领域那道门照旧在，是第二道。
		return RegisterEffectiveDeliveryResult{outcome: DeliveryNotAccepted}, nil
	}

	version, err := handler.deps.Versions.NextDeliveryResultVersion(ctx)
	if err != nil {
		return RegisterEffectiveDeliveryResult{outcome: DeliveryUndecided, reason: DeliveryIdentityUnavailable,
			continuation: deliveryContinuation("DELIVERY_IDENTITY_UNAVAILABLE", command.Object)}, nil
	}
	corrected, err := current.Delivery.CorrectProof(newProof, version, command.CorrectedAt)
	if err != nil {
		return RegisterEffectiveDeliveryResult{outcome: DeliveryNotAccepted}, nil
	}

	record := ports.EffectiveDeliveryRecord{
		Key: key,
		// 册行摘要留首登那一份：首登口靠它认首登的重放。更正的内容比对两侧都从本体现算，不靠这一列。
		ContentDigest: current.ContentDigest,
		Delivery:      corrected,
		RecordedAt:    handler.deps.Clock.Now(),
	}
	superseded, err := handler.deps.Deliveries.Supersede(ctx, record)
	if err != nil {
		return deliveryStoreUndecided(command.Object), nil
	}
	if !superseded {
		// 读到前版之后另一方先把它更正掉了：读回赢家，按同一套比对作答，不在前版上再分一枝。
		winner, found, err := handler.deps.Deliveries.FindByKey(ctx, key)
		if err == nil && found && winner.Revocation != nil {
			return RegisterEffectiveDeliveryResult{outcome: DeliveryRevoked}, nil
		}
		if err != nil || !found || winner.Delivery.Version() == predecessor {
			return deliveryStoreUndecided(command.Object), nil
		}
		return handler.answerAgainstCurrent(ctx, winner, predecessor, newProof, command.CorrectedAt)
	}
	out := RegisterEffectiveDeliveryResult{outcome: DeliveryCorrected, record: record, hasRecord: true}
	out.handoff = handler.handOff(ctx, record)
	return out, nil
}

// answerAgainstCurrent 在指名的前版已不是当前版时作答：当前版正是这份更正落下的那一版，就是重放，交回它并重发同一
// 版本的意图（事件标识不变，下游按它去重）；否则是冲突。当前版是首登时没有更正内容可比，一律是冲突。
func (handler *RegisterEffectiveDeliveryHandler) answerAgainstCurrent(
	ctx context.Context,
	current ports.EffectiveDeliveryRecord,
	predecessor domain.DeliveryResultVersion,
	proof domain.DeliveryProofReference,
	correctedAt time.Time,
) (RegisterEffectiveDeliveryResult, error) {
	storedPredecessor, corrects := current.Delivery.Corrects()
	storedCorrectedAt, _ := current.Delivery.CorrectedAt()
	if !corrects {
		return RegisterEffectiveDeliveryResult{outcome: DeliveryRegistrationConflict}, nil
	}
	_, stored, err := domain.CanonicalizeDeliveryProofCorrectionPayload(storedPredecessor.String(), current.Delivery.Proof().String(), storedCorrectedAt)
	if err != nil {
		return RegisterEffectiveDeliveryResult{}, err
	}
	_, submitted, err := domain.CanonicalizeDeliveryProofCorrectionPayload(predecessor.String(), proof.String(), correctedAt)
	if err != nil {
		return RegisterEffectiveDeliveryResult{}, err
	}
	if stored != submitted {
		return RegisterEffectiveDeliveryResult{outcome: DeliveryRegistrationConflict}, nil
	}
	return handler.existingResult(ctx, current), nil
}

// deliveryKey 受理两入口共用的最小指名；立不起引用即未受理。
func (handler *RegisterEffectiveDeliveryHandler) deliveryKey(
	tenant domain.TenantID,
	attempt string,
	object string,
) (ports.EffectiveDeliveryKey, domain.AttemptReference, domain.CarriedObjectReference, *RegisterEffectiveDeliveryResult) {
	key, accepted := deliveryKeyFrom(tenant, attempt, object)
	if !accepted {
		return ports.EffectiveDeliveryKey{}, domain.AttemptReference{}, domain.CarriedObjectReference{},
			&RegisterEffectiveDeliveryResult{outcome: DeliveryNotAccepted}
	}
	return key, key.Attempt, key.Object, nil
}

// deliveryKeyFrom 是登记编排与写事务之前问读数那一侧共用的指名受理：两边对同一条命令认出同一个键，读数才问得到登记
// 要落的那一份。
func deliveryKeyFrom(tenant domain.TenantID, attempt string, object string) (ports.EffectiveDeliveryKey, bool) {
	objectRef, accepted := deliveredObjectFrom(tenant, object)
	if !accepted {
		return ports.EffectiveDeliveryKey{}, false
	}
	attemptRef, err := domain.NewAttemptReference(attempt)
	if err != nil {
		return ports.EffectiveDeliveryKey{}, false
	}
	return ports.EffectiveDeliveryKey{TenantID: tenant, Object: objectRef, Attempt: attemptRef}, true
}

// deliveredObjectFrom 过交付的租户与对象两格：交付登记的键与交付前问询（ADR-0238）都过这一处，同一件对象在两口受理与否一致。
func deliveredObjectFrom(tenant domain.TenantID, object string) (domain.CarriedObjectReference, bool) {
	if strings.TrimSpace(tenant.String()) == "" {
		return domain.CarriedObjectReference{}, false
	}
	objectRef, err := domain.NewCarriedObjectReference(object)
	if err != nil {
		return domain.CarriedObjectReference{}, false
	}
	return objectRef, true
}

// RecordedDeliveryGateReading 答这条首登命令是不是在册那一份的同内容重放；是则交回在册那一版的读数。
//
// 组合根在问读数之前先问它，理由同 RecordedHandoverGateReading：重放终归回显首次读数，重问关务只是多做一笔判断；交付之后
// 参与已被结束，按此刻重读段册还会读出「此刻不在任何段里」，与首次那一份对不上。查不了册、不在册、内容不同或受理不了都
// 答 false：照常问读数，答复仍由 RegisterWithGateReading 在写事务里按在册那一份定。
func (handler *RegisterEffectiveDeliveryHandler) RecordedDeliveryGateReading(
	ctx context.Context,
	command RegisterEffectiveDeliveryCommand,
) (domain.DeliveryGateReading, bool) {
	key, accepted := deliveryKeyFrom(command.TenantID, command.Attempt, command.Object)
	if !accepted {
		return domain.DeliveryGateReading{}, false
	}
	_, digest, err := domain.CanonicalizeEffectiveDeliveryPayload(command.Method, command.Recipient, command.Proof)
	if err != nil {
		return domain.DeliveryGateReading{}, false
	}
	existing, found, err := handler.deps.Deliveries.FindByKey(ctx, key)
	if err != nil || !found {
		return domain.DeliveryGateReading{}, false
	}
	if domain.CompareStoredDigest(existing.ContentDigest, digest, unversionedDeliveryContentDigest(command)) != domain.SamePayload {
		return domain.DeliveryGateReading{}, false
	}
	return existing.Delivery.GateReading()
}

// withDeliveryGateReading 给将要落册的那一份交付带上交付门禁读数。没带是接线错误：读数的 at 要读段册与交接册，编排凭命令
// 定不出，补一格未决会把漏接的门禁演成一串看似正常的读数。
func withDeliveryGateReading(
	delivery domain.EffectiveDelivery,
	reading domain.DeliveryGateReading,
) (domain.EffectiveDelivery, error) {
	if reading.Answer() == domain.GateAnswerInvalid {
		return domain.EffectiveDelivery{}, fmt.Errorf("%w: the effective delivery was formed but its gate was not read",
			domain.ErrDeliveryGateReadingMisplaced)
	}
	return delivery.WithGateReading(reading)
}

func deliverySpecFrom(command RegisterEffectiveDeliveryCommand) (domain.EffectiveDeliverySpec, bool) {
	method, err := domain.NewDeliveryMethodReference(command.Method)
	if err != nil {
		return domain.EffectiveDeliverySpec{}, true
	}
	recipient, err := domain.NewReceivingPartyReference(command.Recipient)
	if err != nil {
		return domain.EffectiveDeliverySpec{}, true
	}
	proof, err := domain.NewDeliveryProofReference(command.Proof)
	if err != nil {
		// POD 必备：没有符合当时规则的交付证明就没有生效交付。
		return domain.EffectiveDeliverySpec{}, true
	}
	return domain.EffectiveDeliverySpec{Method: method, Recipient: recipient, Proof: proof}, false
}

func deliveryStoreUndecided(object string) RegisterEffectiveDeliveryResult {
	return RegisterEffectiveDeliveryResult{
		outcome:      DeliveryUndecided,
		reason:       DeliveryStoreUnavailable,
		continuation: deliveryContinuation("DELIVERY_STORE_UNAVAILABLE", object),
	}
}

// existingResult 按已有登记作答并重发同一份意图。
func (handler *RegisterEffectiveDeliveryHandler) existingResult(
	ctx context.Context,
	record ports.EffectiveDeliveryRecord,
) RegisterEffectiveDeliveryResult {
	return RegisterEffectiveDeliveryResult{
		outcome:   DeliveryExistingVersion,
		record:    record,
		hasRecord: true,
		handoff:   handler.handOff(ctx, record),
	}
}

// handOff 把交付生效交给 parcel-shipment 终局判断。投递失败不翻结果，留续办引用
// 重放时重发同一份。
func (handler *RegisterEffectiveDeliveryHandler) handOff(
	ctx context.Context,
	record ports.EffectiveDeliveryRecord,
) string {
	if err := handler.deps.Downstream.HandOffEffectiveDelivery(ctx, ports.EffectiveDeliveryHandoffIntent{Record: record}); err == nil {
		return ""
	}
	return deliveryContinuation("EFFECTIVE_DELIVERY_HANDOFF", record.Key.TenantID.String(), record.Key.Object.String())
}

func deliveryContinuation(parts ...string) string {
	digest := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return "CONT-" + hex.EncodeToString(digest[:8])
}
