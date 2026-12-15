package commercialhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

const outcomeCommercialVersionNumberingRead = "COMMERCIAL_VERSION_NUMBERING_READ"

// CommercialVersionLabelReader 读一个商业对象上各版本号的占用情况。
type CommercialVersionLabelReader interface {
	CommercialVersionLabels(
		ctx context.Context,
		tenant domain.TenantID,
		kind domain.CommercialObjectKind,
		objectID domain.CommercialObjectID,
	) (ports.CommercialVersionLabels, error)
}

// NewQueryCommercialVersionNumberingEndpoint 交回「这个对象下一版叫什么」的 HTTP 入口
// （GET /commercial-version-numbering/{kind}/{objectId}）。
//
// 版本号由系统排、不由人起：发布表单不摆版本号一格，照这里答的 `nextVersion` 送。排法只在领域一处
// （domain.NextCommercialVersionLabel），管理台与对接方读同一个答案，不各排各的。
//
// 对象在不在册都答 200 加同一个 outcome：还没有任何一版的对象，答的就是它的第一版。`replacesPendingDraft` 为真
// 表示下一版上已有一份待批准的录入，照这个号再存一次是替换它——那是载体册本来的规则，这里只是说出来。
// `takenVersions` 是已占住的号，给表单说「已有哪几版」用；它不分页，一个对象的版数是人发出来的，不会多。
// 类别按领域原词判（`PRICE_RULE`，不是目录页签用的 `PRICE_POLICY`），类别或标识不合法答 400；跨租户读到的是空对象。
func NewQueryCommercialVersionNumberingEndpoint(intake CommercialCatalogueIntake, reader CommercialVersionLabelReader) http.Handler {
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
		// 路径参数在 Intake 之后读，理由同 NewQueryCommercialVersionEndpoint。
		kind, known := domain.CommercialObjectKindNamed(request.PathValue(versionKindPathValue))
		objectID, objectErr := domain.NewCommercialObjectID(request.PathValue(versionObjectIDPathValue))
		if !known || objectErr != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		labels, err := reader.CommercialVersionLabels(request.Context(), query.Scope.Tenant(), kind, objectID)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		next, err := domain.NextCommercialVersionLabel(labels.Taken)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		body := commercialVersionNumberingResponse{
			Outcome:       outcomeCommercialVersionNumberingRead,
			Kind:          kind.String(),
			ObjectID:      objectID.String(),
			NextVersion:   next.String(),
			TakenVersions: make([]string, 0, len(labels.Taken)),
		}
		for _, label := range labels.Taken {
			body.TakenVersions = append(body.TakenVersions, label.String())
		}
		for _, label := range labels.Pending {
			if label == next {
				body.ReplacesPendingDraft = true
			}
		}
		writeJSON(response, http.StatusOK, body)
	})
}

type commercialVersionNumberingResponse struct {
	Outcome              string   `json:"outcome"`
	Kind                 string   `json:"kind"`
	ObjectID             string   `json:"objectId"`
	NextVersion          string   `json:"nextVersion"`
	ReplacesPendingDraft bool     `json:"replacesPendingDraft"`
	TakenVersions        []string `json:"takenVersions"`
}
