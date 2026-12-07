package application_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// 本文件钉指名试算：运营在试算页指定一版已登记的价卡，不按范围选卡。同一范围下按协议或渠道各取一张的成本卡，按范围试算
// 只会答适用冲突，指名才试得了某一张。

func namedCardHandler(t *testing.T, plans *planLoaderDouble, cards *applicablePriceCardsDouble) *application.FormEstimateEvaluationsHandler {
	t.Helper()
	handler, err := application.NewFormEstimateEvaluationsHandler(application.FormEstimateEvaluationsDeps{
		PriceCards: cards,
		InForce:    &priceCardResolverDouble{},
		Clock:      fixedClock{at: estimateBasisAt},
		Plans:      plans,
	})
	if err != nil {
		t.Fatalf("handler: %v", err)
	}
	return handler
}

func namedCommand(t *testing.T, plan domain.PricingPlanVersion) application.FormEstimateEvaluationsCommand {
	t.Helper()
	command := estimateCommand(t)
	command.Scope, command.Direction = domain.PricingScopeID{}, ""
	reference := plan.Reference()
	command.Plan = &reference
	return command
}

// Covers: 指名的卡照常评价：范围与方向取卡上的，按范围装载那一口一次都不问；结果只有这一格，与按范围选出这张卡时同一份评价。
func TestANamedCardIsEstimatedWithoutSelectingByScope(t *testing.T) {
	plan := minimalPlan(t)
	plans := &planLoaderDouble{byReference: map[string]domain.PricingPlanVersion{plan.Reference().ID() + "@" + plan.Reference().Version(): plan}}
	cards := &applicablePriceCardsDouble{}

	result, err := namedCardHandler(t, plans, cards).Handle(context.Background(), namedCommand(t, plan))
	if err != nil || result.Outcome != application.EstimateEvaluationsFormed || len(result.Candidates) != 1 {
		t.Fatalf("result = %+v err = %v", result, err)
	}
	candidate := result.Candidates[0]
	if candidate.Answer != application.EstimateCandidateEvaluated || candidate.Plan != plan.Reference() ||
		candidate.Evaluation.Status() != domain.EvaluationCompleted || candidate.Evaluation.Evidence() != domain.EvidenceSynthetic {
		t.Fatalf("candidate = %+v status %s", candidate, candidate.Evaluation.Status())
	}
	if cards.calls != 0 || plans.calls != 1 {
		t.Fatalf("按范围装载 %d 次、按引用读回 %d 次，want 0 与 1", cards.calls, plans.calls)
	}

	byScope := newEstimateHandler(t, &applicablePriceCardsDouble{plans: []domain.PricingPlanVersion{plan}})
	selected, err := byScope.Handle(context.Background(), estimateCommand(t))
	if err != nil || selected.Candidates[0].Evaluation.SemanticDigest() != candidate.Evaluation.SemanticDigest() {
		t.Fatalf("指名与按范围选出同一张卡应得同一份评价：err %v", err)
	}
}

// Covers: 指名时不许再带范围、方向或服务产品（取卡上的，另给的只可能与卡一致或相抵）；没装读回口答不受理；那一版不在册答
// 未配置；读回口出错答未决。
func TestANamedCardRefusesWhatItCannotUse(t *testing.T) {
	plan := minimalPlan(t)
	present := &planLoaderDouble{byReference: map[string]domain.PricingPlanVersion{plan.Reference().ID() + "@" + plan.Reference().Version(): plan}}

	withScope := namedCommand(t, plan)
	withScope.Scope = mustValue(t, domain.NewPricingScopeID, "scope-1")
	withDirection := namedCommand(t, plan)
	withDirection.Direction = domain.PricingDirectionSell
	withProduct := namedCommand(t, plan)
	withProduct.ServiceProduct = mustValue(t, domain.NewServiceProductReference, "SYN-PROD-CN-SG-FBA")
	for name, command := range map[string]application.FormEstimateEvaluationsCommand{
		"带范围": withScope, "带方向": withDirection, "带服务产品": withProduct,
	} {
		result, err := namedCardHandler(t, present, &applicablePriceCardsDouble{}).Handle(context.Background(), command)
		if err != nil || result.Outcome != application.EstimateNotAccepted {
			t.Fatalf("%s：%s err %v，want 不受理", name, result.Outcome, err)
		}
	}

	unwired := newEstimateHandler(t, &applicablePriceCardsDouble{})
	if result, _ := unwired.Handle(context.Background(), namedCommand(t, plan)); result.Outcome != application.EstimateNotAccepted {
		t.Fatalf("没装读回口：%s", result.Outcome)
	}
	absent := namedCardHandler(t, &planLoaderDouble{}, &applicablePriceCardsDouble{})
	if result, _ := absent.Handle(context.Background(), namedCommand(t, plan)); result.Outcome != application.EstimatePriceCardNotConfigured {
		t.Fatalf("不在册：%s", result.Outcome)
	}
	broken := namedCardHandler(t, &planLoaderDouble{err: errors.New("register unreachable")}, &applicablePriceCardsDouble{})
	if result, _ := broken.Handle(context.Background(), namedCommand(t, plan)); result.Outcome != application.EstimateUndecided ||
		result.Reason != application.EstimatePriceCardLoadUnavailable {
		t.Fatalf("读回口出错：%s %s", result.Outcome, result.Reason)
	}
}
