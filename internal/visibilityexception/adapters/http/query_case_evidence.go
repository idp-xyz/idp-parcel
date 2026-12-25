package visibilityhttp

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

const (
	outcomeCaseEvidenceListed   = "CASE_EVIDENCE_LISTED"
	outcomeCaseEvidenceCaseGone = "CASE_NOT_FOUND"
)

// NewQueryCaseEvidenceEndpoint 交出一件异常案件引用的各项证据（GET /exception-case-evidence?case=）。案件不在册与它的包裹不在
// 看得见的客户里同答一声没有。材料本体不在本产品里，交出的只有案件上管它叫什么、来源、指纹、评价与披露版本。
func NewQueryCaseEvidenceEndpoint(intake OperationsTrackingIntake, reader CaseReviewReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		scope, ok := operationsReadScope(response, request, intake)
		if !ok {
			return
		}
		id, err := domain.NewCaseID(request.URL.Query().Get("case"))
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		rows, found, err := reader.ListCaseEvidence(request.Context(), scope.Tenant(), scope.Customers(), id)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		if !found {
			writeJSON(response, http.StatusOK, caseEvidenceResponse{Outcome: outcomeCaseEvidenceCaseGone})
			return
		}
		bodies := make([]caseEvidenceBody, 0, len(rows))
		for _, row := range rows {
			body := caseEvidenceBody{
				EvidenceID: row.EvidenceID, Label: row.Label, CitedBy: row.CitedBy, CitedAt: catalogueInstant(row.CitedAt),
				Provider: row.Provider, ContentDigest: row.ContentDigest, SubmittedAt: catalogueInstant(row.SubmittedAt),
				Appraisal: row.Appraisal, AppraisalBasis: row.AppraisalBasis, AppraisedBy: row.AppraisedBy,
			}
			if row.AppraisedAt != nil {
				body.AppraisedAt = catalogueInstant(*row.AppraisedAt)
			}
			for _, version := range row.Disclosures {
				body.Disclosures = append(body.Disclosures, evidenceDisclosureBody{
					Scope: version.Scope, RedactedDigest: version.RedactedDigest, PreparedAt: catalogueInstant(version.PreparedAt),
				})
			}
			bodies = append(bodies, body)
		}
		writeJSON(response, http.StatusOK, caseEvidenceResponse{Outcome: outcomeCaseEvidenceListed, Evidence: bodies})
	})
}

type caseEvidenceResponse struct {
	Outcome  string             `json:"outcome"`
	Evidence []caseEvidenceBody `json:"evidence"`
}

type caseEvidenceBody struct {
	EvidenceID     string                   `json:"evidenceId"`
	Label          string                   `json:"label"`
	CitedBy        string                   `json:"citedBy"`
	CitedAt        string                   `json:"citedAt"`
	Provider       string                   `json:"provider"`
	ContentDigest  string                   `json:"contentDigest"`
	SubmittedAt    string                   `json:"submittedAt"`
	Appraisal      string                   `json:"appraisal"`
	AppraisalBasis string                   `json:"appraisalBasis,omitempty"`
	AppraisedBy    string                   `json:"appraisedBy,omitempty"`
	AppraisedAt    string                   `json:"appraisedAt,omitempty"`
	Disclosures    []evidenceDisclosureBody `json:"disclosures,omitempty"`
}

type evidenceDisclosureBody struct {
	Scope          string `json:"scope"`
	RedactedDigest string `json:"redactedDigest"`
	PreparedAt     string `json:"preparedAt"`
}
