package customshttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// RestrictionCatalogueReader 是本端点消费的读口：监管限制与内部合规限制两册的列表读面。
type RestrictionCatalogueReader interface {
	ListRegulatoryRestrictions(
		ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility, limit int, query cataloguepage.Query,
	) (cataloguepage.Result[domain.RegulatoryRestriction], error)
	ListInternalRestrictions(
		ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility, limit int, query cataloguepage.Query,
	) (cataloguepage.Result[domain.InternalRestriction], error)
}

var _ RestrictionCatalogueReader = ports.RestrictionCatalogueRead(nil)

const (
	outcomeRegulatoryRestrictionsListed = "REGULATORY_RESTRICTIONS_LISTED"
	outcomeInternalRestrictionsListed   = "INTERNAL_RESTRICTIONS_LISTED"

	registryRegulatoryRestriction = "regulatory"
	registryInternalRestriction   = "internal"
)

var restrictionPages = map[string]*cataloguepage.Catalogue{
	registryRegulatoryRestriction: ports.RegulatoryRestrictionPages,
	registryInternalRestriction:   ports.InternalRestrictionPages,
}

// NewQueryRestrictionsEndpoint 交回限制查阅的 HTTP 入口（GET /customs-restrictions，按 registry 分两册）。两册不并成一张：两种限制
// 各按自己的依据解除，互不解除，行上没有共用的状态。
func NewQueryRestrictionsEndpoint(intake CatalogueQueryIntake, reader RestrictionCatalogueReader) http.Handler {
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
		values, err := cataloguepage.ParseQuery(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		registry := values.Get("registry")
		catalogue, known := restrictionPages[registry]
		if !known {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		pageQuery, err := catalogue.Decode(values)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		tenant, customers := query.Scope.Tenant(), query.Scope.Customers()

		switch registry {
		case registryRegulatoryRestriction:
			page, err := reader.ListRegulatoryRestrictions(request.Context(), tenant, customers, query.Limit, pageQuery)
			writeRestrictionPage(response, outcomeRegulatoryRestrictionsListed, page, err, query.Limit, regulatoryRestrictionBodyOf)
		case registryInternalRestriction:
			page, err := reader.ListInternalRestrictions(request.Context(), tenant, customers, query.Limit, pageQuery)
			writeRestrictionPage(response, outcomeInternalRestrictionsListed, page, err, query.Limit, internalRestrictionBodyOf)
		}
	})
}

func writeRestrictionPage[Restriction, Body any](
	response http.ResponseWriter,
	outcome string,
	page cataloguepage.Result[Restriction],
	err error,
	limit int,
	bodyOf func(Restriction) Body,
) {
	if err != nil {
		writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		return
	}
	bodies := make([]Body, 0, len(page.Rows))
	for _, restriction := range page.Rows {
		bodies = append(bodies, bodyOf(restriction))
	}
	writeJSON(response, http.StatusOK, map[string]any{"outcome": outcome, "restrictions": bodies, "page": page.Page(limit)})
}

// regulatoryRestrictionBody 的 releasedBy 与 releasedAt 同时在场或同时缺席：缺席即还扣着。
type regulatoryRestrictionBody struct {
	Restriction string   `json:"restriction"`
	Decision    string   `json:"decision"`
	Scope       string   `json:"scope"`
	Constrains  []string `json:"constrains"`
	EffectiveAt string   `json:"effectiveAt"`
	ReleasedBy  string   `json:"releasedBy,omitempty"`
	ReleasedAt  string   `json:"releasedAt,omitempty"`
}

func regulatoryRestrictionBodyOf(restriction domain.RegulatoryRestriction) regulatoryRestrictionBody {
	body := regulatoryRestrictionBody{
		Restriction: restriction.ID().String(),
		Decision:    restriction.Decision().String(),
		Scope:       restriction.Scope().String(),
		Constrains:  wordsOf(restriction.Constrains()),
		EffectiveAt: instant(restriction.EffectiveAt()),
	}
	if release, at, released := restriction.Release(); released {
		body.ReleasedBy, body.ReleasedAt = release.String(), instant(at)
	}
	return body
}

// internalRestrictionBody 逐项带覆盖项开始时的适用性与追加过的决定，不折总状态：一份限制可以只解除一部分。
type internalRestrictionBody struct {
	Restriction string                     `json:"restriction"`
	Source      string                     `json:"source"`
	Basis       string                     `json:"basis"`
	Mode        string                     `json:"mode"`
	DecidedBy   string                     `json:"decidedBy"`
	Condition   string                     `json:"condition"`
	StartedAt   string                     `json:"startedAt"`
	Coverage    []CoverageItemPayload      `json:"coverage"`
	Decisions   []internalRestrictionEntry `json:"decisions"`
}

type internalRestrictionEntry struct {
	Decision  string                `json:"decision"`
	Kind      string                `json:"kind"`
	Covers    []CoverageItemPayload `json:"covers"`
	Evidence  string                `json:"evidence"`
	DecidedBy string                `json:"decidedBy"`
	Authority string                `json:"authority"`
	DecidedAt string                `json:"decidedAt"`
}

func internalRestrictionBodyOf(restriction domain.InternalRestriction) internalRestrictionBody {
	body := internalRestrictionBody{
		Restriction: restriction.ID().String(),
		Source:      restriction.Source().String(),
		Basis:       restriction.Basis().String(),
		Mode:        restriction.Mode().String(),
		DecidedBy:   restriction.DecidedBy().String(),
		Condition:   restriction.Condition().String(),
		StartedAt:   instant(restriction.StartedAt()),
		Coverage:    []CoverageItemPayload{},
		Decisions:   []internalRestrictionEntry{},
	}
	for _, item := range restriction.Coverage() {
		body.Coverage = append(body.Coverage,
			CoverageItemPayload{Scope: item.Scope.String(), Action: item.Action.String(), Standing: item.Standing.String()})
	}
	for _, decision := range restriction.Decisions() {
		entry := internalRestrictionEntry{
			Decision: decision.ID().String(), Kind: decision.Kind().String(), Covers: []CoverageItemPayload{},
			Evidence: decision.Evidence().String(), DecidedBy: decision.DecidedBy().String(),
			Authority: decision.Authority().String(), DecidedAt: instant(decision.At()),
		}
		for _, key := range decision.Covers() {
			entry.Covers = append(entry.Covers, CoverageItemPayload{Scope: key.Scope.String(), Action: key.Action.String()})
		}
		body.Decisions = append(body.Decisions, entry)
	}
	return body
}
