package pricinghttp

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

const outcomePriceCardVersionNumberingRead = "PRICE_CARD_VERSION_NUMBERING_READ"

// NewQueryPriceCardVersionNumberingEndpoint 交回「这个定价方案下一版叫什么」的 HTTP 入口
// （GET /pricing-price-cards/version-numbering?id=<定价方案标识>）。
//
// 版本号由系统排、不由人起：新建价卡与改出新版的表单不摆可填的版本一格，照这里答的 `nextVersion` 送。排法只在领域一处
// （domain.NextPriceCardVersion），管理台与对接方读同一个答案。带着号进来的载体（上传的 Excel、JSON 登记）照旧按
// 它自己写的号收——那是迁移与对接的路，这里只管页面上新起的版本。
//
// 方案在不在册都答 200 加同一个 outcome：还没有任何一版的方案，答的就是它的第一版。`replacesPendingDraft` 为真表示
// 下一版上已有一份没批准的草稿，照这个号再存一次是替换它——那是草稿册本来的规则，这里只是说出来。`takenVersions`
// 是已占住的号；它不分页，一个方案的版数是人发出来的，不会多。查询串封闭，只认 id 恰一个值；跨租户读到的是空方案。
func NewQueryPriceCardVersionNumberingEndpoint(intake PricingCatalogueIntake, reader ports.PriceCardVersionLabelRead) http.Handler {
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
		planID, err := decodePriceCardVersionNumberingQuery(request)
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		labels, err := reader.PriceCardVersionLabels(request.Context(), query.Scope.Tenant(), planID)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		next := domain.NextPriceCardVersion(labels.Taken)
		body := priceCardVersionNumberingResponse{
			Outcome:       outcomePriceCardVersionNumberingRead,
			PlanID:        planID,
			NextVersion:   next,
			TakenVersions: append(make([]string, 0, len(labels.Taken)), labels.Taken...),
		}
		for _, pending := range labels.Pending {
			if pending == next {
				body.ReplacesPendingDraft = true
			}
		}
		writeJSON(response, http.StatusOK, body)
	})
}

func decodePriceCardVersionNumberingQuery(request *http.Request) (string, error) {
	values, err := url.ParseQuery(request.URL.RawQuery)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	for key := range values {
		if key != priceCardContentIDParameter {
			return "", fmt.Errorf("%w: unknown query parameter %q", ErrMalformedRequest, key)
		}
	}
	planID, err := singleQueryValue(values, priceCardContentIDParameter)
	if err != nil {
		return "", err
	}
	// 方案标识的形状与登记口同一条：非空、不带首尾空白（domain.NewVersionReferenceWithFingerprint 对 id 的那一半）。
	if planID == "" || strings.TrimSpace(planID) != planID {
		return "", fmt.Errorf("%w: plan id is blank or padded", ErrMalformedRequest)
	}
	return planID, nil
}

type priceCardVersionNumberingResponse struct {
	Outcome              string   `json:"outcome"`
	PlanID               string   `json:"planId"`
	NextVersion          string   `json:"nextVersion"`
	ReplacesPendingDraft bool     `json:"replacesPendingDraft"`
	TakenVersions        []string `json:"takenVersions"`
}
