package nodeopshttp

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
)

const outcomePreAdviceWindowsListed = "PRE_ADVICE_WINDOWS_LISTED"

type preAdviceWindowsResponse struct {
	Outcome string                   `json:"outcome"`
	Windows []preAdviceWindowDetails `json:"windows"`
}

// NewQueryPreAdviceWindowsEndpoint 交回预报有效时窗册的运营查阅读（GET /node-operations-pre-advice-windows）。时窗是租户取值，不带
// 哪家客户，看得见运营查阅面的人都读得到整册；没登过答 200 + []，页面据此说还没定。
func NewQueryPreAdviceWindowsEndpoint(intake CatalogueQueryIntake, catalogue ports.PreAdviceWindowCatalogue) http.Handler {
	return scopeReadEndpoint(intake, func(response http.ResponseWriter, request *http.Request, query CatalogueQuery) {
		windows, err := catalogue.ListPreAdviceWindows(request.Context(), query.Scope.Tenant())
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		body := preAdviceWindowsResponse{Outcome: outcomePreAdviceWindowsListed, Windows: make([]preAdviceWindowDetails, 0, len(windows))}
		for _, window := range windows {
			body.Windows = append(body.Windows, windowBody(window))
		}
		writeJSON(response, http.StatusOK, body)
	})
}
