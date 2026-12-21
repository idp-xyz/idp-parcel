package main

import (
	"context"
	"fmt"
	"net/http"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	pricinghttp "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/http"
	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	pricingapp "go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

type pricingSeriesScheduleWiring struct {
	registrar pricinghttp.SeriesPublicationScheduleRegistrar
}

func init() {
	registerEndpoints(endpointFeature[pricingSeriesScheduleWiring]{
		lines: map[string]endpointLine{
			"/pricing-reference-series-schedule-registrations": {method: http.MethodPost, face: registryWriteFace()},
		},
		build: func(sources endpointSources) (pricingSeriesScheduleWiring, error) {
			return buildPricingSeriesSchedules(sources.db)
		},
		mount: func(channels endpointChannels, wiring pricingSeriesScheduleWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				{Pattern: "/pricing-reference-series-schedule-registrations", Handler: pricinghttp.NewRegisterSeriesPublicationScheduleEndpoint(channels.operatorRegistries.pricing, wiring.registrar)},
			}
		},
	})
}

// transactionalSeriesScheduleRegistration 把一次登记包进一笔事务：写口无事务即拒，读最新一版与追加一版要在同一笔里。
type transactionalSeriesScheduleRegistration struct {
	transactor bentoapp.Transactor
	inner      *pricingapp.RegisterSeriesPublicationScheduleHandler
}

var _ pricinghttp.SeriesPublicationScheduleRegistrar = transactionalSeriesScheduleRegistration{}

func (registration transactionalSeriesScheduleRegistration) Handle(
	ctx context.Context,
	command pricingapp.RegisterSeriesPublicationScheduleCommand,
) (pricingapp.RegisterSeriesPublicationScheduleResult, error) {
	var result pricingapp.RegisterSeriesPublicationScheduleResult
	err := registration.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		var handleErr error
		result, handleErr = registration.inner.Handle(txCtx, command)
		return handleErr
	})
	if err != nil {
		return pricingapp.RegisterSeriesPublicationScheduleResult{}, err
	}
	return result, nil
}

func buildPricingSeriesSchedules(db *bentopg.DB) (pricingSeriesScheduleWiring, error) {
	schedules, err := pppostgres.NewSeriesPublicationSchedules(db)
	if err != nil {
		return pricingSeriesScheduleWiring{}, fmt.Errorf("parcel-api: series publication schedules: %w", err)
	}
	register, err := pricingapp.NewRegisterSeriesPublicationScheduleHandler(schedules, systemClock{})
	if err != nil {
		return pricingSeriesScheduleWiring{}, fmt.Errorf("parcel-api: series publication schedule registration: %w", err)
	}
	return pricingSeriesScheduleWiring{
		registrar: transactionalSeriesScheduleRegistration{transactor: db.Transactor(), inner: register},
	}, nil
}
