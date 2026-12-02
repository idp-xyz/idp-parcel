package application_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// 本文件证带并列裁决的择优：照样重比一遍，决定照实记并列，裁决另记一条挂在它上面，交回的是点名的那一条连同它在这一次
// 成本表上的取值。

type stubRulings struct {
	appended []domain.ChannelTieRuling
	err      error
}

func (stub *stubRulings) Append(_ context.Context, ruling domain.ChannelTieRuling) error {
	if stub.err != nil {
		return stub.err
	}
	stub.appended = append(stub.appended, ruling)
	return nil
}

func rulingOn(t *testing.T, candidate string) application.ChannelTieRulingRequest {
	t.Helper()
	return application.ChannelTieRulingRequest{Candidate: selectionCandidate(t, candidate), Basis: "SYN-BASIS-CAPACITY", RuledBy: "OPERATOR/SYN-RULER"}
}

// Covers: dox/contexts/parcel-shipment.md 渠道择优——最低价并列时，授权的人点名并列中的一条：这一次的决定照实记 TIED，
// 裁决记下所裁的决定、点名的候选、依据、人与时刻，交回 RULED 与点名的那一条。点名的不在并列之中答候选不在并列中、不记
// 裁决；这一次没有并列（选出了唯一一条，或无人参选）答没有并列、不记裁决，也不交回自动选出的那一条。
func TestATieIsSettledByARulingAmongTheTiedCandidates(t *testing.T) {
	tiedCosts := []domain.ChannelCandidateCost{
		selectionPricedCost(t, "cand-a", "10.00"), selectionPricedCost(t, "cand-b", "10.00"), selectionPricedCost(t, "cand-c", "12.00"),
	}
	deps, decisions := recordingDeps(t, tiedCosts...)
	rulings := &stubRulings{}
	deps.Rulings = rulings
	handler := application.NewSelectChannelCandidateHandler(deps)

	result, err := handler.SelectWithRuling(context.Background(), selectionQuery(t), rulingOn(t, "cand-b"))
	if err != nil {
		t.Fatalf("带裁决的择优：%v", err)
	}
	selected, present := result.Selected()
	if result.Outcome() != application.ChannelSelectionRuled || result.Outcome().String() != "RULED" || !present || selected.Candidate().String() != "cand-b" {
		t.Fatalf("outcome = %q，选中 %v", result.Outcome(), selected.Candidate())
	}
	if len(decisions.appended) != 1 || decisions.appended[0].Conclusion() != domain.ChannelSelectionConcludedTied {
		t.Fatalf("决定 %d 条，want 一条 TIED", len(decisions.appended))
	}
	if len(rulings.appended) != 1 {
		t.Fatalf("裁决 %d 条，want 1", len(rulings.appended))
	}
	ruling := rulings.appended[0]
	if ruling.Decision() != decisions.appended[0].ID() || ruling.Candidate().String() != "cand-b" || ruling.Basis() != "SYN-BASIS-CAPACITY" ||
		ruling.RuledBy() != "OPERATOR/SYN-RULER" || !ruling.RuledAt().Equal(decisionClockNow) {
		t.Fatalf("裁决 = %+v", ruling)
	}

	notTied, err := handler.SelectWithRuling(context.Background(), selectionQuery(t), rulingOn(t, "cand-c"))
	if _, present := notTied.Selected(); err != nil || notTied.Outcome() != application.ChannelSelectionRulingCandidateNotTied || present || len(rulings.appended) != 1 {
		t.Fatalf("点名落选的候选：%q %v（裁决 %d 条）", notTied.Outcome(), err, len(rulings.appended))
	}

	for name, costs := range map[string][]domain.ChannelCandidateCost{
		"a unique winner": {selectionPricedCost(t, "cand-a", "10.00"), selectionPricedCost(t, "cand-b", "12.00")},
		"none qualified":  {selectionUnpriceableCost(t, "cand-a", domain.ChannelCostRatecardExclusion)},
	} {
		deps, decisions := recordingDeps(t, costs...)
		rulings := &stubRulings{}
		deps.Rulings = rulings
		result, err := application.NewSelectChannelCandidateHandler(deps).SelectWithRuling(context.Background(), selectionQuery(t), rulingOn(t, "cand-a"))
		if _, present := result.Selected(); err != nil || result.Outcome() != application.ChannelSelectionRulingWithoutTie || present ||
			len(rulings.appended) != 0 || len(decisions.appended) != 1 {
			t.Errorf("%s: %q %v（裁决 %d 条，决定 %d 条）", name, result.Outcome(), err, len(rulings.appended), len(decisions.appended))
		}
	}
}

// Covers: 裁决要挂在一条落了库的决定上——留痕没装或裁决册没装，带裁决的择优答装配缺件、什么都不比；裁决写不进去上抛，
// 这一次不算落定。不带裁决的择优不受裁决册装没装影响。
func TestARulingNeedsTheDecisionRecordAndTheRulingRegister(t *testing.T) {
	tied := []domain.ChannelCandidateCost{selectionPricedCost(t, "cand-a", "10.00"), selectionPricedCost(t, "cand-b", "10.00")}

	withoutRegister, _ := recordingDeps(t, tied...)
	if _, err := application.NewSelectChannelCandidateHandler(withoutRegister).SelectWithRuling(context.Background(), selectionQuery(t), rulingOn(t, "cand-a")); !errors.Is(err, application.ErrChannelSelectionRecordingMisconfigured) {
		t.Fatalf("裁决册没装：%v", err)
	}
	if plain, err := application.NewSelectChannelCandidateHandler(withoutRegister).Select(context.Background(), selectionQuery(t)); err != nil || plain.Outcome() != application.ChannelSelectionCostTied {
		t.Fatalf("不带裁决的择优受了影响：%q %v", plain.Outcome(), err)
	}

	withoutRecording, _ := recordingDeps(t, tied...)
	withoutRecording.Decisions, withoutRecording.DecisionIDs, withoutRecording.Clock = nil, nil, nil
	withoutRecording.Rulings = &stubRulings{}
	if _, err := application.NewSelectChannelCandidateHandler(withoutRecording).SelectWithRuling(context.Background(), selectionQuery(t), rulingOn(t, "cand-a")); !errors.Is(err, application.ErrChannelSelectionRecordingMisconfigured) {
		t.Fatalf("留痕没装：%v", err)
	}

	failing, _ := recordingDeps(t, tied...)
	failing.Rulings = &stubRulings{err: errors.New("synthetic: ruling register unavailable")}
	if _, err := application.NewSelectChannelCandidateHandler(failing).SelectWithRuling(context.Background(), selectionQuery(t), rulingOn(t, "cand-a")); err == nil {
		t.Fatal("裁决写不进去却没有上抛")
	}
}

// Covers: 择优建立带着裁决时走带裁决的那一形：裁定了就照点名的那一条译依据、建立交易；没有并列、点名的不在并列之中各
// 答各的格，不翻译、不建立。
func TestTheSelectedEstablishmentFlowCarriesARulingThrough(t *testing.T) {
	fixture := newSelectedFlowFixture(t)
	tiedDeps, _ := recordingDeps(t, selectionPricedCost(t, "CAND-1", "10.00"), selectionPricedCost(t, "CAND-2", "10.00"))
	tiedDeps.Rulings = &stubRulings{}
	ruled, err := application.NewSelectChannelCandidateHandler(tiedDeps).SelectWithRuling(context.Background(), selectionQuery(t), rulingOn(t, "CAND-2"))
	if err != nil {
		t.Fatal(err)
	}
	fixture.selector.result = ruled
	command := selectedFlowCommand(t)
	ruling := rulingOn(t, "CAND-2")
	command.Ruling = &ruling

	result, err := fixture.handler.Establish(context.Background(), command)
	selected, present := result.Selected()
	if err != nil || result.Outcome() != application.SelectedLabelTransactionEstablished || !present || selected.Candidate().String() != "CAND-2" {
		t.Fatalf("裁定之后建立：%q %v", result.Outcome(), err)
	}
	if len(fixture.selector.rulings) != 1 || fixture.selector.rulings[0].Candidate.String() != "CAND-2" || fixture.selector.calls != 0 ||
		fixture.translator.received.Candidate().String() != "CAND-2" || fixture.establisher.calls != 1 {
		t.Fatalf("裁决没有原样带到择优那一段，或建立没发生：%+v", fixture.selector.rulings)
	}

	for outcome, want := range map[application.ChannelSelectionOutcome]application.SelectedLabelTransactionOutcome{
		application.ChannelSelectionRulingWithoutTie:       application.ChannelTieRulingWithoutTie,
		application.ChannelSelectionRulingCandidateNotTied: application.ChannelTieRuledCandidateNotTied,
	} {
		fixture := newSelectedFlowFixture(t)
		costs := []domain.ChannelCandidateCost{selectionPricedCost(t, "CAND-1", "10.00"), selectionPricedCost(t, "CAND-2", "10.00"), selectionPricedCost(t, "CAND-3", "12.00")}
		nominee := "CAND-3"
		if outcome == application.ChannelSelectionRulingWithoutTie {
			costs, nominee = costs[1:], "CAND-2"
		}
		deps, _ := recordingDeps(t, costs...)
		deps.Rulings = &stubRulings{}
		stopped, err := application.NewSelectChannelCandidateHandler(deps).SelectWithRuling(context.Background(), selectionQuery(t), rulingOn(t, nominee))
		if err != nil || stopped.Outcome() != outcome {
			t.Fatalf("造 %q 的择优结果：%q %v", outcome, stopped.Outcome(), err)
		}
		fixture.selector.result = stopped
		result, err := fixture.handler.Establish(context.Background(), command)
		if err != nil || result.Outcome() != want || result.Outcome().String() == "" || fixture.translator.calls != 0 || fixture.establisher.calls != 0 {
			t.Errorf("%q → %q %v（翻译 %d 次，建立 %d 次）", outcome, result.Outcome(), err, fixture.translator.calls, fixture.establisher.calls)
		}
	}
}
