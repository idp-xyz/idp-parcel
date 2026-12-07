package pricinghttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// ReferenceCatalogueListingReader 是参考目录登记册端点消费的读口。
type ReferenceCatalogueListingReader interface {
	ListReferenceCatalogues(ctx context.Context, tenant domain.TenantID, limit int) ([]ports.ReferenceCatalogueListingRow, error)
}

var _ ReferenceCatalogueListingReader = ports.ReferenceCatalogueListing(nil)

const outcomeReferenceCataloguesListed = "REFERENCE_CATALOGUES_LISTED"

// NewQueryReferenceCataloguesEndpoint 交回计价参考目录登记册查阅的 HTTP 入口（GET /pricing-reference-catalogues）。一个租户的
// 分区表与偏远档位表以十计，不分页；每版带整版映射，复核的人要逐条对着承运商的原表核。没有「在用」键，判据同序列目录。
func NewQueryReferenceCataloguesEndpoint(intake PricingCatalogueIntake, reader ReferenceCatalogueListingReader) http.Handler {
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
		rows, err := reader.ListReferenceCatalogues(request.Context(), query.Scope.Tenant(), query.Limit)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]referenceCatalogueBody, 0, len(rows))
		for _, row := range rows {
			bodies = append(bodies, referenceCatalogueBodyOf(row))
		}
		writeJSON(response, http.StatusOK, referenceCatalogueListResponse{Outcome: outcomeReferenceCataloguesListed, Catalogues: bodies})
	})
}

type referenceCatalogueListResponse struct {
	Outcome    string                   `json:"outcome"`
	Catalogues []referenceCatalogueBody `json:"catalogues"`
}

// referenceCatalogueBody 的键名照登记载荷（ReferenceCataloguePayload），页面拿它预填「更正此版本」不必换名。止点、更正与
// 最近一次复核按在场与否给键。
type referenceCatalogueBody struct {
	CatalogueID         string                           `json:"catalogueId"`
	CatalogueVersion    string                           `json:"catalogueVersion"`
	Kind                string                           `json:"kind"`
	SourceIdentifier    string                           `json:"sourceIdentifier"`
	Registrant          string                           `json:"registrant"`
	Origin              ReferenceCatalogueOriginPayload  `json:"origin"`
	PrefixLength        int                              `json:"prefixLength"`
	Entries             []ReferenceCatalogueEntryPayload `json:"entries"`
	EffectiveFrom       string                           `json:"effectiveFrom"`
	EffectiveTo         string                           `json:"effectiveTo,omitempty"`
	PriorVersion        string                           `json:"priorVersion,omitempty"`
	CorrectionBasis     string                           `json:"correctionBasis,omitempty"`
	ContentDigest       string                           `json:"contentDigest"`
	RegisteredAt        string                           `json:"registeredAt"`
	ReviewCount         int                              `json:"reviewCount"`
	ApprovedReviewCount int                              `json:"approvedReviewCount"`
	LastReview          *referenceCatalogueReviewBody    `json:"lastReview,omitempty"`
}

type referenceCatalogueReviewBody struct {
	ReviewedAt string `json:"reviewedAt"`
	Decision   string `json:"decision"`
	Reviewer   string `json:"reviewer"`
	Basis      string `json:"basis"`
}

func referenceCatalogueBodyOf(row ports.ReferenceCatalogueListingRow) referenceCatalogueBody {
	registration := row.Registration
	origin := registration.Origin()
	period := registration.Period()
	body := referenceCatalogueBody{
		CatalogueID:         registration.Reference().ID(),
		CatalogueVersion:    registration.Reference().Version(),
		Kind:                registration.Kind().String(),
		SourceIdentifier:    registration.SourceIdentifier(),
		Registrant:          registration.Registrant(),
		Origin:              ReferenceCatalogueOriginPayload{Scope: string(origin.Scope()), Prefixes: origin.Prefixes()},
		PrefixLength:        registration.PrefixLength(),
		Entries:             make([]ReferenceCatalogueEntryPayload, 0, len(registration.Entries())),
		EffectiveFrom:       rfc3339(period.StartsAt()),
		ContentDigest:       registration.ContentDigest(),
		RegisteredAt:        rfc3339(row.RegisteredAt),
		ReviewCount:         row.ReviewCount,
		ApprovedReviewCount: row.ApprovedReviewCount,
	}
	if !period.EndsAt().IsZero() {
		body.EffectiveTo = rfc3339(period.EndsAt())
	}
	if prior, basis, corrected := registration.Correction(); corrected {
		body.PriorVersion = prior.Version()
		body.CorrectionBasis = basis
	}
	for _, entry := range registration.Entries() {
		body.Entries = append(body.Entries, ReferenceCatalogueEntryPayload{Prefix: entry.Prefix(), Value: entry.Value().String()})
	}
	if row.HasReview {
		body.LastReview = &referenceCatalogueReviewBody{
			ReviewedAt: rfc3339(row.LastReviewedAt),
			Decision:   row.LastReviewDecision,
			Reviewer:   row.LastReviewer,
			Basis:      row.LastReviewBasis,
		}
	}
	return body
}
