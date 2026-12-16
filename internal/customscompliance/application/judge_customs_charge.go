package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// ErrCustomsChargeUndecided 说明判报关费停在某个依赖上，重来一次会改变结果；整笔回滚。
var ErrCustomsChargeUndecided = errors.New("customs compliance: judging the customs charge is undecided")

// JudgeCustomsChargeDeps 是判一个申报单元报关费要问的几家。
type JudgeCustomsChargeDeps struct {
	Units      ports.DeclarationUnitStore
	Releases   ports.ReleaseOutcomeView
	Handlings  ports.DeclarationHandlingRegister
	Agreements ports.BrokerAgreementSource
	Charges    ports.CustomsChargeRegister
	Handoff    ports.CustomsChargeHandoff
	Clock      ports.Clock
}

func (deps JudgeCustomsChargeDeps) complete() bool {
	return deps.Units != nil && deps.Releases != nil && deps.Handlings != nil && deps.Agreements != nil &&
		deps.Charges != nil && deps.Handoff != nil && deps.Clock != nil
}

// JudgeCustomsChargeHandler 判一个申报单元此刻该有哪几条报关收费发生项，并把册上改成那个样子。
//
// 放行到达、写下或改写谁报关，都来调这同一个判断，不各写一段增量：两件事谁先到都行，重投与重放也都落在同一个答案上。该有而没有
// 的形成，不该有却还有效的失效，内容变了的（换了报关行、协议换了版、放行被更正）先失效再重新成立。必须在一笔事务里调：发生项与
// 它的意图同生同灭。
type JudgeCustomsChargeHandler struct {
	deps JudgeCustomsChargeDeps
}

func NewJudgeCustomsChargeHandler(deps JudgeCustomsChargeDeps) (*JudgeCustomsChargeHandler, error) {
	if !deps.complete() {
		return nil, errors.New("customs compliance: judging the customs charge needs all its ports")
	}
	return &JudgeCustomsChargeHandler{deps: deps}, nil
}

// Judge 判一个申报单元。单元不在册答 found 为假：没有单元就没有谁报关可言。
func (handler *JudgeCustomsChargeHandler) Judge(
	ctx context.Context, tenant domain.TenantID, unitID domain.DeclarationUnitID,
) (judgement ports.CustomsChargeJudgement, found bool, err error) {
	none := ports.CustomsChargeJudgement{}
	if err := handler.deps.Handlings.LockDeclarationUnit(ctx, tenant, unitID); err != nil {
		return none, false, undecidedCharge("lock the declaration unit", err)
	}
	unit, found, err := handler.deps.Units.FindByID(ctx, tenant, unitID)
	if err != nil {
		return none, false, undecidedCharge("read the declaration unit", err)
	}
	if !found {
		return none, false, nil
	}
	handling, stated, err := handler.deps.Handlings.CurrentDeclarationHandling(ctx, tenant, unitID)
	if err != nil {
		return none, false, undecidedCharge("read who handles the declaration", err)
	}
	now := handler.deps.Clock.Now().UTC()
	judgement = ports.CustomsChargeJudgement{TenantID: tenant, Unit: unitID, JudgedAt: now}
	due, why, err := handler.due(ctx, unit, handling, stated, now, &judgement)
	if err != nil {
		return none, false, err
	}
	if err := handler.settle(ctx, tenant, unitID, due, why, now); err != nil {
		return none, false, err
	}
	last, judged, err := handler.deps.Charges.LastCustomsChargeJudgement(ctx, tenant, unitID)
	if err != nil {
		return none, false, undecidedCharge("read the last judgement", err)
	}
	if err := handler.deps.Charges.RecordCustomsChargeJudgement(ctx, judgement); err != nil {
		return none, false, undecidedCharge("record the judgement", err)
	}
	// 答案没变就不交：同一份结果重投、有人点「再判一次」，下游没有要重算的。
	if judged && last.Standing == judgement.Standing && last.Agreement == judgement.Agreement && last.Release == judgement.Release {
		return judgement, true, nil
	}
	if err := handler.deps.Handoff.HandOffCustomsChargeJudged(ctx, judgement); err != nil {
		return none, false, undecidedCharge("hand off the judgement", err)
	}
	return judgement, true, nil
}

// due 判此刻该有哪几条发生项，并把答复落进 judgement。why 是没有（或换了）时给失效与重新成立用的依据，一句人话。
func (handler *JudgeCustomsChargeHandler) due(
	ctx context.Context,
	unit domain.DeclarationUnit,
	handling domain.DeclarationHandling,
	stated bool,
	now time.Time,
	judgement *ports.CustomsChargeJudgement,
) ([]domain.CustomsChargeOccurrence, string, error) {
	scope, err := domain.NewDecisionScopeReference(unit.ID().String())
	if err != nil {
		return nil, "", fmt.Errorf("customs compliance: judging the customs charge: scope: %w", err)
	}
	readings, err := handler.deps.Releases.ListReleaseOutcomes(ctx, judgement.TenantID, scope)
	if err != nil {
		return nil, "", undecidedCharge("read the release outcomes", err)
	}
	release, released := domain.FullReleaseAt(readings, now)
	if released {
		judgement.Release = release.Source
	}
	// 放行先读：没写由谁报关的单元，放行没放行也要记下——放行了还没写，才是财务缺的那一格。
	if !stated {
		judgement.Standing = domain.CustomsChargeHandlerNotStated
		return nil, "还没写谁报关", nil
	}
	agreement, entrusted := handling.Agreement()
	if !entrusted {
		judgement.Standing = domain.CustomsChargeOwnHandled
		return nil, handlingBasis("改为本公司自己报关", handling), nil
	}
	if !released {
		judgement.Standing = domain.CustomsChargeAwaitingRelease
		return nil, "放行结果被更正，这一批此刻没有全部放行", nil
	}
	// 按放行那一刻问协议：采购评价也按这一刻取价，协议与价格因此说的是同一天。
	terms, err := handler.deps.Agreements.LoadBrokerAgreementAt(ctx, judgement.TenantID, agreement, release.OccurredAt)
	if err != nil {
		return nil, "", undecidedCharge("read the broker agreement", err)
	}
	judgement.Agreement = terms.Snapshot
	switch {
	case terms.Standing == ports.BrokerAgreementNoneInForce:
		judgement.Standing = domain.CustomsChargeAgreementNotInForce
		return nil, "放行那一刻报关行的协议没有在用的版本", nil
	case terms.Standing == ports.BrokerAgreementConflicting:
		judgement.Standing = domain.CustomsChargeAgreementConflicting
		return nil, "放行那一刻报关行的协议有两版同时在用", nil
	case terms.Standing != ports.BrokerAgreementInForce:
		return nil, "", errors.New("customs compliance: the broker agreement source answered outside its closed set")
	case !terms.Declared:
		judgement.Standing = domain.CustomsChargeNotConfigured
		return nil, "协议 " + terms.Snapshot + " 没写报关怎么收费", nil
	case terms.Form == domain.CustomsChargeFormInvalid:
		judgement.Standing = domain.CustomsChargeNotCharged
		return nil, "协议 " + terms.Snapshot + " 写明报关不收费", nil
	}
	charges, err := domain.FormCustomsCharges(domain.CustomsChargeSpec{
		TenantID: judgement.TenantID, Unit: unit.ID(), Members: unit.Members(), Release: release.Source, OccurredAt: release.OccurredAt,
		Agreement: terms.Snapshot, Supplier: terms.Supplier, LegalEntity: terms.LegalEntity, Form: terms.Form,
	})
	if err != nil {
		// 单元、放行与协议各自都过了自己的门，走到这里还形不成是某一家交回了不成形的格，重来不会变。
		return nil, "", fmt.Errorf("customs compliance: forming the customs charge of %s: %w", unit.ID(), err)
	}
	judgement.Standing = domain.CustomsChargeFormed
	return charges, handlingBasis("按协议 "+terms.Snapshot+" 与放行 "+release.Source+" 重判", handling), nil
}

// settle 把册上改成 due 的样子：先失效不该有的与内容变了的，再形成与重新成立。每长出一版都交一份意图。
func (handler *JudgeCustomsChargeHandler) settle(
	ctx context.Context,
	tenant domain.TenantID,
	unit domain.DeclarationUnitID,
	due []domain.CustomsChargeOccurrence,
	why string,
	now time.Time,
) error {
	heads, err := handler.deps.Charges.ListCustomsChargeHeads(ctx, tenant, unit)
	if err != nil {
		return undecidedCharge("read the customs charges", err)
	}
	wanted := make(map[domain.CustomsChargeReference]domain.CustomsChargeOccurrence, len(due))
	for _, occurrence := range due {
		wanted[occurrence.Reference()] = occurrence
	}
	standing := make(map[domain.CustomsChargeReference]domain.CustomsChargeOccurrence, len(heads))
	for _, head := range heads {
		next, keeps := wanted[head.Reference()]
		if !head.Invalidated() && !(keeps && head.SaysTheSameAs(next)) {
			if head, err = head.Invalidate(why, now); err != nil {
				return fmt.Errorf("customs compliance: invalidating %s: %w", head.Reference(), err)
			}
			if err := handler.append(ctx, head, now); err != nil {
				return err
			}
		}
		standing[head.Reference()] = head
	}
	for _, occurrence := range due {
		head, exists := standing[occurrence.Reference()]
		if exists && !head.Invalidated() {
			continue
		}
		if exists {
			if occurrence, err = head.Reestablish(occurrence, why, now); err != nil {
				return fmt.Errorf("customs compliance: reestablishing %s: %w", head.Reference(), err)
			}
		}
		if err := handler.append(ctx, occurrence, now); err != nil {
			return err
		}
	}
	return nil
}

func (handler *JudgeCustomsChargeHandler) append(ctx context.Context, occurrence domain.CustomsChargeOccurrence, now time.Time) error {
	if err := handler.deps.Charges.AppendCustomsCharge(ctx, occurrence, now); err != nil {
		return undecidedCharge("append a customs charge version", err)
	}
	if err := handler.deps.Handoff.HandOffCustomsCharge(ctx, occurrence); err != nil {
		return undecidedCharge("hand off a customs charge version", err)
	}
	return nil
}

// handlingBasis 在依据后面带上操作者写下的原因；第一条陈述没有原因可带。
func handlingBasis(text string, handling domain.DeclarationHandling) string {
	if reason := handling.Reason(); reason != "" {
		return text + "：" + reason
	}
	return text
}

func undecidedCharge(step string, err error) error {
	return fmt.Errorf("%w: %s: %w", ErrCustomsChargeUndecided, step, err)
}
