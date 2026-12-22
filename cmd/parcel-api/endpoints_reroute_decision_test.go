package main

import (
	"context"
	"errors"

	nrapplication "go.idp.xyz/idp-parcel/internal/networkrouting/application"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

func init() {
	registerUnwired(rerouteDecisionWiring{decider: unwiredRerouteDecision{}, suggestions: unwiredRerouteSuggestions{}, notJudged: unwiredRerouteSuggestions{}})
}

type unwiredRerouteDecision struct{}

func (unwiredRerouteDecision) Decide(context.Context, nrapplication.DecideRerouteCommand) (nrapplication.DecideRerouteResult, error) {
	return nrapplication.DecideRerouteResult{}, errOrchestrationNotWired
}

type unwiredRerouteSuggestions struct{}

func (unwiredRerouteSuggestions) ListRerouteSuggestions(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.RerouteSuggestionCatalogueRow], error) {
	return cataloguepage.Result[ports.RerouteSuggestionCatalogueRow]{}, errors.New("parcel-api: reroute suggestion catalogue not wired")
}

func (unwiredRerouteSuggestions) ListReassessmentsNotJudged(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.ReassessmentNotJudgedRow], error) {
	return cataloguepage.Result[ports.ReassessmentNotJudgedRow]{}, errors.New("parcel-api: reassessments not judged catalogue not wired")
}
