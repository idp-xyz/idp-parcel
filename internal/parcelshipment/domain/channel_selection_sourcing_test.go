package domain_test

import (
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

func sourcingSpec(t *testing.T) domain.ChannelSelectionSourcingSpec {
	t.Helper()
	return domain.ChannelSelectionSourcingSpec{
		Tenant:       mustValue(t, domain.NewTenantID, "tenant-1"),
		Scope:        mustValue(t, domain.NewCommercialScopeReference, "scope-a"),
		Constraint:   domain.ChannelsUnconstrained,
		PricingScope: "SYN-PRICING-SCOPE-LABEL-BUY",
		Candidates: []domain.ChannelCandidateSourcing{{
			Candidate:     mustValue(t, domain.NewChannelCandidateID, "cand-a"),
			Authorization: "SYN-AUTH-A", Agreement: "SYN-AGREEMENT-A", AgreementVersion: "v1",
			BuyPlan: "SYN-PLAN-A", BuyPlanVersion: "v1",
		}},
	}
}

// Covers: dox/contexts/parcel-shipment.md「渠道择优取数登记」的形状门——范围、约束、采购计价范围、被授权人都必给，没有
// 默认；限定时至少点名一个渠道、无约束时不点名；同一渠道、同一候选不重复；候选的指名一格都不能缺。候选可以一个都
// 不登：那个范围只说了约束与计价范围，各候选参选时没有报价表。
func TestAChannelSelectionSourcingIsRegisteredOnlyWithEveryTenantValueNamed(t *testing.T) {
	sourcing, err := domain.NewChannelSelectionSourcing(sourcingSpec(t))
	if err != nil {
		t.Fatalf("成立的登记被拒：%v", err)
	}
	registered, named := sourcing.CandidateSourcing(mustValue(t, domain.NewChannelCandidateID, "cand-a"))
	if !named || registered.Authorization != "SYN-AUTH-A" || registered.BuyPlanVersion != "v1" || sourcing.Constraint() != domain.ChannelsUnconstrained ||
		sourcing.PricingScope() != "SYN-PRICING-SCOPE-LABEL-BUY" {
		t.Fatalf("登记 = %+v", sourcing)
	}
	if _, named := sourcing.CandidateSourcing(mustValue(t, domain.NewChannelCandidateID, "cand-z")); named {
		t.Fatal("没登的候选答成登了")
	}
	following := sourcingSpec(t)
	following.Candidates[0].AgreementVersion, following.Candidates[0].BuyPlanVersion = "", ""
	if followed, err := domain.NewChannelSelectionSourcing(following); err != nil {
		t.Fatalf("两格版本都不登（随协议换版、随价卡调价）的登记被拒：%v", err)
	} else if registered, _ := followed.CandidateSourcing(following.Candidates[0].Candidate); registered.AgreementVersion != "" || registered.BuyPlanVersion != "" {
		t.Fatalf("不登的版本读回成了 %+v", registered)
	}
	bare := sourcingSpec(t)
	bare.Candidates = nil
	if _, err := domain.NewChannelSelectionSourcing(bare); err != nil {
		t.Fatalf("一个候选都不登的登记被拒：%v", err)
	}
	constrained := sourcingSpec(t)
	constrained.Constraint = domain.ChannelsConstrained
	constrained.AllowedChannels = []domain.ChannelCandidateID{mustValue(t, domain.NewChannelCandidateID, "cand-a")}
	if limited, err := domain.NewChannelSelectionSourcing(constrained); err != nil || len(limited.AllowedChannels()) != 1 {
		t.Fatalf("限定一个渠道的登记：%v", err)
	}

	candidateA := mustValue(t, domain.NewChannelCandidateID, "cand-a")
	for name, reshape := range map[string]func(*domain.ChannelSelectionSourcingSpec){
		"no scope":      func(spec *domain.ChannelSelectionSourcingSpec) { spec.Scope = domain.CommercialScopeReference{} },
		"no constraint": func(spec *domain.ChannelSelectionSourcingSpec) { spec.Constraint = "" },
		"unconstrained yet naming one": func(spec *domain.ChannelSelectionSourcingSpec) {
			spec.AllowedChannels = []domain.ChannelCandidateID{candidateA}
		},
		"constrained without a channel": func(spec *domain.ChannelSelectionSourcingSpec) { spec.Constraint = domain.ChannelsConstrained },
		"an allowed channel named twice": func(spec *domain.ChannelSelectionSourcingSpec) {
			spec.Constraint, spec.AllowedChannels = domain.ChannelsConstrained, []domain.ChannelCandidateID{candidateA, candidateA}
		},
		"no pricing scope": func(spec *domain.ChannelSelectionSourcingSpec) { spec.PricingScope = "" },
		"a candidate named twice": func(spec *domain.ChannelSelectionSourcingSpec) {
			spec.Candidates = append(spec.Candidates, spec.Candidates[0])
		},
		"a candidate without a plan":    func(spec *domain.ChannelSelectionSourcingSpec) { spec.Candidates[0].BuyPlan = "" },
		"a candidate without a grant":   func(spec *domain.ChannelSelectionSourcingSpec) { spec.Candidates[0].Authorization = "" },
		"a version with outer blanks":   func(spec *domain.ChannelSelectionSourcingSpec) { spec.Candidates[0].AgreementVersion = "v1 " },
		"a plan version with a control": func(spec *domain.ChannelSelectionSourcingSpec) { spec.Candidates[0].BuyPlanVersion = "v\n1" },
		"a reference with outer blanks": func(spec *domain.ChannelSelectionSourcingSpec) { spec.Candidates[0].Agreement = " SYN-AGREEMENT-A" },
	} {
		spec := sourcingSpec(t)
		reshape(&spec)
		if _, err := domain.NewChannelSelectionSourcing(spec); !errors.Is(err, domain.ErrInvalidChannelSelectionSourcing) {
			t.Errorf("%s: err = %v, want ErrInvalidChannelSelectionSourcing", name, err)
		}
	}
	if _, err := domain.ChannelConstraintKindFromName("ANY"); !errors.Is(err, domain.ErrInvalidChannelSelectionSourcing) {
		t.Fatalf("集合之外的约束词：%v", err)
	}
}

// Covers: 并列裁决只落在一条结论为并列的决定上，点名的必须是那条决定并列的候选之一；依据与裁的人必带。裁决带回它所裁
// 的决定、点名的候选、依据、人与时刻。
func TestATieIsRuledOnlyAmongTheTiedCandidatesOfATiedDecision(t *testing.T) {
	tied, err := domain.FormChannelSelectionDecision(selectionDecisionSpec(t,
		pricedCost(t, "cand-a", "10.00"), pricedCost(t, "cand-b", "10.0"), pricedCost(t, "cand-c", "11.00")))
	if err != nil {
		t.Fatal(err)
	}
	at := selectionDecidedAt.Add(time.Minute)
	ruling, err := domain.RuleChannelTie(tied, mustValue(t, domain.NewChannelCandidateID, "cand-b"), " SYN-BASIS-CAPACITY ", "OPERATOR/SYN-RULER", at)
	if err != nil {
		t.Fatalf("对并列的裁决被拒：%v", err)
	}
	if ruling.Decision() != tied.ID() || ruling.Candidate().String() != "cand-b" || ruling.Basis() != "SYN-BASIS-CAPACITY" ||
		ruling.RuledBy() != "OPERATOR/SYN-RULER" || !ruling.RuledAt().Equal(at) || ruling.Tenant() != tied.Tenant() {
		t.Fatalf("裁决 = %+v", ruling)
	}
	if _, err := domain.RuleChannelTie(tied, mustValue(t, domain.NewChannelCandidateID, "cand-c"), "SYN-BASIS", "OPERATOR/SYN-RULER", at); !errors.Is(err, domain.ErrChannelTieRulingCandidateNotTied) {
		t.Fatalf("点名落选的候选：%v", err)
	}
	if _, err := domain.RuleChannelTie(tied, mustValue(t, domain.NewChannelCandidateID, "cand-z"), "SYN-BASIS", "OPERATOR/SYN-RULER", at); !errors.Is(err, domain.ErrChannelTieRulingCandidateNotTied) {
		t.Fatalf("点名没参选的候选：%v", err)
	}
	for name, attempt := range map[string]func() error{
		"no basis": func() error {
			_, err := domain.RuleChannelTie(tied, mustValue(t, domain.NewChannelCandidateID, "cand-b"), " ", "OPERATOR/SYN-RULER", at)
			return err
		},
		"no ruler": func() error {
			_, err := domain.RuleChannelTie(tied, mustValue(t, domain.NewChannelCandidateID, "cand-b"), "SYN-BASIS", "", at)
			return err
		},
		"no time": func() error {
			_, err := domain.RuleChannelTie(tied, mustValue(t, domain.NewChannelCandidateID, "cand-b"), "SYN-BASIS", "OPERATOR/SYN-RULER", time.Time{})
			return err
		},
	} {
		if err := attempt(); !errors.Is(err, domain.ErrInvalidChannelTieRuling) {
			t.Errorf("%s: err = %v, want ErrInvalidChannelTieRuling", name, err)
		}
	}

	selected, err := domain.FormChannelSelectionDecision(selectionDecisionSpec(t, pricedCost(t, "cand-a", "10.00"), pricedCost(t, "cand-b", "12.00")))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := domain.RuleChannelTie(selected, mustValue(t, domain.NewChannelCandidateID, "cand-a"), "SYN-BASIS", "OPERATOR/SYN-RULER", at); !errors.Is(err, domain.ErrChannelTieRulingWithoutTie) {
		t.Fatalf("对选出了唯一一条的决定裁并列：%v", err)
	}
}
