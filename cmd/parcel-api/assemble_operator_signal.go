package main

import (
	"context"
	"errors"
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/cmd/internal/docnumbering"
	veidentity "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/identity"
	vepostgres "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
	visibilityapp "go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	veports "go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// tenantBoundSignalRaiser 按命令上的租户现绑分诊规则，再交信号编排：分诊规则在构造期绑租户，本进程是多租户，与派发进程那一支
// （parcel-dispatch 的 signalsFor）同一个装法——发作期库、发作期与案件标识、案件取号、撞号册与分诊意图都是同一套。
type tenantBoundSignalRaiser struct {
	db   *bentopg.DB
	deps visibilityapp.RaiseSignalDeps
}

func (raiser tenantBoundSignalRaiser) Handle(ctx context.Context, command visibilityapp.RaiseSignalCommand) (visibilityapp.RaiseSignalResult, error) {
	triage, err := vepostgres.NewTriageRules(raiser.db, command.TenantID)
	if err != nil {
		return visibilityapp.RaiseSignalResult{}, err
	}
	deps := raiser.deps
	deps.Triage = triage
	return visibilityapp.NewRaiseSignalHandler(deps).Handle(ctx, command)
}

var _ visibilityapp.SignalRaiser = tenantBoundSignalRaiser{}

// buildOperatorSignalRecorder 装配手工登记异常背后的真编排，整轮在一笔事务里：发作期、分诊结论、案件与分诊意图同生共死。
// 只在没写下任何东西的几格（未决、未受理、认不出包裹）回滚；撞号要提交——命中记在撞号册上等重驱。
func buildOperatorSignalRecorder(
	db *bentopg.DB,
	numbers docnumbering.Components,
) (customsDecisionTransaction[visibilityapp.RecordOperatorSignalCommand, visibilityapp.RecordOperatorSignalResult], error) {
	none := customsDecisionTransaction[visibilityapp.RecordOperatorSignalCommand, visibilityapp.RecordOperatorSignalResult]{}
	episodes, err := vepostgres.NewSignalEpisodes(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: signal episodes: %w", err)
	}
	episodeIdentities, err := veidentity.NewSignalEpisodes()
	if err != nil {
		return none, fmt.Errorf("parcel-api: signal episode identities: %w", err)
	}
	caseIdentities, err := veidentity.NewExceptionCases()
	if err != nil {
		return none, fmt.Errorf("parcel-api: exception case identities: %w", err)
	}
	if numbers.Assigner == nil {
		return none, errors.New("parcel-api: operator signals need the document numbering components")
	}
	caseNumbers, err := vepostgres.NewDocumentNumbers(db, numbers.Assigner)
	if err != nil {
		return none, fmt.Errorf("parcel-api: exception case document numbers: %w", err)
	}
	collisions, err := vepostgres.NewCaseNumberingCollisions(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: case numbering collisions: %w", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: outbox store: %w", err)
	}
	clock := systemClock{}
	handoff, err := vepostgres.NewOutboxTriageHandoff(db, store, clock)
	if err != nil {
		return none, fmt.Errorf("parcel-api: triage handoff: %w", err)
	}
	var parcels veports.TrackedParcelLookup = episodes
	recorder, err := visibilityapp.NewRecordOperatorSignalHandler(visibilityapp.RecordOperatorSignalDeps{
		Parcels: parcels,
		Signals: tenantBoundSignalRaiser{db: db, deps: visibilityapp.RaiseSignalDeps{
			Episodes:    episodes,
			Identities:  episodeIdentities,
			Cases:       caseIdentities,
			CaseNumbers: caseNumbers,
			Collisions:  collisions,
			Downstream:  handoff,
			Clock:       clock,
		}},
		Clock: clock,
	})
	if err != nil {
		return none, fmt.Errorf("parcel-api: record operator signal: %w", err)
	}
	return customsDecisionTransaction[visibilityapp.RecordOperatorSignalCommand, visibilityapp.RecordOperatorSignalResult]{
		transactor: db.Transactor(),
		handle:     recorder.Handle,
		rollBack: func(result visibilityapp.RecordOperatorSignalResult) bool {
			switch result.Outcome() {
			case visibilityapp.OperatorSignalUndecided, visibilityapp.OperatorSignalNotAccepted, visibilityapp.OperatorSignalParcelNotTracked:
				return true
			default:
				return false
			}
		},
	}, nil
}
