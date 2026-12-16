package application_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// 本文件证一个申报单元的报关费怎么判：放行到达与写下由谁报关共用同一个判断，谁先到都行，重来多少次都落在同一个答案上。
// 册、协议与交接都是内存替身。

var chargeNow = time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)

type chargeClock struct{}

func (chargeClock) Now() time.Time { return chargeNow }

func chargeValue[T any](t *testing.T, construct func(string) (T, error), raw string) T {
	t.Helper()
	built, err := construct(raw)
	if err != nil {
		t.Fatalf("构造 %q：%v", raw, err)
	}
	return built
}

// chargeWorld 一身担起判报关费要问的几家。
type chargeWorld struct {
	t          *testing.T
	tenant     domain.TenantID
	unit       domain.DeclarationUnit
	releases   []domain.ReleaseReading
	handlings  []domain.DeclarationHandling
	terms      ports.BrokerAgreementTerms
	termsErr   error
	versions   []domain.CustomsChargeOccurrence
	judgement  *ports.CustomsChargeJudgement
	handedOff  []string
	judgedSent int
	results    map[string]ports.ExternalResultRecord
}

func (world *chargeWorld) FindByID(_ context.Context, _ domain.TenantID, unit domain.DeclarationUnitID) (domain.DeclarationUnit, bool, error) {
	return world.unit, unit == world.unit.ID(), nil
}

func (world *chargeWorld) Save(context.Context, domain.TenantID, domain.DeclarationUnit, time.Time) (ports.DeclarationUnitSaveOutcome, error) {
	world.t.Fatal("判报关费不写申报单元")
	return 0, nil
}

func (world *chargeWorld) ListReleaseOutcomes(_ context.Context, _ domain.TenantID, scope domain.DecisionScopeReference) ([]domain.ReleaseReading, error) {
	if scope.String() != world.unit.ID().String() {
		return nil, nil
	}
	return world.releases, nil
}

func (world *chargeWorld) LockDeclarationUnit(context.Context, domain.TenantID, domain.DeclarationUnitID) error {
	return nil
}

func (world *chargeWorld) CurrentDeclarationHandling(context.Context, domain.TenantID, domain.DeclarationUnitID) (domain.DeclarationHandling, bool, error) {
	if len(world.handlings) == 0 {
		return domain.DeclarationHandling{}, false, nil
	}
	return world.handlings[len(world.handlings)-1], true, nil
}

func (world *chargeWorld) AppendDeclarationHandling(_ context.Context, handling domain.DeclarationHandling) error {
	world.handlings = append(world.handlings, handling)
	return nil
}

func (world *chargeWorld) LoadBrokerAgreementAt(_ context.Context, _ domain.TenantID, agreement domain.BrokerAgreementReference, at time.Time) (ports.BrokerAgreementTerms, error) {
	if !at.Equal(world.releases[0].OccurredAt) {
		world.t.Fatalf("协议按 %s 问，want 放行那一刻", at)
	}
	if !strings.HasPrefix(world.terms.Snapshot, agreement.String()) && world.terms.Snapshot != "" {
		world.t.Fatalf("问的协议 %s 与给的 %s 不是同一份", agreement, world.terms.Snapshot)
	}
	return world.terms, world.termsErr
}

func (world *chargeWorld) ListCustomsChargeHeads(context.Context, domain.TenantID, domain.DeclarationUnitID) ([]domain.CustomsChargeOccurrence, error) {
	heads := map[domain.CustomsChargeReference]int{}
	order := []domain.CustomsChargeReference{}
	for index, version := range world.versions {
		if _, seen := heads[version.Reference()]; !seen {
			order = append(order, version.Reference())
		}
		heads[version.Reference()] = index
	}
	answer := []domain.CustomsChargeOccurrence{}
	for _, reference := range order {
		answer = append(answer, world.versions[heads[reference]])
	}
	return answer, nil
}

func (world *chargeWorld) AppendCustomsCharge(_ context.Context, occurrence domain.CustomsChargeOccurrence, _ time.Time) error {
	world.versions = append(world.versions, occurrence)
	return nil
}

func (world *chargeWorld) LastCustomsChargeJudgement(context.Context, domain.TenantID, domain.DeclarationUnitID) (ports.CustomsChargeJudgement, bool, error) {
	if world.judgement == nil {
		return ports.CustomsChargeJudgement{}, false, nil
	}
	return *world.judgement, true, nil
}

func (world *chargeWorld) RecordCustomsChargeJudgement(_ context.Context, judgement ports.CustomsChargeJudgement) error {
	world.judgement = &judgement
	return nil
}

func (world *chargeWorld) HandOffCustomsCharge(_ context.Context, occurrence domain.CustomsChargeOccurrence) error {
	state := "formed"
	if occurrence.Invalidated() {
		state = "invalidated"
	}
	world.handedOff = append(world.handedOff, occurrence.Version().String()+" "+state+" "+occurrence.Agreement())
	return nil
}

func (world *chargeWorld) HandOffCustomsChargeJudged(context.Context, ports.CustomsChargeJudgement) error {
	world.judgedSent++
	return nil
}

func (world *chargeWorld) FindByKey(_ context.Context, key ports.ExternalResultKey) (ports.ExternalResultRecord, bool, error) {
	record, found := world.results[key.SourceID]
	return record, found, nil
}

func newChargeWorld(t *testing.T) (*chargeWorld, *application.JudgeCustomsChargeHandler, *application.StateDeclarationHandlingHandler) {
	t.Helper()
	members := []domain.DeclaredParcelReference{
		chargeValue(t, domain.NewDeclaredParcelReference, "SYN-PARCEL-1"), chargeValue(t, domain.NewDeclaredParcelReference, "SYN-PARCEL-2"),
	}
	unit, err := domain.FormDeclarationUnit(chargeValue(t, domain.NewDeclarationUnitID, "SYN-DU-1"), chargeValue(t, domain.NewCustomsCaseID, "SYN-CASE-1"),
		chargeValue(t, domain.NewCustomsProcedureReference, "SYN-PROCEDURE"), members)
	if err != nil {
		t.Fatal(err)
	}
	world := &chargeWorld{
		t: t, tenant: chargeValue(t, domain.NewTenantID, "SYN-TENANT-01"), unit: unit,
		terms: ports.BrokerAgreementTerms{
			Standing: ports.BrokerAgreementInForce, Snapshot: "SYN-BROKER/v1", Supplier: "SYN-PARTY-BROKER", LegalEntity: "SYN-LE-01",
			Declared: true, Form: domain.CustomsChargePerDeclaration,
		},
		results: map[string]ports.ExternalResultRecord{},
	}
	judge, err := application.NewJudgeCustomsChargeHandler(application.JudgeCustomsChargeDeps{
		Units: world, Releases: world, Handlings: world, Agreements: world, Charges: world, Handoff: world, Clock: chargeClock{},
	})
	if err != nil {
		t.Fatal(err)
	}
	state, err := application.NewStateDeclarationHandlingHandler(world, world, judge, chargeClock{})
	if err != nil {
		t.Fatal(err)
	}
	return world, judge, state
}

func (world *chargeWorld) release(source string) {
	world.t.Helper()
	at := chargeNow.Add(-24 * time.Hour)
	outcome, err := domain.ReceiveReleaseOutcome(domain.FullRelease, chargeValue(world.t, domain.NewRegulatoryAuthorityReference, "SYN-CUSTOMS"),
		chargeValue(world.t, domain.NewDecisionScopeReference, world.unit.ID().String()), "", at)
	if err != nil {
		world.t.Fatal(err)
	}
	world.releases = []domain.ReleaseReading{{Source: source, Release: outcome, OccurredAt: at}}
}

func (world *chargeWorld) state(handler *application.StateDeclarationHandlingHandler, kind, agreement, reason string) application.StateDeclarationHandlingResult {
	world.t.Helper()
	result, err := handler.Handle(context.Background(), application.StateDeclarationHandlingCommand{
		TenantID: world.tenant, UnitID: world.unit.ID().String(), Kind: kind, Agreement: agreement, Reason: reason, StatedBy: "OPERATOR/SYN-CLERK",
	})
	if err != nil {
		world.t.Fatal(err)
	}
	return result
}

// Covers: dox/contexts/customs-compliance.md「报关费」——先写由谁报关、后放行，与先放行、后写，落在同一条发生项上；放行前答「还没放行」
// 不形成；同一份放行再判、同一句话再说都不多长一版、不多交一封。
func TestTheCustomsChargeFormsOnceWhicheverOfReleaseAndHandlerComesFirst(t *testing.T) {
	world, judge, state := newChargeWorld(t)
	entrusted := world.state(state, "ENTRUSTED", "SYN-BROKER", "")
	if judgement, _ := entrusted.Judgement(); entrusted.Outcome() != application.DeclarationHandlingStated || judgement.Standing != domain.CustomsChargeAwaitingRelease || len(world.versions) != 0 {
		t.Fatalf("放行前 = %s %s，%d 条", entrusted.Outcome(), judgement.Standing, len(world.versions))
	}
	world.release("SYN-RELEASE-1")
	judgement, found, err := judge.Judge(context.Background(), world.tenant, world.unit.ID())
	if err != nil || !found || judgement.Standing != domain.CustomsChargeFormed || judgement.Agreement != "SYN-BROKER/v1" || judgement.Release != "SYN-RELEASE-1" ||
		len(world.versions) != 1 || len(world.versions[0].Members()) != 2 {
		t.Fatalf("放行之后 = %+v %v，%d 条", judgement, err, len(world.versions))
	}
	sent := world.judgedSent
	if _, _, err := judge.Judge(context.Background(), world.tenant, world.unit.ID()); err != nil {
		t.Fatal(err)
	}
	if again := world.state(state, "ENTRUSTED", "SYN-BROKER", ""); again.Outcome() != application.DeclarationHandlingUnchanged {
		t.Fatalf("同一句话再说一遍 = %s", again.Outcome())
	}
	if len(world.versions) != 1 || len(world.handlings) != 1 || len(world.handedOff) != 1 || world.judgedSent != sent {
		t.Fatalf("重来之后：%d 版、%d 条陈述、交了 %v、判断 %d 封", len(world.versions), len(world.handlings), world.handedOff, world.judgedSent)
	}

	later, laterJudge, laterState := newChargeWorld(t)
	later.release("SYN-RELEASE-1")
	if judgement, _, err := laterJudge.Judge(context.Background(), later.tenant, later.unit.ID()); err != nil ||
		judgement.Standing != domain.CustomsChargeHandlerNotStated || judgement.Release != "SYN-RELEASE-1" {
		t.Fatalf("放行了还没写由谁报关 = %+v %v", judgement, err)
	}
	if judgement, _ := later.state(laterState, "ENTRUSTED", "SYN-BROKER", "").Judgement(); judgement.Standing != domain.CustomsChargeFormed {
		t.Fatalf("放行之后写下 = %s", judgement.Standing)
	}
	if later.versions[0].Reference() != world.versions[0].Reference() {
		t.Fatal("两种先后落在了两条发生项上")
	}
}

// Covers: 没有报关费各因哪一格——本公司自己报、协议没有在用的版本、两版同时在用、协议没写报关怎么收费、写明不收费——都不形成发生项，
// 答复各说各的；换了答案就交一封。
func TestEachReasonForNoCustomsChargeIsToldApart(t *testing.T) {
	for name, scenario := range map[string]struct {
		reshape func(*chargeWorld)
		kind    string
		want    domain.CustomsChargeStanding
	}{
		"自己报": {func(*chargeWorld) {}, "OWN", domain.CustomsChargeOwnHandled},
		"协议没有在用的版本": {func(world *chargeWorld) {
			world.terms = ports.BrokerAgreementTerms{Standing: ports.BrokerAgreementNoneInForce}
		}, "ENTRUSTED", domain.CustomsChargeAgreementNotInForce},
		"协议两版同时在用": {func(world *chargeWorld) {
			world.terms = ports.BrokerAgreementTerms{Standing: ports.BrokerAgreementConflicting}
		}, "ENTRUSTED", domain.CustomsChargeAgreementConflicting},
		"协议没写":   {func(world *chargeWorld) { world.terms.Declared = false }, "ENTRUSTED", domain.CustomsChargeNotConfigured},
		"协议写明不收": {func(world *chargeWorld) { world.terms.Form = domain.CustomsChargeFormInvalid }, "ENTRUSTED", domain.CustomsChargeNotCharged},
	} {
		world, _, state := newChargeWorld(t)
		world.release("SYN-RELEASE-1")
		scenario.reshape(world)
		agreement := ""
		if scenario.kind == "ENTRUSTED" {
			agreement = "SYN-BROKER"
		}
		judgement, _ := world.state(state, scenario.kind, agreement, "").Judgement()
		if judgement.Standing != scenario.want || len(world.versions) != 0 || world.judgedSent != 1 {
			t.Errorf("%s = %s，%d 条，判断 %d 封", name, judgement.Standing, len(world.versions), world.judgedSent)
		}
	}
}

// Covers: 判过之后又变——换了报关行，先前那一版失效、凭新协议重新成立；改成自己报，失效之后不再成立；协议按件计，一件一条；
// 放行被更正掉，失效；协议那一侧读不动，整笔未决。
func TestAChangedHandlerAgreementOrReleaseRestatesTheCustomsCharge(t *testing.T) {
	world, judge, state := newChargeWorld(t)
	world.release("SYN-RELEASE-1")
	world.state(state, "ENTRUSTED", "SYN-BROKER", "")

	if silent := world.state(state, "ENTRUSTED", "SYN-OTHER", ""); silent.Outcome() != application.DeclarationHandlingNotAccepted || silent.Field() != "reason" {
		t.Fatalf("改写不给原因 = %s %q", silent.Outcome(), silent.Field())
	}
	world.terms.Snapshot, world.terms.Supplier = "SYN-OTHER/v2", "SYN-PARTY-OTHER"
	if changed := world.state(state, "ENTRUSTED", "SYN-OTHER", "SYN 换了报关行"); changed.Outcome() != application.DeclarationHandlingStated {
		t.Fatalf("换报关行 = %s", changed.Outcome())
	}
	if got := strings.Join(world.handedOff, " | "); got != "V1 formed SYN-BROKER/v1 | V2 invalidated SYN-BROKER/v1 | V3 formed SYN-OTHER/v2" {
		t.Fatalf("交出去的 = %s", got)
	}

	world.releases = nil
	if judgement, _, err := judge.Judge(context.Background(), world.tenant, world.unit.ID()); err != nil || judgement.Standing != domain.CustomsChargeAwaitingRelease {
		t.Fatalf("放行被更正掉 = %+v %v", judgement, err)
	}
	if head := world.versions[len(world.versions)-1]; !head.Invalidated() || head.Version().String() != "V4" {
		t.Fatalf("放行被更正掉之后的链头 = %s", head.Version())
	}

	world.release("SYN-RELEASE-2")
	world.terms.Form = domain.CustomsChargePerPiece
	if judgement, _, err := judge.Judge(context.Background(), world.tenant, world.unit.ID()); err != nil || judgement.Standing != domain.CustomsChargeFormed {
		t.Fatalf("改按件 = %+v %v", judgement, err)
	}
	standing := 0
	heads, _ := world.ListCustomsChargeHeads(context.Background(), world.tenant, world.unit.ID())
	for _, head := range heads {
		if !head.Invalidated() {
			standing++
			if len(head.Members()) != 1 {
				t.Fatalf("按件的一条载着 %d 件", len(head.Members()))
			}
		}
	}
	if standing != 2 {
		t.Fatalf("按件之后有效 %d 条，want 2", standing)
	}

	if own := world.state(state, "OWN", "", "SYN 收回自己报"); own.Outcome() != application.DeclarationHandlingStated {
		t.Fatalf("改成自己报 = %s", own.Outcome())
	}
	heads, _ = world.ListCustomsChargeHeads(context.Background(), world.tenant, world.unit.ID())
	for _, head := range heads {
		if !head.Invalidated() {
			t.Fatalf("自己报之后仍有有效的 %s", head.Reference())
		}
	}

	world.termsErr = errors.New("synthetic: agreements unavailable")
	result, err := state.Handle(context.Background(), application.StateDeclarationHandlingCommand{
		TenantID: world.tenant, UnitID: "SYN-DU-1", Kind: "ENTRUSTED", Agreement: "SYN-OTHER", Reason: "SYN 再换", StatedBy: "OPERATOR/SYN-CLERK",
	})
	if err != nil || result.Outcome() != application.DeclarationHandlingUndecided || !errors.Is(result.UndecidedCause(), application.ErrCustomsChargeUndecided) {
		t.Fatalf("协议读不动 = %s %v %v", result.Outcome(), result.UndecidedCause(), err)
	}
}

// Covers: 写由谁报关的几种不受理——没说哪一批、没有这一批、没说谁报、委托不选协议、自己报带着协议——各点名是哪一格，不落陈述。
func TestAnIncompleteHandlingStatementNamesTheFieldToFix(t *testing.T) {
	world, _, state := newChargeWorld(t)
	for name, scenario := range map[string]struct {
		unit, kind, agreement, field string
	}{
		"没说哪一批":   {" ", "OWN", "", "unitId"},
		"没有这一批":   {"SYN-DU-NONE", "OWN", "", "unitId"},
		"没说谁报":    {"SYN-DU-1", "", "", "handling"},
		"委托不选协议":  {"SYN-DU-1", "ENTRUSTED", " ", "agreement"},
		"自己报带着协议": {"SYN-DU-1", "OWN", "SYN-BROKER", "agreement"},
	} {
		result, err := state.Handle(context.Background(), application.StateDeclarationHandlingCommand{
			TenantID: world.tenant, UnitID: scenario.unit, Kind: scenario.kind, Agreement: scenario.agreement, StatedBy: "OPERATOR/SYN-CLERK",
		})
		if err != nil || result.Outcome() != application.DeclarationHandlingNotAccepted || result.Field() != scenario.field || result.Cause() == "" {
			t.Errorf("%s = %s %q %q %v", name, result.Outcome(), result.Field(), result.Cause(), err)
		}
	}
	if len(world.handlings) != 0 {
		t.Fatalf("不受理却落了 %d 条", len(world.handlings))
	}
}

// Covers: 外部结果收下之后重判——放行层的一份触发判断；别的层、归属不上的入账不动；还读不回来的未决。
func TestOnlyAReleaseResultReachesTheCustomsCharge(t *testing.T) {
	world, judge, state := newChargeWorld(t)
	world.state(state, "ENTRUSTED", "SYN-BROKER", "")
	world.release("SYN-RELEASE-1")
	handler, err := application.NewJudgeCustomsChargeOnResultHandler(world, judge)
	if err != nil {
		t.Fatal(err)
	}
	released := world.releases[0].Release
	result := func(layer domain.ResultLayer, source string) domain.ExternalResult {
		built, err := domain.InterpretExternalResult(domain.ExternalResultSpec{
			Layer: layer, SourceID: source, Role: chargeValue(t, domain.NewSourceAuthorityRole, "SYN-REGULATOR"), RawSemantics: "SYN",
			Rule: chargeValue(t, domain.NewInterpretationRuleReference, "SYN-RULE/v1"), Version: chargeValue(t, domain.NewSubmissionVersionID, "SYN-SUB-1"),
			Attempt: 1, Scope: released.Scope(), OccurredAt: world.releases[0].OccurredAt, ReceivedAt: chargeNow,
		})
		if err != nil {
			t.Fatal(err)
		}
		return built
	}
	world.results["SYN-ACCEPTED"] = ports.ExternalResultRecord{Result: result(domain.BusinessAcceptanceLayer, "SYN-ACCEPTED")}
	world.results["SYN-LOST"] = ports.ExternalResultRecord{Unattributable: true}
	world.results["SYN-RELEASE-1"] = ports.ExternalResultRecord{Result: result(domain.ReleaseResultLayer, "SYN-RELEASE-1"), Release: &released}

	for _, source := range []string{"SYN-ACCEPTED", "SYN-LOST"} {
		if err := handler.Handle(context.Background(), world.tenant, source); err != nil || len(world.versions) != 0 {
			t.Fatalf("%s = %v，%d 条", source, err, len(world.versions))
		}
	}
	if err := handler.Handle(context.Background(), world.tenant, "SYN-MISSING"); !errors.Is(err, application.ErrCustomsChargeUndecided) {
		t.Fatalf("还读不回来 = %v", err)
	}
	if err := handler.Handle(context.Background(), world.tenant, "SYN-RELEASE-1"); err != nil || len(world.versions) != 1 {
		t.Fatalf("放行 = %v，%d 条", err, len(world.versions))
	}
}
