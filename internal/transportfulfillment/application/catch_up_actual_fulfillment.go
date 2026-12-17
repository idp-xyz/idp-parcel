package application

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 实际履约补形成与实际履约未形成册（ADR-0231 决定一、二、五、六）。
//
// 自动形成随交接与交付信封判（ADR-0218），判的是派发处理那封信的那一刻：段那时采没采用委托，委托那一版协议那时怎么答。采用晚于那一刻、
// 或委托此后换了版，那一刻答的「不形成」就没有东西回头再问。补形成就是那个回头：采用成立、委托换版各在自己那一笔交一封门铃，派发进程
// 收到门铃，把那一段（换版时是采用了这份委托的各段）上已结束的参与逐件交回自动形成的同一个后半（formEnded）——同一个登记用例、同一个
// 旅程取法、同一个系统登记者。所以补形成与自动形成落在同一个身份上，已形成的答已存在，重投与重放都不多出一项。
//
// 不在采用或换版那一笔里内联（ADR-0207 决定七前半句不变）：发生项登记要回问 party-commercial，读不动时采用与换版不该跟着失败；门铃
// 跑在派发进程的 inbox 事务里，读不动整笔回滚、门铃重投。
//
// 只补以下一次权威交接或有效交付结束的参与：自动形成只对这两种终点形成，补了明确终止结束的，形不形成又随采用早晚而异，正是补形成要消掉的
// 那种不确定。

// CatchUpActualFulfillmentOutcome 是一封门铃的结果代数。
type CatchUpActualFulfillmentOutcome uint8

const (
	CatchUpActualFulfillmentOutcomeInvalid CatchUpActualFulfillmentOutcome = iota
	// CatchUpAnswered：各段上已结束的参与都交过一遍，逐件的答复在 Formations 里。
	CatchUpAnswered
	// CatchUpSegmentNotAdopted：门铃指名的段此刻没有采用连线。采用之后不解除的今天走不到；日后有了解除，那一段不再按委托补。
	CatchUpSegmentNotAdopted
	// CatchUpNotAccepted：本上下文自己交出的门铃键过不了自己的门，是缺陷。
	CatchUpNotAccepted
	// CatchUpUndecided：某一口此刻读不动，整笔回滚、门铃重投；停在哪一口在 UndecidedReason 里。
	CatchUpUndecided
)

func (outcome CatchUpActualFulfillmentOutcome) String() string {
	switch outcome {
	case CatchUpAnswered:
		return "CATCH_UP_ANSWERED"
	case CatchUpSegmentNotAdopted:
		return "SEGMENT_NOT_ADOPTED"
	case CatchUpNotAccepted:
		return "INPUT_NOT_ACCEPTED"
	case CatchUpUndecided:
		return "CATCH_UP_UNDECIDED"
	default:
		return ""
	}
}

// CatchUpActualFulfillmentOnAdoptionCommand 是采用门铃上的键：哪个租户的哪一段采用了委托。
type CatchUpActualFulfillmentOnAdoptionCommand struct {
	TenantID domain.TenantID
	Segment  string
}

// CatchUpActualFulfillmentOnRevisionCommand 是换版门铃上的键：哪个租户的哪一份委托换到了第几版。号只进运维读的那句话：补形成按委托此刻
// 的各次换版判，不按门铃上的号。
type CatchUpActualFulfillmentOnRevisionCommand struct {
	TenantID   domain.TenantID
	Commission string
	Revision   int
}

type CatchUpActualFulfillmentResult struct {
	outcome    CatchUpActualFulfillmentOutcome
	reason     ActualFulfillmentFormationUndecidedReason
	formations []FormActualFulfillmentResult
}

func (result CatchUpActualFulfillmentResult) Outcome() CatchUpActualFulfillmentOutcome {
	return result.outcome
}

// UndecidedReason 只在`未决`时非零：补形成自己停在哪一口，或某一件的形成停在哪一口。
func (result CatchUpActualFulfillmentResult) UndecidedReason() ActualFulfillmentFormationUndecidedReason {
	return result.reason
}

// Formations 交回逐件的答复，按段、再按对象的次序。
func (result CatchUpActualFulfillmentResult) Formations() []FormActualFulfillmentResult {
	return slices.Clone(result.formations)
}

// Disposition 把一封门铃的答复折成对信封的处置，判据同 FormActualFulfillmentResult.Disposition：逐件里有一件是缺陷（登记用例答出本路
// 不该见的一格），整封是缺陷、响亮失败；有一件要重投，整封重投（整笔回滚，已答的各件下一次再答一遍，同一身份落回同一项）；都入账才
// 入账。已记进册的数据缺陷那一件是入账（recordFormationDefect）。
func (result CatchUpActualFulfillmentResult) Disposition() ActualFulfillmentFormationDisposition {
	switch result.outcome {
	case CatchUpSegmentNotAdopted:
		return FormationSettled
	case CatchUpUndecided:
		return FormationRetry
	case CatchUpAnswered:
		disposition := FormationSettled
		for _, formed := range result.formations {
			switch formed.Disposition() {
			case FormationSettled:
			case FormationRetry:
				disposition = FormationRetry
			default:
				return FormationDefect
			}
		}
		return disposition
	default:
		return FormationDefect
	}
}

// CatchUpOnAdoption 跑采用门铃：受理键 → 复核那一段此刻仍采用着委托 → 对段上已结束的参与逐件补形成。
func (handler *FormActualFulfillmentOnParticipationEndHandler) CatchUpOnAdoption(
	ctx context.Context,
	command CatchUpActualFulfillmentOnAdoptionCommand,
) (CatchUpActualFulfillmentResult, error) {
	segment, err := domain.NewFulfillmentSegmentReference(command.Segment)
	if err != nil || strings.TrimSpace(command.TenantID.String()) == "" {
		return CatchUpActualFulfillmentResult{outcome: CatchUpNotAccepted}, nil
	}
	adoption, adopted, err := handler.deps.Adoptions.FindBySegment(ctx, ports.SegmentCommissionAdoptionKey{TenantID: command.TenantID, Segment: segment})
	if err != nil {
		return catchUpUndecided(FormationAdoptionRegistryUnavailable), nil
	}
	if !adopted {
		return CatchUpActualFulfillmentResult{outcome: CatchUpSegmentNotAdopted}, nil
	}
	result := CatchUpActualFulfillmentResult{outcome: CatchUpAnswered}
	if stop, err := handler.catchUpSegment(ctx, command.TenantID, adoption, &result); err != nil || stop != FormationUndecidedReasonNone {
		return catchUpStopped(stop, err)
	}
	return result, nil
}

// CatchUpOnRevision 跑换版门铃：受理键 → 此刻列出采用了这份委托的各段 → 逐段补形成。在门铃消费的这一刻才列：换版落下之后才采用这份委托
// 的段，由它自己的采用门铃补，那一封到时委托已经换了版。
func (handler *FormActualFulfillmentOnParticipationEndHandler) CatchUpOnRevision(
	ctx context.Context,
	command CatchUpActualFulfillmentOnRevisionCommand,
) (CatchUpActualFulfillmentResult, error) {
	commission, err := domain.NewTransportCommissionReference(command.Commission)
	if err != nil || strings.TrimSpace(command.TenantID.String()) == "" || command.Revision <= 1 {
		return CatchUpActualFulfillmentResult{outcome: CatchUpNotAccepted}, nil
	}
	adoptions, err := handler.deps.AdoptionsByCommission.ListByCommission(ctx, ports.TransportCommissionKey{TenantID: command.TenantID, Commission: commission})
	if err != nil {
		return catchUpUndecided(FormationAdoptionRegistryUnavailable), nil
	}
	result := CatchUpActualFulfillmentResult{outcome: CatchUpAnswered}
	for _, adoption := range adoptions {
		if stop, err := handler.catchUpSegment(ctx, command.TenantID, adoption, &result); err != nil || stop != FormationUndecidedReasonNone {
			return catchUpStopped(stop, err)
		}
		if result.Disposition() != FormationSettled {
			break
		}
	}
	return result, nil
}

// catchUpSegment 对一段上已结束的参与逐件交 formEnded，答复追加进 result。哪一件不入账（未决或缺陷）就停在那一件：整封会回滚重投或
// 响亮失败，往下问只是白问。
//
// formEnded 上抛的错误里，只有数据层面、逐件的确定性错误（formationDefectOf 认得的那几种）记进实际履约未形成册、这一件入账，接着问
// 下一件（recordFormationDefect）：它们原样重来不会变，若让整封响亮失败，门铃烧完失败预算落 ABANDONED 之后，同一封里其余各件既不形成
// 也不进册——采用门铃尤甚，那些参与当初以「段没有采用连线」入账，本来就不在册上，一件的旅程平局就会让整段的补形成静默缺失。
// 其余错误（集外的值、形状错、册拒写）与登记用例答出本路不该见的一格，是本上下文自己的编程缺陷，照交接、交付两路一样整封响亮失败：
// 吞进册里，入账之后就再没人看见。
//
// 门铃指名的段读不回不逐段记：册的一行是一件参与，读不回的段说不出有哪几件，只能整封上抛（ADR-0231 越权风险点 16）。
func (handler *FormActualFulfillmentOnParticipationEndHandler) catchUpSegment(
	ctx context.Context,
	tenant domain.TenantID,
	adoption ports.SegmentCommissionAdoptionRecord,
	result *CatchUpActualFulfillmentResult,
) (ActualFulfillmentFormationUndecidedReason, error) {
	segmentRef := adoption.Key.Segment
	record, found, err := handler.deps.Segments.FindByKey(ctx, ports.FulfillmentSegmentKey{TenantID: tenant, Segment: segmentRef})
	if err != nil {
		return FormationSegmentRegistryUnavailable, nil
	}
	if !found {
		// 采用连线落册时段在册（迁移 0035 的外键），段又不删；读不回是库里的数据违约。
		return FormationUndecidedReasonNone, fmt.Errorf("catch up actual fulfillment: adopted segment %s is not registered", segmentRef)
	}
	for _, participation := range endedByHandoverOrDelivery(record.Segment) {
		formed, err := handler.formEnded(ctx, tenant, segmentRef, adoption, participation)
		if err != nil {
			defect, data := formationDefectOf(err)
			if !data {
				return FormationUndecidedReasonNone, err
			}
			formed, stop, err := handler.recordFormationDefect(ctx, tenant, segmentRef, adoption, participation, defect, err)
			if err != nil || stop != FormationUndecidedReasonNone {
				return stop, err
			}
			result.formations = append(result.formations, formed)
			continue
		}
		result.formations = append(result.formations, formed)
		if formed.Disposition() != FormationSettled {
			return formed.UndecidedReason(), nil
		}
	}
	return FormationUndecidedReasonNone, nil
}

// recordFormationDefect 把一件的数据缺陷记进实际履约未形成册（格 FORMATION_DEFECT，记下 defect），交回这一件入账的答复，连同完整的
// 错误，由消费门写进日志。先问一次「盖住」：缺陷若出在登记之后（发生项已落下），这一件其实已形成。号与问的那一版不记：这几种错误都在
// 登记用例答复之前上抛，答复里的委托条款与协议拿不到。
func (handler *FormActualFulfillmentOnParticipationEndHandler) recordFormationDefect(
	ctx context.Context,
	tenant domain.TenantID,
	segment domain.FulfillmentSegmentReference,
	adoption ports.SegmentCommissionAdoptionRecord,
	participation domain.FulfillmentParticipation,
	defect string,
	cause error,
) (FormActualFulfillmentResult, ActualFulfillmentFormationUndecidedReason, error) {
	_, _, endedAt, _ := participation.End()
	entry := ports.ActualFulfillmentUnformedEntry{
		Key:        ports.ActualFulfillmentUnformedKey{TenantID: tenant, Segment: segment, Object: participation.Object()},
		Commission: adoption.Adoption.Commission(),
		EndedAt:    endedAt,
		Reason:     ports.UnformedFormationDefect,
		Defect:     defect,
	}
	stop, err := handler.unlessCovered(ctx, tenant, segment, participation.Object(), func(now time.Time) error {
		return handler.deps.Unformed.RecordUnformed(ctx, entry, now)
	})
	if err != nil || stop != FormationUndecidedReasonNone {
		return FormActualFulfillmentResult{}, stop, err
	}
	return FormActualFulfillmentResult{
		outcome: FormationDefectRecorded,
		segment: segment.String(),
		object:  participation.Object().String(),
		defect:  cause,
	}, FormationUndecidedReasonNone, nil
}

// formationDefectOf 认 formEnded 上抛的错误是不是数据层面、逐件的确定性缺陷，是则交回记进册的那一格：类别码连同完整错误原文，不截
// ——Go 的错误把根因包在尾部。认得的都是库里两份记录之间的不一致，人能照着去查；本上下文自己写错了的不在此列，见 catchUpSegment。
func formationDefectOf(cause error) (string, bool) {
	var code string
	switch {
	case errors.Is(cause, domain.ErrAmbiguousJourney):
		code = "AMBIGUOUS_JOURNEY"
	case errors.Is(cause, ErrAdoptionWithoutCommission):
		code = "ADOPTION_WITHOUT_COMMISSION"
	case errors.Is(cause, ErrCommissionAgreementDrift):
		code = "COMMISSION_AGREEMENT_DRIFT"
	default:
		return "", false
	}
	return code + ": " + cause.Error(), true
}

// endedByHandoverOrDelivery 取一段上各对象的当前参与（替代链链尾、不是失效版本）里，以下一次权威交接或有效交付结束的那几条，按对象排序。
func endedByHandoverOrDelivery(segment domain.ActualFulfillmentSegment) []domain.FulfillmentParticipation {
	var ended []domain.FulfillmentParticipation
	for _, participation := range segment.Participations() {
		if participation.Superseded() || participation.Voided() {
			continue
		}
		kind, _, _, done := participation.End()
		if done && (kind == domain.EndedByNextHandover || kind == domain.EndedByEffectiveDelivery) {
			ended = append(ended, participation)
		}
	}
	slices.SortFunc(ended, func(left, right domain.FulfillmentParticipation) int {
		return strings.Compare(left.Object().String(), right.Object().String())
	})
	return ended
}

func catchUpUndecided(reason ActualFulfillmentFormationUndecidedReason) CatchUpActualFulfillmentResult {
	return CatchUpActualFulfillmentResult{outcome: CatchUpUndecided, reason: reason}
}

func catchUpStopped(reason ActualFulfillmentFormationUndecidedReason, err error) (CatchUpActualFulfillmentResult, error) {
	if err != nil {
		return CatchUpActualFulfillmentResult{}, err
	}
	return catchUpUndecided(reason), nil
}

// keepUnformedRegister 照一次入账的登记答复写实际履约未形成册（ADR-0231 决定六），交回未决停在哪一口（零值即写成了）。
//
//   - 形成、已存在、冲突（同一身份异内容、成员或范围已被计过）：有一项发生项盖住这件参与，册上若有它就了结为已形成，记下那一项。
//   - 未配置、协议未生效、已终止、缺采购上下文、不计费：先问一次「是不是已有一项仍有效的发生项盖住它」。委托换版之后，参与终点所凭的那
//     一版可能已不是当初形成它的那一版，那一版答的「不形成」说的不是这件参与没有成本——盖住了就照已形成了结。没盖住时不计费立或
//     改成不计费（第一次就这样答也立：结算按件判成本到没到齐，要分得出「协议说不收」与「还没算出来」），其余立或刷新为未形成。
//
// 问「盖住」先取发生项登记册的范围锁（FindCovering），再按身份读：同一段上并发的另一拍若正在形成同一件，后到者等它提交之后再判，
// 不会一笔记已形成、一笔记未形成。
func (handler *FormActualFulfillmentOnParticipationEndHandler) keepUnformedRegister(
	ctx context.Context,
	tenant domain.TenantID,
	segment domain.FulfillmentSegmentReference,
	adoption ports.SegmentCommissionAdoptionRecord,
	participation domain.FulfillmentParticipation,
	registered RegisterChargeOccurrenceResult,
) (ActualFulfillmentFormationUndecidedReason, error) {
	key := ports.ActualFulfillmentUnformedKey{TenantID: tenant, Segment: segment, Object: participation.Object()}
	now := handler.deps.Clock.Now().UTC()
	var reason ports.ActualFulfillmentUnformedReason
	if registered.Outcome() == ChargeOccurrenceExisting && registered.Detail() == OccurrenceInvalidatedByDecision {
		// 链头是运营决定失效的那一版：没有一项仍有效的发生项盖住它，不是已形成；运营已判过它不成立，也不是待补的缺口。
		record, present := registered.Record()
		if !present {
			return FormationUndecidedReasonNone, fmt.Errorf("keep actual fulfillment unformed: %s without the invalidated version", registered.Detail())
		}
		return unformedWrite(handler.deps.Unformed.SettleInvalidatedByDecision(ctx, key, record.Key, now))
	}
	switch registered.Outcome() {
	case ChargeOccurrenceRegistered, ChargeOccurrenceExisting, ChargeOccurrenceConflict:
		record, present := registered.Record()
		if !present {
			return FormationUndecidedReasonNone, fmt.Errorf("keep actual fulfillment unformed: %s without the occurrence it names", registered.Outcome())
		}
		return unformedWrite(handler.deps.Unformed.SettleFormed(ctx, key, record.Key, now))
	case ChargeOccurrenceNotConfigured:
		reason = ports.UnformedNotConfigured
	case ChargeOccurrenceAgreementNotEffective:
		reason = ports.UnformedAgreementNotEffective
	case ChargeOccurrenceAgreementTerminated:
		reason = ports.UnformedAgreementTerminated
	case ChargeOccurrenceInputNotAccepted:
		reason = ports.UnformedProcurementContextMissing
	case ChargeOccurrenceNotCharged:
	default:
		return FormationUndecidedReasonNone, fmt.Errorf("keep actual fulfillment unformed: settled answer %s outside the register's set", registered.Outcome())
	}

	terms, named := registered.CommissionTerms()
	if !named {
		return FormationUndecidedReasonNone, fmt.Errorf("keep actual fulfillment unformed: %s on an adopted segment without the commission's terms", registered.Outcome())
	}
	_, _, endedAt, _ := participation.End()
	if registered.Outcome() == ChargeOccurrenceNotCharged {
		agreement, err := domain.NewAgreementSnapshotReference(registered.Agreement())
		if err != nil {
			return FormationUndecidedReasonNone, fmt.Errorf("keep actual fulfillment unformed: not charged without its agreement: %w", err)
		}
		answer := ports.ActualFulfillmentNotCharged{
			Key: key, Commission: adoption.Adoption.Commission(), Revision: terms.Revision(), EndedAt: endedAt, Agreement: agreement,
		}
		return handler.unlessCovered(ctx, tenant, segment, participation.Object(), func(now time.Time) error {
			return handler.deps.Unformed.RecordNotCharged(ctx, answer, now)
		})
	}
	entry := ports.ActualFulfillmentUnformedEntry{
		Key:        key,
		Commission: adoption.Adoption.Commission(),
		Revision:   terms.Revision(),
		EndedAt:    endedAt,
		Reason:     reason,
	}
	if asked, present := registered.AskedAgreement(); present {
		entry.Agreement = asked
	}
	return handler.unlessCovered(ctx, tenant, segment, participation.Object(), func(now time.Time) error {
		return handler.deps.Unformed.RecordUnformed(ctx, entry, now)
	})
}

// unlessCovered 先问「盖住」：盖住了照已形成了结册上那一条；没盖住才做 otherwise（记未形成、记缺陷或记不计费）。
func (handler *FormActualFulfillmentOnParticipationEndHandler) unlessCovered(
	ctx context.Context,
	tenant domain.TenantID,
	segment domain.FulfillmentSegmentReference,
	object domain.CarriedObjectReference,
	otherwise func(now time.Time) error,
) (ActualFulfillmentFormationUndecidedReason, error) {
	covering, covered, readErr, err := handler.coveringOccurrence(ctx, tenant, segment, object)
	if err != nil {
		return FormationUndecidedReasonNone, err
	}
	if readErr != nil {
		return FormationOccurrenceRegistryUnavailable, nil
	}
	now := handler.deps.Clock.Now().UTC()
	if covered {
		key := ports.ActualFulfillmentUnformedKey{TenantID: tenant, Segment: segment, Object: object}
		return unformedWrite(handler.deps.Unformed.SettleFormed(ctx, key, covering.Key, now))
	}
	return unformedWrite(otherwise(now))
}

// coveringOccurrence 问这件参与是不是已有一项发生项盖住：同一段上同一件事实已被另一项计过（成员交集或按段计过），或同一身份那一项
// 已在册、链头仍有效。依据、范围与身份取登记用例同一处的派生（charge_occurrence_identity.go）；按身份读的是链头，与登记用例同一个读法
// （occurrenceChainHead）：链头是运营决定失效的那一版就不算盖住——没有一项仍有效的发生项，只读首版会把它当成已形成。
//
// 派生不出来是本上下文自己的缺陷，交 err、上抛；读不动是此刻的事，交 readErr、答未决重投——两者混在一格，缺陷就会被当成等得来的依赖反复
// 重投。
func (handler *FormActualFulfillmentOnParticipationEndHandler) coveringOccurrence(
	ctx context.Context,
	tenant domain.TenantID,
	segment domain.FulfillmentSegmentReference,
	object domain.CarriedObjectReference,
) (covering ports.ChargeOccurrenceRecord, covered bool, readErr error, err error) {
	basis, scope, err := actualFulfillmentScope(segment)
	if err != nil {
		return ports.ChargeOccurrenceRecord{}, false, nil, fmt.Errorf("keep actual fulfillment unformed: occurrence scope of %s: %w", segment, err)
	}
	key, coverage, err := occurrenceIdentity(tenant, domain.ActualFulfillmentOccurrence, basis, scope, []domain.CarriedObjectReference{object})
	if err != nil {
		return ports.ChargeOccurrenceRecord{}, false, nil, fmt.Errorf("keep actual fulfillment unformed: occurrence identity of %s on %s: %w", object, segment, err)
	}
	covering, covered, readErr = handler.deps.Coverage.FindCovering(ctx, coverage)
	if readErr != nil || covered {
		return covering, covered, readErr, nil
	}
	head, found, readErr := occurrenceChainHead(ctx, handler.deps.Coverage, tenant, key.Occurrence)
	if errors.Is(readErr, ErrChargeOccurrenceChainBroken) {
		return ports.ChargeOccurrenceRecord{}, false, nil, readErr
	}
	if readErr != nil || !found || head.Occurrence.Invalidated() {
		return ports.ChargeOccurrenceRecord{}, false, readErr, nil
	}
	return head, true, nil, nil
}

// unformedWrite 把册写口的失败分开：确定性拒绝是缺陷、上抛；其余是此刻写不动，答未决重投。
func unformedWrite(err error) (ActualFulfillmentFormationUndecidedReason, error) {
	switch {
	case err == nil:
		return FormationUndecidedReasonNone, nil
	case errors.Is(err, ports.ErrActualFulfillmentUnformedWriteRefused):
		return FormationUndecidedReasonNone, err
	default:
		return FormationUnformedRegisterUnavailable, nil
	}
}
