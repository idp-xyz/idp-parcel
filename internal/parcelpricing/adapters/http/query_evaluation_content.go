package pricinghttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// EvaluationContentReader 是评价列表与详情两口装载评价的读口。
type EvaluationContentReader interface {
	FindByIDs(ctx context.Context, tenant domain.TenantID, ids []domain.EvaluationID) ([]domain.PricingEvaluation, error)
}

var _ EvaluationContentReader = ports.EvaluationContents(nil)

const (
	outcomeEvaluationFound = "EVALUATION_FOUND"
	// outcomeEvaluationNotFound：本租户册上没有这一份，含别的租户的——越权探针与真不存在同答（ADR-0029）。
	outcomeEvaluationNotFound = "NOT_FOUND"
)

// NewQueryEvaluationContentEndpoint 交回一份评价的全部内容（GET /pricing-evaluations/{evaluationId}）：算的是哪件货、照什么算、
// 用了哪张价卡、每笔费用、怎么算的、为什么没算成。争议复核与对账靠它；它只读册上那一份，不重算。
func NewQueryEvaluationContentEndpoint(intake PricingCatalogueIntake, reader EvaluationContentReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		query, err := intake.IntakeCatalogueQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		// 查询串封闭：这一口什么键都不认，带一个 tenant 来就是以为自己能指定租户。
		if values, err := cataloguepage.ParseQuery(request.URL.RawQuery); err != nil || len(values) > 0 {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		id, err := domain.NewEvaluationID(request.PathValue("evaluationId"))
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		found, err := reader.FindByIDs(request.Context(), query.Scope.Tenant(), []domain.EvaluationID{id})
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		if len(found) == 0 {
			writeJSON(response, http.StatusOK, evaluationContentResponse{Outcome: outcomeEvaluationNotFound})
			return
		}
		content := evaluationContentBodyOf(found[0])
		writeJSON(response, http.StatusOK, evaluationContentResponse{Outcome: outcomeEvaluationFound, Evaluation: &content})
	})
}

type evaluationContentResponse struct {
	Outcome    string                 `json:"outcome"`
	Evaluation *evaluationContentBody `json:"evaluation,omitempty"`
}

// evaluationFactsBody 是一份评价给人看的头几样，列表逐行带、详情也带：哪件货、哪边的价、哪张价卡、收多少。合计只在完成时有，
// 别的状态缺席而不是零。
type evaluationFactsBody struct {
	Subject   *evaluationSubjectBody `json:"subject,omitempty"`
	Direction string                 `json:"direction"`
	Plan      planReferenceBody      `json:"plan"`
	Scope     string                 `json:"scope"`
	BasisAt   string                 `json:"basisAt"`
	Weight    measureBody            `json:"weight"`
	// WeightSource 是这个重量按哪一种事实给的（申报的、实测的）：同一件货先按申报算、量过再算一次，几笔的差别就在这里。没有
	// 声明来源的缺席。
	WeightSource string              `json:"weightSource,omitempty"`
	Total        *moneyBody          `json:"total,omitempty"`
	Issues       []estimateIssueBody `json:"issues"`
}

type evaluationSubjectBody struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
}

func evaluationFactsBodyOf(evaluation domain.PricingEvaluation) evaluationFactsBody {
	estimate := estimateEvaluationBodyOf(evaluation)
	input, plan := evaluation.Input(), evaluation.PlanReference()
	body := evaluationFactsBody{
		Direction: estimate.Direction,
		Plan:      planReferenceBody{ID: plan.ID(), Version: plan.Version()},
		Scope:     input.Scope().String(),
		BasisAt:   rfc3339(input.BusinessAt()),
		Weight:    measureBody{Value: input.ActualWeight().Value().String(), Unit: string(input.ActualWeight().Unit())},
		Total:     estimate.Total,
		Issues:    estimate.Issues,
	}
	for _, fact := range input.FactReferences() {
		if kind := fact.Reference().Kind(); kind == domain.ArtifactActualMeasurement || kind == domain.ArtifactDeclaredMeasurement {
			body.WeightSource = string(kind)
		}
	}
	if subject, declared := input.Subject(); declared {
		body.Subject = &evaluationSubjectBody{Kind: string(subject.Kind()), ID: subject.Reference()}
	}
	return body
}

// evaluationContentBody 在头几样之外，把费用行、解释与版本清单照试算那一口的形状交出，再加这一份冻结的计价输入：两口说的是同一种
// 东西，页面用同一套读法。
type evaluationContentBody struct {
	evaluationFactsBody
	EvaluationID   string               `json:"evaluationId"`
	Status         string               `json:"status"`
	Evidence       string               `json:"evidence"`
	Purpose        string               `json:"purpose"`
	SemanticDigest string               `json:"semanticDigest"`
	ChargeLines    []estimateChargeBody `json:"chargeLines"`
	Explanation    []string             `json:"explanation"`
	Manifest       []manifestEntryBody  `json:"manifest"`
	ServiceProduct string               `json:"serviceProduct,omitempty"`
	Input          evaluationInputBody  `json:"input"`
	// PricedWeight 是进位之后、据以查表的那一个重量，不是实重。
	PricedWeight *measureBody `json:"pricedWeight,omitempty"`
	// ReplayOf 只在这一份是回放时有：它重现的是哪一份。
	ReplayOf string `json:"replayOf,omitempty"`
}

type measureBody struct {
	Value string `json:"value"`
	Unit  string `json:"unit"`
}

// evaluationInputBody 是冻结在评价里的那几样事实，不是此刻的事实：之后改过申报、重新量过，这里仍是当时算的那一份。
type evaluationInputBody struct {
	// Sides 由长到短；没给尺寸、或按几件合计算的，缺席。
	Sides      []string `json:"sides,omitempty"`
	LengthUnit string   `json:"lengthUnit,omitempty"`
	// Pieces 是合在一起算的几件；单件缺席。
	Pieces      []string         `json:"pieces,omitempty"`
	PostalRoute *postalRouteBody `json:"postalRoute,omitempty"`
	// MemberRoutes 是合在一起运的几件邮编不同时各自的路线，去过重；与 PostalRoute 至多有一样。两样都没有才是没带邮编。
	MemberRoutes []postalRouteBody `json:"memberRoutes,omitempty"`
	Zone         string            `json:"zone,omitempty"`
	RemoteTier   string            `json:"remoteTier,omitempty"`
	// ZoneTable 与 RemoteTable 是照邮编查出那一格的对照表；直接给了分区的没有。
	ZoneTable          *planReferenceBody `json:"zoneTable,omitempty"`
	RemoteTable        *planReferenceBody `json:"remoteTable,omitempty"`
	AddressNature      string             `json:"addressNature,omitempty"`
	SettlementCurrency string             `json:"settlementCurrency,omitempty"`
}

type postalRouteBody struct {
	Origin      string `json:"origin"`
	Destination string `json:"destination"`
}

func evaluationContentBodyOf(evaluation domain.PricingEvaluation) evaluationContentBody {
	estimate := estimateEvaluationBodyOf(evaluation)
	body := evaluationContentBody{
		evaluationFactsBody: evaluationFactsBodyOf(evaluation),
		EvaluationID:        estimate.EvaluationID,
		Status:              estimate.Status,
		Evidence:            estimate.Evidence,
		Purpose:             estimate.Purpose,
		SemanticDigest:      estimate.SemanticDigest,
		ChargeLines:         estimate.ChargeLines,
		Explanation:         estimate.Explanation,
		Manifest:            estimate.Manifest,
		ServiceProduct:      estimate.ServiceProduct,
		Input:               evaluationInputBodyOf(evaluation.Input()),
	}
	if weight, priced := evaluation.PricingWeight(); priced {
		body.PricedWeight = &measureBody{Value: weight.RoundedWeight().Value().String(), Unit: string(weight.RoundedWeight().Unit())}
	}
	if original, replayed := evaluation.ReplayOf(); replayed {
		body.ReplayOf = original.String()
	}
	return body
}

func evaluationInputBodyOf(input domain.PricingInputSnapshot) evaluationInputBody {
	body := evaluationInputBody{Zone: input.Zone()}
	if dimensions, declared := input.Dimensions(); declared {
		body.Sides = []string{dimensions.LongestSide().Value().String(), dimensions.SecondLongestSide().Value().String(), dimensions.ShortestSide().Value().String()}
		body.LengthUnit = string(dimensions.Unit())
	}
	if members, aggregate := input.Members(); aggregate {
		for _, member := range members.Members() {
			body.Pieces = append(body.Pieces, member.String())
		}
	}
	if route, declared := input.PostalRoute(); declared {
		body.PostalRoute = &postalRouteBody{Origin: route.Origin(), Destination: route.Destination()}
	}
	for _, route := range input.MemberRoutes() {
		body.MemberRoutes = append(body.MemberRoutes, postalRouteBody{Origin: route.Origin(), Destination: route.Destination()})
	}
	// 分区与偏远档位多半是照邮编从在用目录解出来的，不是谁填的；没解出来的不写，原因在问题项里。
	for _, reading := range input.CatalogueReadings() {
		value, resolved := reading.Value()
		if !resolved {
			continue
		}
		table := &planReferenceBody{ID: reading.Reference().ID(), Version: reading.Reference().Version()}
		switch reading.Kind() {
		case domain.CatalogueKindZone:
			body.Zone, body.ZoneTable = value.String(), table
		case domain.CatalogueKindRemoteTier:
			body.RemoteTier, body.RemoteTable = value.String(), table
		}
	}
	if nature, declared := input.AddressNature(); declared {
		body.AddressNature = nature.String()
	}
	if currency, declared := input.SettlementCurrency(); declared {
		body.SettlementCurrency = currency.String()
	}
	return body
}

// evaluationsOf 装载这一页的评价。成批读不成就逐份再读一次：册上有一份读不出，不该让同一页的别的几份也看不见；读不出的那一份
// 不在答复里，由列表照实标出来。
func evaluationsOf(ctx context.Context, reader EvaluationContentReader, tenant domain.TenantID, rows []ports.EvaluationCatalogueRow) map[string]domain.PricingEvaluation {
	ids := make([]domain.EvaluationID, 0, len(rows))
	for _, row := range rows {
		if id, err := domain.NewEvaluationID(row.EvaluationID); err == nil {
			ids = append(ids, id)
		}
	}
	found := make(map[string]domain.PricingEvaluation, len(ids))
	keep := func(evaluations []domain.PricingEvaluation) {
		for _, evaluation := range evaluations {
			found[evaluation.ID().String()] = evaluation
		}
	}
	batch, err := reader.FindByIDs(ctx, tenant, ids)
	if err == nil {
		keep(batch)
		return found
	}
	for _, id := range ids {
		if one, err := reader.FindByIDs(ctx, tenant, []domain.EvaluationID{id}); err == nil {
			keep(one)
		}
	}
	return found
}
