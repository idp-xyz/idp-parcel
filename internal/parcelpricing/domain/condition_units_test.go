package domain_test

import (
	"errors"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// 本文件钉判定条件的跨单位比较（condition_units.go）：拒收、条件最低重量、附加费的条件拿实重或三边比卡上的阈值，
// 单位不同时按目录的精确系数换到阈值的单位、按精确值比较；系数记在评价上，重放只认条件这两种量的记录。

func weightRefusalPlan(t testing.TB, threshold string, unit domain.WeightUnit) domain.PricingPlanVersion {
	t.Helper()
	condition, err := domain.NewWeightFeatureCondition(domain.FeatureActualWeight, domain.ComparisonGreaterThan, weight(t, threshold, unit))
	if err != nil {
		t.Fatalf("weight condition: %v", err)
	}
	refusal, err := domain.NewExclusionRule("heavy-refusal", "单件超重不收（合成）", leafTrigger(t, condition))
	if err != nil {
		t.Fatalf("exclusion: %v", err)
	}
	structures, err := (domain.PricingPlanStructures{}).WithExclusionRules(refusal)
	if err != nil {
		t.Fatalf("structures: %v", err)
	}
	return planWithStructures(t, structures)
}

func conditionSteps(evaluation domain.PricingEvaluation) []domain.UnitConversionStep {
	var steps []domain.UnitConversionStep
	for _, step := range evaluation.UnitConversions() {
		if step.Quantity() == domain.ConvertedConditionWeight || step.Quantity() == domain.ConvertedConditionDimensions {
			steps = append(steps, step)
		}
	}
	return steps
}

func frozenEvaluation(t testing.TB, id string, plan domain.PricingPlanVersion, input domain.PricingInputSnapshot, recorded []domain.UnitConversionStep) domain.PricingEvaluation {
	t.Helper()
	request, err := domain.NewEvaluationRequest(mustValue(t, domain.NewEvaluationID, id), plan, input, domain.EvidenceSynthetic)
	if err != nil {
		t.Fatalf("evaluation request: %v", err)
	}
	return domain.EvaluatePricing(request.WithRecordedUnitConversions(recorded))
}

// Covers: 包裹按磅称、卡按千克写「超 5 千克不收」：11.1 磅精确折 5.034875307 千克，拒收；11 磅折 4.98951607 千克，照常计价。
// 换算记成条件实重一条，解释里写明原值、换算值与系数。
func TestAPoundParcelIsJudgedAgainstAKilogramRefusal(t *testing.T) {
	plan := weightRefusalPlan(t, "5", domain.WeightUnitKilogram)

	refused := evaluate(t, "eval-cond-refused", plan, unitInput(t, "11.1", domain.WeightUnitPound, nil))
	if refused.Status() != domain.EvaluationUnratable || refused.Issues()[0].Code() != "EXCLUDED_BY_RATE_CARD" {
		t.Fatalf("status %s issues %v", refused.Status(), issueCodes(refused))
	}
	steps := conditionSteps(refused)
	if len(steps) != 1 || steps[0].FromUnit() != "LB" || steps[0].ToUnit() != "KG" || steps[0].Factor() != "0.45359237" ||
		!steps[0].Exact() || steps[0].Converted()[0].String() != "5.034875307" {
		t.Fatalf("condition steps = %+v", steps)
	}
	if !explanationHas(refused, "判定条件换算：实重 11.1 LB 换成 5.034875307 KG 再与阈值比较（系数 0.45359237，精确）") {
		t.Fatalf("解释没写条件换算：%v", refused.Explanation())
	}

	passed := evaluate(t, "eval-cond-passed", plan, unitInput(t, "11", domain.WeightUnitPound, nil))
	if passed.Status() != domain.EvaluationCompleted || totalOf(t, passed) != "10" {
		t.Fatalf("status %s issues %v", passed.Status(), issueCodes(passed))
	}
	if len(conditionSteps(passed)) != 1 || len(passed.UnitConversions()) != 2 {
		t.Fatalf("计价重量与条件各记一条，得到 %+v", passed.UnitConversions())
	}
}

// Covers: 反方向的系数不是有限小数（1 千克 = 100000000/45359237 磅）：卡写「超 11 磅不收」，4.98951607 千克恰是 11 磅，
// 不超；多 0.00000001 千克就超。比较用精确值，边界上不因截断误判；记录里的换算值只截到 16 位供人读。
func TestAKilogramParcelOnAPoundRefusalIsComparedExactlyAtTheBoundary(t *testing.T) {
	plan := weightRefusalPlan(t, "11", domain.WeightUnitPound)

	atLimit := evaluate(t, "eval-cond-at-limit", plan, unitInput(t, "4.98951607", domain.WeightUnitKilogram, nil))
	if atLimit.Status() == domain.EvaluationUnratable {
		t.Fatalf("恰等于 11 磅的件被拒收：%v", atLimit.Explanation())
	}
	if step := conditionSteps(atLimit); len(step) != 1 || !step[0].Exact() || step[0].Converted()[0].String() != "11" {
		t.Fatalf("condition steps = %+v", step)
	}

	over := evaluate(t, "eval-cond-over", plan, unitInput(t, "4.98951608", domain.WeightUnitKilogram, nil))
	if over.Status() != domain.EvaluationUnratable {
		t.Fatalf("超过 11 磅的件没被拒收：%s %v", over.Status(), issueCodes(over))
	}
	step := conditionSteps(over)[0]
	if step.Exact() || step.Places() != 16 || step.Factor() != "100000000/45359237" {
		t.Fatalf("step = exact %v places %d factor %s", step.Exact(), step.Places(), step.Factor())
	}
}

// Covers: 尺寸按厘米量、超长费按英寸写「最长边超 48 英寸」：122 厘米折 48.03… 英寸收费，121.92 厘米恰是 48 英寸不收。
func TestCentimetreSidesAreJudgedAgainstAnInchSurcharge(t *testing.T) {
	plan := planWithStructures(t, standaloneSurcharges(t, surchargeRule(t, "oversize", "OVERSIZE_SURCHARGE", "48", "5")))

	long := dimensions(t, "122", "30", "20", domain.LengthUnitCentimeter)
	charged := evaluate(t, "eval-cond-long", plan, unitInput(t, "1", domain.WeightUnitKilogram, &long))
	if totalOf(t, charged) != "15" || !hasChargeCode(charged, "OVERSIZE_SURCHARGE") {
		t.Fatalf("total %s lines %v", totalOf(t, charged), charged.ChargeLines())
	}
	steps := conditionSteps(charged)
	if len(steps) != 1 || steps[0].Quantity() != domain.ConvertedConditionDimensions || steps[0].Factor() != "50/127" {
		t.Fatalf("condition steps = %+v", steps)
	}

	exact := dimensions(t, "121.92", "30", "20", domain.LengthUnitCentimeter)
	if total := totalOf(t, evaluate(t, "eval-cond-exact", plan, unitInput(t, "1", domain.WeightUnitKilogram, &exact))); total != "10" {
		t.Fatalf("恰等于 48 英寸也收了超长费：total %s", total)
	}
}

// Covers: R40 的形状——拒收按厘米写「最长边超 274 厘米」、包裹按英寸量：108 英寸是 274.32 厘米，拒收；107.87 英寸是
// 273.9898 厘米，照常计价。
func TestAnInchSideIsJudgedAgainstACentimetreLimitThroughTheEvaluation(t *testing.T) {
	condition, err := domain.NewLengthFeatureCondition(domain.FeatureLongestSide, domain.ComparisonGreaterThan, length(t, "274", domain.LengthUnitCentimeter))
	if err != nil {
		t.Fatalf("condition: %v", err)
	}
	refusal, err := domain.NewExclusionRule("over-274cm", "最长边超 274 厘米不收（合成）", leafTrigger(t, condition))
	if err != nil {
		t.Fatalf("exclusion: %v", err)
	}
	structures, err := (domain.PricingPlanStructures{}).WithExclusionRules(refusal)
	if err != nil {
		t.Fatalf("structures: %v", err)
	}
	plan := planWithStructures(t, structures)

	long := dimensions(t, "108", "30", "20", domain.LengthUnitInch)
	if refused := evaluate(t, "eval-r40-long", plan, unitInput(t, "1", domain.WeightUnitKilogram, &long)); refused.Status() != domain.EvaluationUnratable {
		t.Fatalf("108 英寸没被拒收：%s %v", refused.Status(), issueCodes(refused))
	}
	shorter := dimensions(t, "107.87", "30", "20", domain.LengthUnitInch)
	if passed := evaluate(t, "eval-r40-short", plan, unitInput(t, "1", domain.WeightUnitKilogram, &shorter)); passed.Status() != domain.EvaluationCompleted {
		t.Fatalf("107.87 英寸被拒收：%s %v", passed.Status(), issueCodes(passed))
	}
}

// Covers: 体积条件同样换算：卡写「体积超 1728 立方英寸」，30.48 厘米的立方恰是 1728 立方英寸不收，30.49 厘米收。
func TestCentimetreSidesAreJudgedAgainstACubicInchVolume(t *testing.T) {
	threshold, err := domain.NewVolume(decimal(t, "1728"), domain.LengthUnitInch)
	if err != nil {
		t.Fatalf("volume: %v", err)
	}
	condition, err := domain.NewVolumeFeatureCondition(domain.FeatureVolume, domain.ComparisonGreaterThan, threshold)
	if err != nil {
		t.Fatalf("volume condition: %v", err)
	}
	rule, err := domain.NewSurchargeRule("bulky", mustValue(t, domain.NewChargeCode, "BULKY_SURCHARGE"), "bulky", domain.ChargeEffectAdd,
		leafTrigger(t, condition), fixedAmountCalculation(t, "3"))
	if err != nil {
		t.Fatalf("surcharge: %v", err)
	}
	plan := planWithStructures(t, standaloneSurcharges(t, rule))

	cube := dimensions(t, "30.48", "30.48", "30.48", domain.LengthUnitCentimeter)
	if total := totalOf(t, evaluate(t, "eval-cond-cube", plan, unitInput(t, "1", domain.WeightUnitKilogram, &cube))); total != "10" {
		t.Fatalf("恰等于 1728 立方英寸也收了：total %s", total)
	}
	bigger := dimensions(t, "30.49", "30.48", "30.48", domain.LengthUnitCentimeter)
	if total := totalOf(t, evaluate(t, "eval-cond-bigger", plan, unitInput(t, "1", domain.WeightUnitKilogram, &bigger))); total != "13" {
		t.Fatalf("超过 1728 立方英寸没收：total %s", total)
	}
}

// Covers: 重放与快照往返得同一个结论；冻结而没有条件这一路的记录——换算接入之前在条件上答过单位不一致的评价——
// 仍答单位不一致，即便记录里有计价重量那一路同一对单位的系数。
func TestConditionConversionsReplayAndOldMismatchesStayMismatches(t *testing.T) {
	plan := weightRefusalPlan(t, "5", domain.WeightUnitKilogram)
	input := unitInput(t, "11.1", domain.WeightUnitPound, nil)
	original := evaluate(t, "eval-cond-replay", plan, input)

	replay, err := domain.ReplayPricingEvaluation(mustValue(t, domain.NewEvaluationID, "eval-cond-replay-2"), original, plan, domain.EvidenceSynthetic)
	if err != nil || replay.Status() != original.Status() || replay.SemanticDigest() != original.SemanticDigest() {
		t.Fatalf("replay = %s %v err %v", replay.Status(), issueCodes(replay), err)
	}
	raw, err := domain.MarshalEvaluationSnapshot(original)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	restored, err := domain.RehydrateEvaluationSnapshot(raw)
	if err != nil || len(conditionSteps(restored)) != 1 {
		t.Fatalf("rehydrate: %v steps %+v", err, restored.UnitConversions())
	}
	again, err := domain.ReplayPricingEvaluation(mustValue(t, domain.NewEvaluationID, "eval-cond-replay-3"), restored, plan, domain.EvidenceSynthetic)
	if err != nil || again.SemanticDigest() != original.SemanticDigest() {
		t.Fatalf("读回后重放 = %s err %v", again.Status(), err)
	}

	tampered := strings.Replace(string(raw), `"original":[{"coefficient":"111","scale":1}]`, `"original":[{"coefficient":"112","scale":1}]`, 1)
	if tampered == string(raw) {
		t.Fatalf("篡改没有生效，快照形状变了：%s", raw)
	}
	if _, err := domain.RehydrateEvaluationSnapshot([]byte(tampered)); !errors.Is(err, domain.ErrEvaluationSnapshotInvalid) {
		t.Fatalf("原值与输入对不上的条件记录应在读回时被拒，得到 %v", err)
	}

	legacy := frozenEvaluation(t, "eval-cond-legacy", plan, input, nil)
	if legacy.Status() != domain.EvaluationConflict || legacy.Issues()[0].Code() != "WEIGHT_UNIT_MISMATCH" {
		t.Fatalf("冻结且没有记录 = %s %v", legacy.Status(), issueCodes(legacy))
	}
	completed := evaluate(t, "eval-cond-pricing-only", plan, unitInput(t, "11", domain.WeightUnitPound, nil))
	var pricingOnly []domain.UnitConversionStep
	for _, step := range completed.UnitConversions() {
		if step.Quantity() == domain.ConvertedActualWeight {
			pricingOnly = append(pricingOnly, step)
		}
	}
	if len(pricingOnly) != 1 {
		t.Fatalf("fixture: pricing steps %+v", completed.UnitConversions())
	}
	stillLegacy := frozenEvaluation(t, "eval-cond-pricing-only", plan, unitInput(t, "11", domain.WeightUnitPound, nil), pricingOnly)
	if stillLegacy.Status() != domain.EvaluationConflict || stillLegacy.Issues()[0].Code() != "WEIGHT_UNIT_MISMATCH" {
		t.Fatalf("只有计价重量那一路的记录 = %s %v", stillLegacy.Status(), issueCodes(stillLegacy))
	}
}

// Covers: 单位一致的条件一步不多走：不记换算、解释不多一行、快照不出 unitConversions 键。
func TestASameUnitConditionIsUntouched(t *testing.T) {
	plan := weightRefusalPlan(t, "5", domain.WeightUnitKilogram)
	evaluation := evaluate(t, "eval-cond-same", plan, unitInput(t, "6", domain.WeightUnitKilogram, nil))
	if evaluation.Status() != domain.EvaluationUnratable || len(evaluation.UnitConversions()) != 0 || explanationHas(evaluation, "判定条件换算") {
		t.Fatalf("status %s conversions %v explanation %v", evaluation.Status(), evaluation.UnitConversions(), evaluation.Explanation())
	}
	raw, err := domain.MarshalEvaluationSnapshot(evaluation)
	if err != nil || strings.Contains(string(raw), "unitConversions") {
		t.Fatalf("快照 err=%v，不该带 unitConversions：%s", err, raw)
	}
}
