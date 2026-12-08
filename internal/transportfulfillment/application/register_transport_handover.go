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

// ErrUnexpectedHandoverSave 说明交接登记库交回了封闭集合以外的写入结果。
var ErrUnexpectedHandoverSave = errors.New("transport fulfillment: unexpected transport handover save outcome")

// HandoverRegistrationOutcome 是交接判断登记的应用处理结果。三裁决（已交接/拒收/
// 待确认）都是可登记的判断——完备性由领域把门，编排只分幂等与冲突。
type HandoverRegistrationOutcome uint8

const (
	HandoverRegistrationOutcomeInvalid HandoverRegistrationOutcome = iota
	HandoverRegistered
	HandoverExistingVersion
	HandoverRegistrationConflict
	HandoverCorrected
	HandoverNotAccepted
	HandoverUndecided
)

func (outcome HandoverRegistrationOutcome) String() string {
	switch outcome {
	case HandoverRegistered:
		return "HANDOVER_REGISTERED"
	case HandoverExistingVersion:
		return "EXISTING_VERSION"
	case HandoverRegistrationConflict:
		return "SOURCE_CONFLICT"
	case HandoverCorrected:
		return "HANDOVER_CORRECTED"
	case HandoverNotAccepted:
		return "SOURCE_NOT_ACCEPTED"
	case HandoverUndecided:
		return "HANDOVER_UNDECIDED"
	default:
		return ""
	}
}

// HandoverRegistrationUndecidedReason 指名提交停在哪一步等谁。
type HandoverRegistrationUndecidedReason uint8

const (
	HandoverRegistrationUndecidedReasonNone HandoverRegistrationUndecidedReason = iota
	HandoverRegistryUnavailable
)

func (reason HandoverRegistrationUndecidedReason) String() string {
	switch reason {
	case HandoverRegistryUnavailable:
		return "HANDOVER_REGISTRY_UNAVAILABLE"
	default:
		return ""
	}
}

// RegisterTransportHandoverCommand 携带一次交接判断登记的全部输入。版本由裁决过程
// 指名——它是判断的身份，不是登记时铸的号。
type RegisterTransportHandoverCommand struct {
	TenantID          domain.TenantID
	Object            string
	Scope             string
	ReleasedBy        string
	ReceivedBy        string
	Verdict           domain.HandoverVerdict
	ReleasingEvidence string
	ReceivingEvidence string
	Rule              string
	Basis             string
	Version           string
	JudgedAt          time.Time
	// Segment 指名这次交接把对象送进哪个实际履约段。**缺席时不立段**——实际履约段不等同于
	// 交接范围、计划段、班次或订舱（CONTEXT），段身份由谁铸出至今没有裁决，这里不拿手边
	// 任一引用顶替。缺席不是失败：交接登记是控制事实的保全，它自己成立。
	Segment string
	// PlannedSegment 是该对象自己关联的计划履约段，可缺席（待路由产品此刻还没有计划段）。
	PlannedSegment string
	// SegmentServiceAction 是登记方对该段服务动作的声明（ADR-0114 决定一；domain.SegmentServiceAction 的封闭词
	// OFFSITE_PICKUP / LINEHAUL / FINAL_DELIVERY），可缺席。段由这次交接成立时随之固定；加入既有段时只核对。
	// 声明为 FINAL_DELIVERY 的段是派送段——末端派送任务的内部触发只认「对象凭已交接进入派送段」。
	SegmentServiceAction string
	// ReleasingNode、ReceivingNode 与 OnwardNode 是登记方声明的交出、接收与去向节点（NR 节点代码，ADR-0213），各自
	// 可缺席，空白即没有声明。它们是交接内容：进摘要，同键换节点是冲突。
	ReleasingNode string
	ReceivingNode string
	OnwardNode    string
	// EnteredBy 与 Original 只在人工登记时给（dox/decisions.md「产品形态」）：运输外包的租户没有场外作业设备，操作员照承运方
	// 给的单据录进来——谁录的、凭的是哪份原件。两格同在或同缺，不进内容摘要：同一件事由设备报来与由人照单录入是同一份内容。
	EnteredBy string
	Original  string
}

// CorrectTransportHandoverCommand 携带更正入口的全部输入：指名被更正的前版，更正走
// 领域版本链（新版回指前身、原判断不动、每格完备性同首次裁决）。
type CorrectTransportHandoverCommand struct {
	TenantID           domain.TenantID
	Object             string
	Scope              string
	PredecessorVersion string
	Verdict            domain.HandoverVerdict
	ReleasingEvidence  string
	ReceivingEvidence  string
	Rule               string
	Basis              string
	NewVersion         string
	CorrectedAt        time.Time
}

type RegisterTransportHandoverResult struct {
	outcome          HandoverRegistrationOutcome
	reason           HandoverRegistrationUndecidedReason
	record           ports.TransportHandoverRecord
	hasRecord        bool
	continuation     string
	handoff          string
	segment          string
	segmentRefusal   SegmentEntryRefusal
	participationEnd ParticipationEndOutcome
}

// ParticipationEnd 是`已交接`落库后同事务触发的「结束前一段参与」那一半的答案（票 06 裁决 (i)：下一次
// 权威交接结束对象在前一段的参与，是 TF 自己的生命周期规则）。只在这一版是对象进段的那一次交接时非零：首登即为
// `已交接`，或前版没转出控制、更正成`已交接`（ADR-0307 决定一）；拒收与待确认不转出控制，不结束任何参与，仍为
// `已交接`的更正只在同段替代、不是又一次交接。`NO_ACTIVE_PARTICIPATION` 是对象的第一次交接时的正常答案（此前不在
// 任何段里），照实透出而不静默。
func (result RegisterTransportHandoverResult) ParticipationEnd() ParticipationEndOutcome {
	return result.participationEnd
}

func (result RegisterTransportHandoverResult) Outcome() HandoverRegistrationOutcome {
	return result.outcome
}

// UndecidedReason 只在`未决`时非零。
func (result RegisterTransportHandoverResult) UndecidedReason() HandoverRegistrationUndecidedReason {
	return result.reason
}

func (result RegisterTransportHandoverResult) Record() (ports.TransportHandoverRecord, bool) {
	return result.record, result.hasRecord
}

func (result RegisterTransportHandoverResult) ContinuationReference() string {
	return result.continuation
}

// HandoverHandoffReference 非空说明记录已提交但意图还没交出去，重放会重发同一份。
func (result RegisterTransportHandoverResult) HandoverHandoffReference() string {
	return result.handoff
}

// SegmentContinuationReference 非空说明交接已登记、段那一半还欠着。
//
// 它只在段登记册故障时给出。拒收与待确认立不起段是正当结果不是欠账——那里留引用会让调用方
// 反复重试一件本就不该发生的事。
func (result RegisterTransportHandoverResult) SegmentContinuationReference() string {
	return result.segment
}

// SegmentEntryRefusal 非空说明交接（或更正）已登记、段那一半被领域正当拒绝——首登进段答`段已关闭`或`对象此后已有更晚的控制事实`，
// 更正重派生答`无可替代的参与`或`更正后的起点晚于继承的终点`，前版没转出控制的更正成`已交接`改走进段时另答进段那几格
// 与`对象此后已有更晚的控制事实`。它与 SegmentContinuationReference 不会同时非空：一个说这一半不会因重试而变，一个说
// 等登记册恢复重试。
func (result RegisterTransportHandoverResult) SegmentEntryRefusal() SegmentEntryRefusal {
	return result.segmentRefusal
}

type RegisterTransportHandoverDeps struct {
	Handovers ports.TransportHandoverRegistry
	// Segments 可缺席：没有段登记册时交接照登不误。派生一侧缺席不该让来源保全停摆。
	Segments   ports.ActualFulfillmentSegmentRegistry
	Downstream ports.TransportHandoverRegistrationHandoff
	Clock      ports.Clock
	// Judgments 让段首登后同笔铸实际承运商判断的首版（票 tf-segment-lifecycle-closure/02）。可缺席，
	// 判据与形状同 RegisterOffsitePickupDeps.Judgments。
	Judgments ports.ActualCarrierJudgmentRegistry
	// ParticipationEnds 让`已交接`落库后同事务结束该对象在前一段的参与（票 06 裁决 (i)）。**生产装配必须交入**
	// ——结束参与是 UC-TF-005 步骤 7 本身。缺席时不 panic、不落地：与 End 失败同格，`已交接`整笔不落
	// （ErrParticipationEndsNotWired）；装配点有没有交入由真库装配测试钉。
	ParticipationEnds ParticipationEnder
	// ManualEntries 记人工登记那一版是谁照哪份原件录的，与交接同笔。只有设备口的装配可以不交；人工登记到了没交它的装配，
	// 整笔不落（ErrManualEntryLedgerNotWired）。
	ManualEntries ports.ManualControlFactLedger
}

type RegisterTransportHandoverHandler struct {
	deps RegisterTransportHandoverDeps
}

func NewRegisterTransportHandoverHandler(deps RegisterTransportHandoverDeps) *RegisterTransportHandoverHandler {
	return &RegisterTransportHandoverHandler{deps: deps}
}

// Register 是 RegisterWithGateReading 不带读数的那一种，供不必问关务的调用方：不是`已交接`的交接没有读数，`已交接`而没
// 声明交出节点的读数不问关务就定得出（domain.TransportHandover.UnaskedGateReading），与组合根问来的那一份逐字相同。
// 声明了交出节点的`已交接`要问关务，走这里就是接线错误，上抛 ErrHandoverGateReadingMisplaced——这一口给不出一份错的读数。
func (handler *RegisterTransportHandoverHandler) Register(
	ctx context.Context,
	command RegisterTransportHandoverCommand,
) (RegisterTransportHandoverResult, error) {
	return handler.RegisterWithGateReading(ctx, command, domain.HandoverGateReading{})
}

// RegisterWithGateReading 首登一个交接判断版本：受理（三裁决各格完备性由 FormTransportHandover
// 把门）→ 幂等按（租户+对象+范围+版本）分重放/冲突 → 带上交出门禁读数 → 原子提交 → 一份意图交下游
// （NO 控制转移与 NR 重判自分）。
//
// reading 是组合根在写事务之前用 HandoverGateReader 问好的交出门禁读数，只属`已交接`（ADR-0213 决定四）。重放与冲突
// 用不上它——在册那一版早已带着首登时问来的读数，同身份再到只比内容，不另记一份；读数是判断，不进摘要。
func (handler *RegisterTransportHandoverHandler) RegisterWithGateReading(
	ctx context.Context,
	command RegisterTransportHandoverCommand,
	reading domain.HandoverGateReading,
) (RegisterTransportHandoverResult, error) {
	manual, paired := manualEntryOf(command.EnteredBy, command.Original)
	if !paired {
		return RegisterTransportHandoverResult{outcome: HandoverNotAccepted}, nil
	}
	if manual && handler.deps.ManualEntries == nil {
		return RegisterTransportHandoverResult{}, fmt.Errorf("register transport handover: %w", ErrManualEntryLedgerNotWired)
	}
	handover, err := handoverFrom(command)
	if err != nil {
		return RegisterTransportHandoverResult{outcome: HandoverNotAccepted}, nil
	}
	declaration, err := segmentDeclarationOf(command)
	if err != nil {
		return RegisterTransportHandoverResult{outcome: HandoverNotAccepted}, nil
	}

	key := handoverRecordKey(command.TenantID, handover)
	digest, err := registrationDigest(command, handover)
	if err != nil {
		return RegisterTransportHandoverResult{}, err
	}
	existing, found, err := handler.deps.Handovers.FindByKey(ctx, key)
	if err != nil {
		return handoverRegistryUndecided(command.Object), nil
	}
	if found {
		return handler.answerOccupiedKey(ctx, existing, digest, unversionedHandoverDigest(command)), nil
	}
	if handover, err = withGateReading(handover, reading); err != nil {
		return RegisterTransportHandoverResult{}, err
	}

	result, err := handler.commit(ctx, ports.TransportHandoverRecord{
		Key:                key,
		ContentDigest:      digest,
		Handover:           handover,
		RecordedAt:         handler.deps.Clock.Now(),
		SegmentDeclaration: declaration,
	}, unversionedHandoverDigest(command), HandoverRegistered)
	if err != nil || result.outcome != HandoverRegistered {
		return result, err
	}
	if manual {
		if err := handler.deps.ManualEntries.RecordManualHandover(ctx, key, ports.ManualControlFactEntry{
			EnteredBy: strings.TrimSpace(command.EnteredBy), Original: strings.TrimSpace(command.Original), EnteredAt: result.record.RecordedAt,
		}); err != nil {
			// 交接落了而留痕没落：上抛让装配点整笔回滚——不留一版看不出是人录的交接。
			return RegisterTransportHandoverResult{}, fmt.Errorf("register transport handover: %w", err)
		}
	}
	var entry segmentEntry
	if result.participationEnd, entry, err = handler.handOverIntoSegment(ctx, declaration, handover); err != nil {
		return RegisterTransportHandoverResult{}, err
	}
	result.segment, result.segmentRefusal = entry.continuation, entry.refusal
	return result, nil
}

// handOverIntoSegment 是一版`已交接`作为对象的又一次交接落库之后的段那一半：先结束对象此刻在场的参与，再进这一版声明的
// 段。首登与「前版没转出控制、更正成`已交接`」的更正走的都是它（ADR-0307 决定一）——那一版更正就是对象的这一次交接，
// 结果与首登即为`已交接`逐格相同，所以两处共用一道，不各写一份。
//
// 对象的参与链上已有晚于这一版业务时间的入场或离场时一笔不写，答 LATER_CONTROL_FACTS（见 laterControlFacts）。
//
// 先结束、再进段：结束那一半按对象找「此刻在场的段」，若先进了新段，它会找到两条而响亮报错。顺序就是这条规则的一部分。
// 拒收与待确认什么也不做。
func (handler *RegisterTransportHandoverHandler) handOverIntoSegment(
	ctx context.Context,
	declaration ports.HandoverSegmentDeclaration,
	handover domain.TransportHandover,
) (ParticipationEndOutcome, segmentEntry, error) {
	// 首登与更正共用这一问（ADR-0307 越权风险点 2、票 183）：首登的业务时间早于对象此刻那条参与的起点时（离线补登、信封晚到），
	// 结束那一步答未受理、进段照走，对象两段同时在场，此后每次交接都在结束参与那一步响亮失败。交接事实已落库，这里只是
	// 不动段——不拒登，免得离线补登丢掉一次真实发生过的交接。登记册读不动（欠账）时不在这里替下一步作答：结束参与那一步读同一份册，
	// 读不动它会响亮失败、整笔不落，与此前一致。拒收与待确认不进段，不问。
	if handover.TransfersControl() && handler.deps.Segments != nil {
		if later := laterControlFacts(ctx, handler.deps.Segments, handover.TenantID(), handover.Object(), handover.JudgedAt()); later.refusal != SegmentEntryRefusalNone {
			// 只认拒绝格：laterControlFacts 读册失败时给的欠账（续办引用）故意不在这里作答，交给下面结束参与那一步响亮失败；
			// 改回 != segmentEntry{} 就会让登记册整体读不动时首登答欠账、整笔落下半成品。
			return ParticipationEndOutcomeInvalid, later, nil
		}
	}
	ended, err := handler.endPreviousParticipation(ctx, handover)
	if err != nil {
		return ParticipationEndOutcomeInvalid, segmentEntry{}, err
	}
	return ended, handler.establishSegment(ctx, declaration, handover), nil
}

// endPreviousParticipation 在`已交接`落库后同事务结束该对象在前一段的参与（CONTEXT 生命周期「实际履约段与履约参与关系」一节「下一次权威
// 交接」，票 06 裁决 (i)）。
//
// 只有转出控制的裁决走到这里：拒收与待确认没有让控制移入接收方，前段的参与照常在场——所以 ParticipationEnds
// 缺席也只在这道门之后才成为失败，拒收与待确认照登。命令不带段也不带下一段——前段由结束参与那条编排按对象找；
// 新段由本编排自己的 establishSegment 进（进段的拒绝格与欠账也在那边答），不让两条路各进一次。失败则整笔不落，
// 理由同交付那一侧。键取这一版交接自己的：结束参与那条编排按键读回它作终点依据，更正落下的新版本与首登一样读得回。
func (handler *RegisterTransportHandoverHandler) endPreviousParticipation(
	ctx context.Context,
	handover domain.TransportHandover,
) (ParticipationEndOutcome, error) {
	if !handover.TransfersControl() {
		return ParticipationEndOutcomeInvalid, nil
	}
	if handler.deps.ParticipationEnds == nil {
		return ParticipationEndOutcomeInvalid, fmt.Errorf("end participation on handover: %w", ErrParticipationEndsNotWired)
	}
	ended, err := handler.deps.ParticipationEnds.End(ctx, EndFulfillmentParticipationCommand{
		TenantID: handover.TenantID(),
		Object:   handover.Object().String(),
		Source:   ParticipationEndedByNextHandover,
		Scope:    handover.Scope().String(),
		Version:  handover.Version().String(),
	})
	if err != nil {
		return ParticipationEndOutcomeInvalid, fmt.Errorf("end participation on handover: %w", err)
	}
	if ended.Outcome() == ParticipationEndUndecided {
		return ParticipationEndOutcomeInvalid, fmt.Errorf("end participation on handover: %w: %s", ErrParticipationEndUnsettled, ended.ContinuationReference())
	}
	return ended.Outcome(), nil
}

// establishSegment 让这次交接的对象进入实际履约段（CONTEXT 生命周期「实际履约段与履约参与关系」一节「有效收寄或权威交接确认首个载运对象进入共同运输控制范围 → 实际履约段成立」与「后续兼容载运对象取得同一运输控制 → 分别加入实际履约段」）。
//
// 本编排只提供交接那一侧的两道领域门：三裁决里只有`已交接`转出控制，拒收与待确认在
// ParticipationBasis 上就被挡住，这里不重判一遍。其余判断（要不要进段、段是否已成立、
// 失败算不算欠账）与收寄那一侧逐字相同，收在 enterFulfillmentSegment 里。段取登记方随那一版声明、与它一起留存的那一份：
// 首登取命令里的，更正取从前版承继来的（ADR-0307 决定二）。
func (handler *RegisterTransportHandoverHandler) establishSegment(
	ctx context.Context,
	declaration ports.HandoverSegmentDeclaration,
	handover domain.TransportHandover,
) segmentEntry {
	return enterFulfillmentSegment(
		ctx, handler.deps.Segments, handler.deps.Judgments, handler.deps.Clock,
		handover.TenantID(), declaration.Segment, declaration.PlannedSegment,
		segmentEntryDoors{
			object:        handover.Object(),
			serviceAction: declaration.ServiceAction,
			establish: func(
				segment domain.FulfillmentSegmentReference,
				planned domain.PlannedSegmentReference,
			) (domain.ActualFulfillmentSegment, error) {
				return domain.EstablishSegmentWithHandover(segment, handover, planned)
			},
			join: func(
				existing domain.ActualFulfillmentSegment,
				planned domain.PlannedSegmentReference,
			) (domain.ActualFulfillmentSegment, error) {
				return existing.JoinWithHandover(handover, planned)
			},
		},
	)
}

// Correct 是 CorrectWithGateReading 不带读数的那一种，口径同 Register：更正成`已交接`而前版没声明交出节点时读数不问关务
// 就定得出；要问关务的走这里是接线错误。
func (handler *RegisterTransportHandoverHandler) Correct(
	ctx context.Context,
	command CorrectTransportHandoverCommand,
) (RegisterTransportHandoverResult, error) {
	return handler.CorrectWithGateReading(ctx, command, domain.HandoverGateReading{})
}

// CorrectWithGateReading 对已登记的判断落更正版本：读回前版 → 领域 Correct（新版回指前身、完备性
// 同首次裁决、同版本号拒）→ 带上交出门禁读数 → 以新版本键登记（段声明照前版承继）→ 意图重新交付下游 → 同事务做段那一半
// （correctionSegmentHalf）。凭前版入场的参与在段上重派生（ADR-0112 决定二）：仍`已交接`的更正形成替代参与版本，被更正为
// 拒收或待确认的形成失效参与版本（决定四）。前版没转出控制、本版`已交接`而无可重派生的，这一版就是对象的这一次交接，
// 改走进段（ADR-0307 决定一）。段那一半的拒绝与欠账不翻更正，答法与首登进段同一格；只有结束前段参与那一步失败整笔不落，
// 理由同首登。
//
// 更正成`已交接`的那一版带自己的读数，不承继前版的：前版可能是待确认、根本没有读数；前版是`已交接`时意图与时点相同，
// 关务三源没变就答同一份判断（ADR-0206 决定六按内容派生标识），变了就该记下变了的那一份。reading 由组合根在写事务之前
// 用 HandoverGateReader.ReadCorrection 问好。
func (handler *RegisterTransportHandoverHandler) CorrectWithGateReading(
	ctx context.Context,
	command CorrectTransportHandoverCommand,
	reading domain.HandoverGateReading,
) (RegisterTransportHandoverResult, error) {
	predecessorKey, err := correctionKey(command)
	if err != nil {
		return RegisterTransportHandoverResult{outcome: HandoverNotAccepted}, nil
	}
	existing, found, err := handler.deps.Handovers.FindByKey(ctx, predecessorKey)
	if err != nil {
		return handoverRegistryUndecided(command.Object), nil
	}
	if !found {
		// 没有可更正的判断：更正不出无中生有的交接。
		return RegisterTransportHandoverResult{outcome: HandoverNotAccepted}, nil
	}

	correction, err := correctionFrom(command)
	if err != nil {
		return RegisterTransportHandoverResult{outcome: HandoverNotAccepted}, nil
	}
	corrected, err := existing.Handover.Correct(correction)
	if err != nil {
		return RegisterTransportHandoverResult{outcome: HandoverNotAccepted}, nil
	}
	correctionDigest, err := correctionDigestOf(command)
	if err != nil {
		return RegisterTransportHandoverResult{}, err
	}
	key := handoverRecordKey(command.TenantID, corrected)
	unversioned := unversionedHandoverCorrectionDigest(command)
	successor, hasSuccessor, err := handler.deps.Handovers.FindSuccessor(ctx, predecessorKey)
	if err != nil {
		return handoverRegistryUndecided(command.Object), nil
	}
	if hasSuccessor {
		// 链线性，一版最多被更正一次（票 tf-face-algebra/07）：前版已有后继，这一份要么是那次更正的重放（新版本号换了
		// 也是——新版本不进摘要），要么是同一前版上的另一份更正，不再分一枝。要改请对链尾提更正。
		return handler.answerOccupiedKey(ctx, successor, correctionDigest, unversioned), nil
	}
	occupant, occupied, err := handler.deps.Handovers.FindByKey(ctx, key)
	if err != nil {
		return handoverRegistryUndecided(command.Object), nil
	}
	if occupied {
		// 新版本键上已有一版：是这次更正的重放，还是同键异内容（换了证据、改了判、换了前版，或撞上一份首登的版本号）。
		// 跨口撞键时两份摘要的 face 不同，自然落进冲突格。
		return handler.answerOccupiedKey(ctx, occupant, correctionDigest, unversioned), nil
	}
	if corrected, err = withGateReading(corrected, reading); err != nil {
		return RegisterTransportHandoverResult{}, err
	}

	result, err := handler.commit(ctx, ports.TransportHandoverRecord{
		Key:                key,
		ContentDigest:      correctionDigest,
		Handover:           corrected,
		RecordedAt:         handler.deps.Clock.Now(),
		SegmentDeclaration: existing.SegmentDeclaration,
	}, unversioned, HandoverCorrected)
	if err != nil || result.outcome != HandoverCorrected {
		// 并发落败读回赢家、或登记未决：段那一半由真把版本落下去的那一方做。
		return result, err
	}
	var entry segmentEntry
	if result.participationEnd, entry, err = handler.correctionSegmentHalf(ctx, existing, corrected); err != nil {
		return RegisterTransportHandoverResult{}, err
	}
	result.segment, result.segmentRefusal = entry.continuation, entry.refusal
	return result, nil
}

// rederiveParticipation 让更正后的交接在段上替代该对象凭前版入场的参与（ADR-0112 决定一至四）。
//
// 本编排只提供交接那一侧的领域门：仍`已交接`的更正替代，撤回控制的更正在那道门上答失效格。段在哪、
// 失败算不算欠账、哪几格答出去，与收寄那一侧逐字相同，收在 rederiveFulfillmentParticipation 里。
func (handler *RegisterTransportHandoverHandler) rederiveParticipation(
	ctx context.Context,
	tenant domain.TenantID,
	corrected domain.TransportHandover,
) segmentEntry {
	return rederiveFulfillmentParticipation(
		ctx, handler.deps.Segments, handler.deps.Clock, tenant, corrected.Object(),
		func(segment domain.ActualFulfillmentSegment) (domain.ActualFulfillmentSegment, error) {
			return segment.RederiveParticipationWithHandover(corrected)
		},
	)
}

// commit 提交记录并交发布意图；并发下另一方先提交时读回赢家，按赢家的已存摘要分重放与冲突。unversioned 是本次命令按
// 无版本那一版算出的摘要，赢家是 TFC-1 之前入库的行时与它比。
func (handler *RegisterTransportHandoverHandler) commit(
	ctx context.Context,
	record ports.TransportHandoverRecord,
	unversioned string,
	outcome HandoverRegistrationOutcome,
) (RegisterTransportHandoverResult, error) {
	saved, err := handler.deps.Handovers.Save(ctx, record)
	if err != nil {
		return handoverRegistryUndecided(record.Key.Object.String()), nil
	}
	switch saved {
	case ports.HandoverSaved:
		result := RegisterTransportHandoverResult{outcome: outcome, record: record, hasRecord: true}
		result.handoff = handler.handOff(ctx, record)
		return result, nil
	case ports.HandoverAlreadyRegistered:
		winner, found, err := handler.findWinner(ctx, record)
		if err != nil || !found {
			return handoverRegistryUndecided(record.Key.Object.String()), nil
		}
		return handler.answerOccupiedKey(ctx, winner, record.ContentDigest, unversioned), nil
	default:
		return RegisterTransportHandoverResult{}, fmt.Errorf("%w: %d", ErrUnexpectedHandoverSave, saved)
	}
}

// findWinner 读回让 Save 答`已登记`的那一版。撞的可能是主键，也可能是更正记录撞上「一版最多被更正一次」的部分唯一索引
// ——那时按本次新键读是空的，先到的是同一前版的另一个后继。
func (handler *RegisterTransportHandoverHandler) findWinner(
	ctx context.Context,
	record ports.TransportHandoverRecord,
) (ports.TransportHandoverRecord, bool, error) {
	winner, found, err := handler.deps.Handovers.FindByKey(ctx, record.Key)
	if err != nil || found {
		return winner, found, err
	}
	predecessor, corrects := record.Handover.Corrects()
	if !corrects {
		return ports.TransportHandoverRecord{}, false, nil
	}
	predecessorKey := record.Key
	predecessorKey.Version = predecessor
	return handler.deps.Handovers.FindSuccessor(ctx, predecessorKey)
}

// answerOccupiedKey 按在册那一版的已存摘要给同键的这一份分格：同内容是重放，交回原版并重发同一份意图；异内容是冲突，
// 保留原判断（改判走更正换新版，不按最后到达顶替）；认不出的形状此刻判断不了，答登记册未决。
func (handler *RegisterTransportHandoverHandler) answerOccupiedKey(
	ctx context.Context,
	occupant ports.TransportHandoverRecord,
	digest string,
	unversioned string,
) RegisterTransportHandoverResult {
	switch domain.CompareStoredHandoverDigest(occupant.ContentDigest, digest, unversioned) {
	case domain.SamePayload:
		return handler.existingResult(ctx, occupant)
	case domain.DifferentPayload:
		return RegisterTransportHandoverResult{outcome: HandoverRegistrationConflict}
	default:
		return handoverRegistryUndecided(occupant.Key.Object.String())
	}
}

// RecordedHandoverGateReading 答这条首登命令是不是在册那一版的同内容重放；是则交回在册那一版首登时问来的读数。
//
// 组合根在问读数之前先问它，理由同 RecordMovementFactHandler.RecordedDepartureReading：重放终归回显首次读数，重问关务
// 只是多做一笔判断，离线队列重投时还拖长每一次。查不了册、不在册、不是`已交接`、内容不同或受理不了都答 false：照常
// 问读数，答复仍由 RegisterWithGateReading 在写事务里按在册那一版定。
func (handler *RegisterTransportHandoverHandler) RecordedHandoverGateReading(
	ctx context.Context,
	command RegisterTransportHandoverCommand,
) (domain.HandoverGateReading, bool) {
	handover, err := handoverFrom(command)
	if err != nil || !handover.TransfersControl() {
		return domain.HandoverGateReading{}, false
	}
	digest, err := registrationDigest(command, handover)
	if err != nil {
		return domain.HandoverGateReading{}, false
	}
	existing, found, err := handler.deps.Handovers.FindByKey(ctx, handoverRecordKey(command.TenantID, handover))
	if err != nil || !found {
		return domain.HandoverGateReading{}, false
	}
	return recordedGateReading(existing, digest, unversionedHandoverDigest(command))
}

// RecordedCorrectionGateReading 是 RecordedHandoverGateReading 的更正口：前版已有的后继、或新版本键上已在册的那一版是这条
// 更正的同内容重放时，交回它落册时问来的读数。认法与 CorrectWithGateReading 的占位那两支同序：先看前版的后继，再看新键。
func (handler *RegisterTransportHandoverHandler) RecordedCorrectionGateReading(
	ctx context.Context,
	command CorrectTransportHandoverCommand,
) (domain.HandoverGateReading, bool) {
	if command.Verdict != domain.ObjectHandedOver {
		return domain.HandoverGateReading{}, false
	}
	predecessorKey, err := correctionKey(command)
	if err != nil {
		return domain.HandoverGateReading{}, false
	}
	digest, err := correctionDigestOf(command)
	if err != nil {
		return domain.HandoverGateReading{}, false
	}
	unversioned := unversionedHandoverCorrectionDigest(command)
	successor, hasSuccessor, err := handler.deps.Handovers.FindSuccessor(ctx, predecessorKey)
	if err != nil {
		return domain.HandoverGateReading{}, false
	}
	if hasSuccessor {
		return recordedGateReading(successor, digest, unversioned)
	}
	newKey := predecessorKey
	if newKey.Version, err = domain.NewHandoverResultVersion(command.NewVersion); err != nil {
		return domain.HandoverGateReading{}, false
	}
	occupant, occupied, err := handler.deps.Handovers.FindByKey(ctx, newKey)
	if err != nil || !occupied {
		return domain.HandoverGateReading{}, false
	}
	return recordedGateReading(occupant, digest, unversioned)
}

func recordedGateReading(
	record ports.TransportHandoverRecord,
	digest string,
	unversioned string,
) (domain.HandoverGateReading, bool) {
	if domain.CompareStoredHandoverDigest(record.ContentDigest, digest, unversioned) != domain.SamePayload {
		return domain.HandoverGateReading{}, false
	}
	return record.Handover.GateReading()
}

// withGateReading 给将要落册的那一版带上交出门禁读数。不是`已交接`的不带；`已交接`而没交读数时，只在不问关务就定得出
// 的那一种由领域补上，要问关务却没问是接线错误——补一格未决会把漏接的门禁演成一串看似正常的读数。
//
// 更正在写事务之前读不动前版时交来的是「交接登记册读不动」：那一格只说当时不知道该问哪一份意图。写事务里前版读得动、
// 这一版又不问关务就定得出时，就没有什么读不动的了，落定得出的那一份——否则一格确定的未决会被记成看似暂时故障的读不动，
// 首登与更正对同一种声明也给出两样读数。前版声明了交出节点时那一格照留：该问的意图确实没问成。
func withGateReading(
	handover domain.TransportHandover,
	reading domain.HandoverGateReading,
) (domain.TransportHandover, error) {
	given := reading.Answer() != domain.GateAnswerInvalid
	if !handover.TransfersControl() {
		if given {
			return domain.TransportHandover{}, fmt.Errorf("%w: a %s handover carries no gate reading",
				domain.ErrHandoverGateReadingMisplaced, handover.Verdict())
		}
		return handover, nil
	}
	unasked, determined := handover.UnaskedGateReading()
	if stop, stopped := reading.Stop(); stopped && stop == domain.HandoverGateRegistryUnavailable && determined {
		reading = unasked
	}
	if !given {
		if !determined {
			return domain.TransportHandover{}, fmt.Errorf("%w: the releasing node is declared but customs was not asked",
				domain.ErrHandoverGateReadingMisplaced)
		}
		reading = unasked
	}
	return handover.WithGateReading(reading)
}

func handoverRecordKey(tenant domain.TenantID, handover domain.TransportHandover) ports.TransportHandoverKey {
	return ports.TransportHandoverKey{
		TenantID: tenant,
		Object:   handover.Object(),
		Scope:    handover.Scope(),
		Version:  handover.Version(),
	}
}

// registrationDigest 是首登口的内容摘要；登记编排与写事务之前认重放的那一问取同一份。
func registrationDigest(command RegisterTransportHandoverCommand, handover domain.TransportHandover) (string, error) {
	_, digest, err := domain.CanonicalizeHandoverPayload(
		command.Verdict,
		command.ReleasedBy,
		command.ReceivedBy,
		command.ReleasingEvidence,
		command.ReceivingEvidence,
		command.Rule,
		command.Basis,
		command.JudgedAt,
		handover.Nodes(),
	)
	return digest, err
}

// correctionDigestOf 是更正口的内容摘要，取用方同 registrationDigest。
func correctionDigestOf(command CorrectTransportHandoverCommand) (string, error) {
	_, digest, err := domain.CanonicalizeHandoverCorrectionPayload(
		command.Verdict,
		command.PredecessorVersion,
		command.ReleasingEvidence,
		command.ReceivingEvidence,
		command.Rule,
		command.Basis,
		command.CorrectedAt,
	)
	return digest, err
}

func handoverFrom(command RegisterTransportHandoverCommand) (domain.TransportHandover, error) {
	spec := domain.TransportHandoverSpec{
		TenantID: command.TenantID,
		Verdict:  command.Verdict,
		JudgedAt: command.JudgedAt,
	}
	var err error
	if spec.Object, err = domain.NewCarriedObjectReference(command.Object); err != nil {
		return domain.TransportHandover{}, err
	}
	if spec.Scope, err = domain.NewHandoverScopeReference(command.Scope); err != nil {
		return domain.TransportHandover{}, err
	}
	if spec.ReleasedBy, err = domain.NewHandoverPartyReference(command.ReleasedBy); err != nil {
		return domain.TransportHandover{}, err
	}
	if spec.ReceivedBy, err = domain.NewHandoverPartyReference(command.ReceivedBy); err != nil {
		return domain.TransportHandover{}, err
	}
	if spec.Version, err = domain.NewHandoverResultVersion(command.Version); err != nil {
		return domain.TransportHandover{}, err
	}
	if strings.TrimSpace(command.ReleasingEvidence) != "" {
		if spec.ReleasingEvidence, err = domain.NewHandoverEvidenceReference(command.ReleasingEvidence); err != nil {
			return domain.TransportHandover{}, err
		}
	}
	if strings.TrimSpace(command.ReceivingEvidence) != "" {
		if spec.ReceivingEvidence, err = domain.NewHandoverEvidenceReference(command.ReceivingEvidence); err != nil {
			return domain.TransportHandover{}, err
		}
	}
	if strings.TrimSpace(command.Rule) != "" {
		if spec.Rule, err = domain.NewHandoverRuleReference(command.Rule); err != nil {
			return domain.TransportHandover{}, err
		}
	}
	if strings.TrimSpace(command.Basis) != "" {
		if spec.Basis, err = domain.NewHandoverBasisReference(command.Basis); err != nil {
			return domain.TransportHandover{}, err
		}
	}
	for _, declared := range []struct {
		raw  string
		node *domain.NetworkNodeReference
	}{
		{command.ReleasingNode, &spec.Nodes.Releasing},
		{command.ReceivingNode, &spec.Nodes.Receiving},
		{command.OnwardNode, &spec.Nodes.Onward},
	} {
		if strings.TrimSpace(declared.raw) == "" {
			continue
		}
		if *declared.node, err = domain.NewNetworkNodeReference(declared.raw); err != nil {
			return domain.TransportHandover{}, err
		}
	}
	return domain.FormTransportHandover(spec)
}

// segmentDeclarationOf 取首登命令里的段声明三格原样留存（ADR-0307 决定二）。空白读作没有声明，与进段那道门的缺席判据
// 同一条；带 NUL 的串库面存不下，答未受理而不是落册时报登记册未决——与节点声明存不下同一个答法（ADR-0213）。其余怎么
// 坏都原样存：段号立不起来、服务动作词不在封闭集合里，由进段那道门在进段那一刻作答，首登与更正带对象进段时答得一样。
func segmentDeclarationOf(command RegisterTransportHandoverCommand) (ports.HandoverSegmentDeclaration, error) {
	declaration := ports.HandoverSegmentDeclaration{}
	for _, declared := range []struct {
		raw  string
		kept *string
	}{
		{command.Segment, &declaration.Segment},
		{command.PlannedSegment, &declaration.PlannedSegment},
		{command.SegmentServiceAction, &declaration.ServiceAction},
	} {
		if strings.TrimSpace(declared.raw) == "" {
			continue
		}
		if strings.IndexByte(declared.raw, 0) >= 0 {
			return ports.HandoverSegmentDeclaration{}, domain.ErrValueContainsNUL
		}
		*declared.kept = declared.raw
	}
	return declaration, nil
}

func correctionKey(command CorrectTransportHandoverCommand) (ports.TransportHandoverKey, error) {
	if strings.TrimSpace(command.TenantID.String()) == "" {
		return ports.TransportHandoverKey{}, errors.New("blank tenant")
	}
	object, err := domain.NewCarriedObjectReference(command.Object)
	if err != nil {
		return ports.TransportHandoverKey{}, err
	}
	scope, err := domain.NewHandoverScopeReference(command.Scope)
	if err != nil {
		return ports.TransportHandoverKey{}, err
	}
	version, err := domain.NewHandoverResultVersion(command.PredecessorVersion)
	if err != nil {
		return ports.TransportHandoverKey{}, err
	}
	return ports.TransportHandoverKey{TenantID: command.TenantID, Object: object, Scope: scope, Version: version}, nil
}

func correctionFrom(command CorrectTransportHandoverCommand) (domain.HandoverCorrection, error) {
	correction := domain.HandoverCorrection{
		Verdict:     command.Verdict,
		CorrectedAt: command.CorrectedAt,
	}
	var err error
	if correction.Version, err = domain.NewHandoverResultVersion(command.NewVersion); err != nil {
		return domain.HandoverCorrection{}, err
	}
	if strings.TrimSpace(command.ReleasingEvidence) != "" {
		if correction.ReleasingEvidence, err = domain.NewHandoverEvidenceReference(command.ReleasingEvidence); err != nil {
			return domain.HandoverCorrection{}, err
		}
	}
	if strings.TrimSpace(command.ReceivingEvidence) != "" {
		if correction.ReceivingEvidence, err = domain.NewHandoverEvidenceReference(command.ReceivingEvidence); err != nil {
			return domain.HandoverCorrection{}, err
		}
	}
	if strings.TrimSpace(command.Rule) != "" {
		if correction.Rule, err = domain.NewHandoverRuleReference(command.Rule); err != nil {
			return domain.HandoverCorrection{}, err
		}
	}
	if strings.TrimSpace(command.Basis) != "" {
		if correction.Basis, err = domain.NewHandoverBasisReference(command.Basis); err != nil {
			return domain.HandoverCorrection{}, err
		}
	}
	return correction, nil
}

func handoverRegistryUndecided(object string) RegisterTransportHandoverResult {
	return RegisterTransportHandoverResult{
		outcome:      HandoverUndecided,
		reason:       HandoverRegistryUnavailable,
		continuation: handoverRegistrationContinuation("HANDOVER_REGISTRY_UNAVAILABLE", object),
	}
}

// existingResult 按已有登记作答并重发同一份意图。
func (handler *RegisterTransportHandoverHandler) existingResult(
	ctx context.Context,
	record ports.TransportHandoverRecord,
) RegisterTransportHandoverResult {
	return RegisterTransportHandoverResult{
		outcome:   HandoverExistingVersion,
		record:    record,
		hasRecord: true,
		handoff:   handler.handOff(ctx, record),
	}
}

// handOff 交一份意图，消费方自分（NO 控制转移只认已交接的 TransferOutBasis，NR 以
// 交接证据触发重判）。投递失败不翻结果，重放重发同一份。
func (handler *RegisterTransportHandoverHandler) handOff(
	ctx context.Context,
	record ports.TransportHandoverRecord,
) string {
	if err := handler.deps.Downstream.HandOffTransportHandover(ctx, ports.TransportHandoverRegistrationIntent{Record: record}); err == nil {
		return ""
	}
	return handoverRegistrationContinuation("TRANSPORT_HANDOVER_HANDOFF", record.Key.TenantID.String(), record.Key.Object.String())
}

func handoverRegistrationContinuation(parts ...string) string {
	digest := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return "CONT-" + hex.EncodeToString(digest[:8])
}
