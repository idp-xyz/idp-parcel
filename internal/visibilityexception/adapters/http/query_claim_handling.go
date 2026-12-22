package visibilityhttp

import (
	"context"
	"net/http"
	"slices"
	"time"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// 本文件是办理一项索赔的两个读口：这一项的全貌（GET /claim-handling），与替客户登记之前这件包裹能怎么登（GET /claim-entry-options）。

const (
	outcomeClaimDescribed          = "CLAIM_DESCRIBED"
	outcomeClaimNotFound           = "CLAIM_NOT_FOUND"
	outcomeClaimEntryOptionsListed = "CLAIM_ENTRY_OPTIONS_LISTED"
	outcomeParcelNotAttributed     = "PARCEL_NOT_ATTRIBUTED"
)

// ClaimHandlingReader 交出一项索赔的全貌。只读：审核在读出来的那一份上试算，不落库。
type ClaimHandlingReader interface {
	DescribeClaim(ctx context.Context, tenant domain.TenantID, claim domain.ClaimReference) (application.ClaimDescription, bool, error)
}

type ClaimEntryOptionsReader interface {
	Options(ctx context.Context, tenant domain.TenantID, parcel domain.TrackedParcelReference) (application.ClaimEntryOptions, bool, error)
}

func NewQueryClaimHandlingEndpoint(intake OperationsTrackingIntake, reader ClaimHandlingReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		scope, ok := operationsReadScope(response, request, intake)
		if !ok {
			return
		}
		query := request.URL.Query()
		claim, err := claimDecisionPayload{Batch: query.Get("batch"), Item: query.Get("item")}.reference()
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		description, found, err := reader.DescribeClaim(request.Context(), scope.Tenant(), claim)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		// 别家客户的索赔同没有这一项一样答。
		if !found || !scope.Customers().Sees(description.Claim.Customer.String()) {
			writeJSON(response, http.StatusOK, claimHandlingResponse{Outcome: outcomeClaimNotFound})
			return
		}
		description.Related = slices.DeleteFunc(slices.Clone(description.Related), func(related application.RelatedClaim) bool {
			return !scope.Customers().Sees(related.Claim.Customer.String())
		})
		writeJSON(response, http.StatusOK, claimHandlingBodyOf(description))
	})
}

func NewQueryClaimEntryOptionsEndpoint(intake OperationsTrackingIntake, reader ClaimEntryOptionsReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		scope, ok := operationsReadScope(response, request, intake)
		if !ok {
			return
		}
		parcel, err := domain.NewTrackedParcelReference(request.URL.Query().Get("parcel"))
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		options, attributed, err := reader.Options(request.Context(), scope.Tenant(), parcel)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		if !attributed || !scope.Customers().Sees(options.Customer.String()) {
			writeJSON(response, http.StatusOK, claimEntryOptionsResponse{Outcome: outcomeParcelNotAttributed})
			return
		}
		body := claimEntryOptionsResponse{
			Outcome:              outcomeClaimEntryOptionsListed,
			Customer:             options.Customer.String(),
			Contracts:            make([]claimScopeOptionBody, 0, len(options.Scopes)),
			ApplicantsRegistered: options.ApplicantsRegistered,
			Applicants:           append([]string{}, options.Applicants...),
		}
		for _, scope := range options.Scopes {
			body.Contracts = append(body.Contracts, claimScopeOptionBody{
				Contract: scope.Contract, RuleVersion: scope.RuleVersion, CoveredKinds: append([]string{}, scope.CoveredKinds...),
			})
		}
		writeJSON(response, http.StatusOK, body)
	})
}

// operationsReadScope 是本文件两口共用的前半段：方法门与运营查阅读的准入。第二个返回值为假即答复已经写出。
func operationsReadScope(response http.ResponseWriter, request *http.Request, intake OperationsTrackingIntake) (domain.OperationsQueryScope, bool) {
	if request.Method != http.MethodGet {
		response.Header().Set("Allow", http.MethodGet)
		writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
		return domain.OperationsQueryScope{}, false
	}
	query, err := intake.IntakeOperationsQuery(request.Context(), request)
	if err != nil {
		writeOperationsIntakeProblem(response, err)
		return domain.OperationsQueryScope{}, false
	}
	return query.Scope, true
}

type claimEntryOptionsResponse struct {
	Outcome              string                 `json:"outcome"`
	Customer             string                 `json:"customer,omitempty"`
	Contracts            []claimScopeOptionBody `json:"contracts,omitempty"`
	ApplicantsRegistered bool                   `json:"applicantsRegistered"`
	Applicants           []string               `json:"applicants,omitempty"`
}

type claimScopeOptionBody struct {
	Contract     string   `json:"contract"`
	RuleVersion  string   `json:"ruleVersion"`
	CoveredKinds []string `json:"coveredKinds"`
}

// claimHandlingResponse 是一项索赔的全貌。claim 与列表那一行同形状；checks 在资格未定局时是此刻现核的、定了局是当时留底的；proposal
// 与 review 说此刻往下办会得到什么，各自只在轮到那一步时在场。
type claimHandlingResponse struct {
	Outcome         string                    `json:"outcome"`
	Claim           *claimItemBody            `json:"claim,omitempty"`
	DeadlineHistory []string                  `json:"deadlineHistory,omitempty"`
	Checks          []claimCheckBody          `json:"checks,omitempty"`
	Proposal        *claimProposalBody        `json:"proposal,omitempty"`
	Review          *claimReviewProposalBody  `json:"review,omitempty"`
	Receipts        []claimReceiptEntryBody   `json:"receipts,omitempty"`
	Records         []claimHandlingRecordBody `json:"records,omitempty"`
	Related         []claimItemBody           `json:"related,omitempty"`
}

type claimReferenceBody struct {
	Batch string `json:"batch"`
	Item  string `json:"item"`
}

type claimCheckBody struct {
	Dimension   string               `json:"dimension"`
	Outcome     string               `json:"outcome"`
	Finding     string               `json:"finding"`
	RuleVersion string               `json:"ruleVersion,omitempty"`
	StartEvent  string               `json:"startEvent,omitempty"`
	StartedAt   string               `json:"startedAt,omitempty"`
	Deadline    string               `json:"deadline,omitempty"`
	Required    []string             `json:"required,omitempty"`
	Missing     []string             `json:"missing,omitempty"`
	Others      []claimReferenceBody `json:"others,omitempty"`
	RuledBy     string               `json:"ruledBy,omitempty"`
	// Rulings 是此刻可以由人裁定成哪几种，空即不归人裁。
	Rulings []string `json:"rulings,omitempty"`
}

type claimProposalBody struct {
	Outcome      string `json:"outcome"`
	Reason       string `json:"reason,omitempty"`
	Screen       string `json:"screen,omitempty"`
	SupplementBy string `json:"supplementBy,omitempty"`
}

type claimReviewProposalBody struct {
	Deadline    string `json:"deadline,omitempty"`
	RuleVersion string `json:"ruleVersion,omitempty"`
	Reason      string `json:"reason,omitempty"`
}

type claimReceiptEntryBody struct {
	Material   string `json:"material"`
	ReceivedAt string `json:"receivedAt"`
	ReceivedBy string `json:"receivedBy"`
	RevokedBy  string `json:"revokedBy,omitempty"`
	RevokedAt  string `json:"revokedAt,omitempty"`
}

type claimHandlingRecordBody struct {
	Action      string               `json:"action"`
	Note        string               `json:"note,omitempty"`
	Screen      string               `json:"screen,omitempty"`
	Checks      []claimCheckBody     `json:"checks,omitempty"`
	Ruling      string               `json:"ruling,omitempty"`
	Against     []claimReferenceBody `json:"against,omitempty"`
	Conclusion  string               `json:"conclusion,omitempty"`
	Deadline    string               `json:"deadline,omitempty"`
	RuleVersion string               `json:"ruleVersion,omitempty"`
	RecordedBy  string               `json:"recordedBy"`
	RecordedAt  string               `json:"recordedAt"`
}

func claimHandlingBodyOf(description application.ClaimDescription) claimHandlingResponse {
	claim := claimItemBodyOf(claimRowOf(description.Claim, description.Stage, description.Compensation))
	body := claimHandlingResponse{Outcome: outcomeClaimDescribed, Claim: &claim}
	for _, deadline := range description.Claim.DeadlineHistory {
		body.DeadlineHistory = append(body.DeadlineHistory, catalogueInstant(deadline.Deadline))
	}
	for _, view := range description.Checks {
		check := claimCheckBodyOf(view.ClaimCheck)
		for _, ruling := range view.Rulings {
			check.Rulings = append(check.Rulings, ruling.String())
		}
		body.Checks = append(body.Checks, check)
	}
	if proposal := description.Proposal; proposal != nil {
		body.Proposal = &claimProposalBody{
			Outcome: proposal.Outcome.String(), Reason: proposal.Reason.String(),
			Screen: proposal.Screen.String(), SupplementBy: presentInstant(proposal.SupplementBy),
		}
	}
	if review := description.Review; review != nil {
		body.Review = &claimReviewProposalBody{
			Deadline: presentInstant(review.Deadline), RuleVersion: review.RuleVersion, Reason: review.Reason.String(),
		}
	}
	for _, receipt := range description.Receipts {
		body.Receipts = append(body.Receipts, claimReceiptEntryBody{
			Material: receipt.Material, ReceivedAt: catalogueInstant(receipt.ReceivedAt), ReceivedBy: receipt.ReceivedBy,
			RevokedBy: receipt.RevokedBy, RevokedAt: presentInstant(receipt.RevokedAt),
		})
	}
	for _, record := range description.Records {
		entry := claimHandlingRecordBody{
			Action: record.Action.String(), Note: record.Note, Screen: record.Screen.String(), Ruling: record.Ruling.String(),
			Against: claimReferenceBodies(record.Against), Conclusion: record.Conclusion.String(), Deadline: presentInstant(record.Deadline),
			RuleVersion: record.RuleVersion, RecordedBy: record.RecordedBy, RecordedAt: catalogueInstant(record.RecordedAt),
		}
		for _, check := range record.Checks {
			entry.Checks = append(entry.Checks, claimCheckBodyOf(check))
		}
		body.Records = append(body.Records, entry)
	}
	for _, related := range description.Related {
		body.Related = append(body.Related, claimItemBodyOf(claimRowOf(related.Claim, related.Stage, related.Compensation)))
	}
	return body
}

func claimCheckBodyOf(check domain.ClaimCheck) claimCheckBody {
	return claimCheckBody{
		Dimension: check.Dimension.String(), Outcome: check.Outcome.String(), Finding: check.Finding,
		RuleVersion: check.RuleVersion, StartEvent: check.StartEvent,
		StartedAt: presentInstant(check.StartedAt), Deadline: presentInstant(check.Deadline),
		Required: check.Required, Missing: check.Missing, Others: claimReferenceBodies(check.Others), RuledBy: check.RuledBy,
	}
}

func claimReferenceBodies(references []domain.ClaimReference) []claimReferenceBody {
	var bodies []claimReferenceBody
	for _, reference := range references {
		bodies = append(bodies, claimReferenceBody{Batch: reference.Batch.String(), Item: reference.Item.String()})
	}
	return bodies
}

// presentInstant 把零值答成空串，让那一格整键缺席，不交出一个公元元年。
func presentInstant(value time.Time) string {
	if value.IsZero() {
		return ""
	}
	return catalogueInstant(value)
}

// claimRowOf 把领域快照折成列表那一行，单项页与列表同一个形状。
func claimRowOf(
	claim domain.ClaimItemSnapshot,
	stage domain.ClaimStage,
	compensation domain.ClaimCompensation,
) ports.ClaimItemCatalogueRow {
	row := ports.ClaimItemCatalogueRow{
		Batch:             claim.Batch.String(),
		ItemID:            claim.ID.String(),
		Customer:          claim.Customer.String(),
		Applicant:         claim.Applicant.String(),
		Contract:          claim.Contract.String(),
		Target:            claim.Target.String(),
		Kind:              claim.Kind.String(),
		SubmittedAt:       claim.SubmittedAt,
		Revision:          claim.Revision,
		Screen:            claim.Screen.String(),
		ScreenBasis:       claim.ScreenBasis,
		DeadlineVersions:  int64(len(claim.DeadlineHistory)),
		Conclusion:        claim.Conclusion.String(),
		ConcludedAt:       instantPointer(claim.ConcludedAt),
		ReviewBy:          instantPointer(claim.ReviewBy),
		PriorConclusion:   claim.PriorConclusion.String(),
		Withdrawn:         claim.Withdrawn,
		WithdrawnAt:       instantPointer(claim.WithdrawnAt),
		Stage:             stage.String(),
		ConclusionVersion: claim.ConclusionVersion,
	}
	row.CompensationCurrency, row.CompensationMinor = compensation.Amount()
	if number, numbered := claim.DocumentNumber.Number(); numbered {
		row.DocumentNumber = number
	} else {
		row.DocumentNumberAbsence = string(claim.DocumentNumber.Absence())
	}
	if claim.Screen == domain.ClaimAwaitingSupplement {
		row.MissingMaterials = claim.Supplement.MissingMaterials.String()
		row.SupplementScope = claim.Supplement.Scope.String()
		row.SupplementNotice = claim.Supplement.Notice.String()
		row.SupplementDeadline = instantPointer(claim.Supplement.Deadline)
	}
	return row
}

func instantPointer(value time.Time) *time.Time {
	if value.IsZero() {
		return nil
	}
	return &value
}
