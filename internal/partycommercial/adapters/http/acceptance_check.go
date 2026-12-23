package commercialhttp

import (
	"context"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// AcceptanceCheckRecord 是一个客户账户按它此刻作数的那一版接单依据核对出来的结果，一个在用的服务产品一条。没登接单依据的账户不在里面。
type AcceptanceCheckRecord struct {
	CustomerAccountID string
	KeyVersion        int
	Results           []AcceptanceCheckResult
}

// AcceptanceCheckResult 说一个产品的依据找得齐找不齐。ServiceProduct 为空是接单依据不要服务产品，或范围里没有在用的产品。
type AcceptanceCheckResult struct {
	ServiceProduct string
	Closure        domain.CommercialClosure
}

// AcceptanceCheckReader 按 at 这一刻核对。account 点名一个账户就只核它，空串核这个租户的全部账户。
type AcceptanceCheckReader interface {
	CheckAcceptance(ctx context.Context, tenant domain.TenantID, account string, at time.Time) ([]AcceptanceCheckRecord, error)
}

// acceptanceCheckAccountParam 把核对收窄到一个账户：录单时只问选中的那一户，不必把别人的一起算一遍。
const acceptanceCheckAccountParam = "customerAccountId"

const outcomeAcceptanceChecksListed = "ACCEPTANCE_CHECKS_LISTED"

type acceptanceCheckListResponse struct {
	Outcome   string                `json:"outcome"`
	CheckedAt string                `json:"checkedAt"`
	Checks    []acceptanceCheckBody `json:"checks"`
}

type acceptanceCheckBody struct {
	CustomerAccountID string                      `json:"customerAccountId"`
	KeyVersion        int                         `json:"keyVersion"`
	Results           []acceptanceCheckResultBody `json:"results"`
}

type acceptanceCheckResultBody struct {
	ServiceProduct string `json:"serviceProduct,omitempty"`
	// Resolution 是解析结局的原词；依据没找齐时 Adopted 是空的，领域不交出解了一半的结果。
	Resolution  string                `json:"resolution"`
	Reason      string                `json:"reason,omitempty"`
	Adopted     []acceptanceBasisBody `json:"adopted"`
	Missing     []string              `json:"missing"`
	Conflicting []string              `json:"conflicting"`
	// AwaitingContract 是要先有合同才能去找的那几种：合同没找到，它们还没有问过。
	AwaitingContract []string `json:"awaitingContract"`
}

type acceptanceBasisBody struct {
	Kind     string `json:"kind"`
	ObjectID string `json:"objectId"`
	Version  string `json:"version"`
}

func NewQueryAcceptanceChecksEndpoint(intake CommercialCatalogueIntake, reader AcceptanceCheckReader, now func() time.Time) http.Handler {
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
		at := now()
		records, err := reader.CheckAcceptance(request.Context(), query.Scope.Tenant(),
			request.URL.Query().Get(acceptanceCheckAccountParam), at)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]acceptanceCheckBody, 0, len(records))
		for _, record := range records {
			body := acceptanceCheckBody{CustomerAccountID: record.CustomerAccountID, KeyVersion: record.KeyVersion, Results: make([]acceptanceCheckResultBody, 0, len(record.Results))}
			for _, result := range record.Results {
				body.Results = append(body.Results, acceptanceCheckResultBodyOf(result))
			}
			bodies = append(bodies, body)
		}
		writeJSON(response, http.StatusOK, acceptanceCheckListResponse{Outcome: outcomeAcceptanceChecksListed, CheckedAt: rfc3339(at), Checks: bodies})
	})
}

func acceptanceCheckResultBodyOf(result AcceptanceCheckResult) acceptanceCheckResultBody {
	body := acceptanceCheckResultBody{
		ServiceProduct:   result.ServiceProduct,
		Resolution:       result.Closure.Outcome().String(),
		Reason:           result.Closure.Reason().String(),
		Adopted:          []acceptanceBasisBody{},
		Missing:          kindNames(result.Closure.UnresolvedBases()),
		Conflicting:      kindNames(result.Closure.ConflictingBases()),
		AwaitingContract: kindNames(result.Closure.PremiseUnresolvedBases()),
	}
	for _, adopted := range result.Closure.Adopted() {
		body.Adopted = append(body.Adopted, acceptanceBasisBody{
			Kind:     adopted.Kind().String(),
			ObjectID: adopted.Version().ObjectID().String(),
			Version:  adopted.Version().Version().String(),
		})
	}
	return body
}

func kindNames(kinds []domain.CommercialObjectKind) []string {
	names := make([]string, 0, len(kinds))
	for _, kind := range kinds {
		names = append(names, kind.String())
	}
	return names
}
