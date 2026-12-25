package main

import (
	"context"
	"fmt"
	"net/http"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

type trackingSourceEndpointWiring struct {
	registration tfhttp.TrackingSourceEndpointRegistrar
	sources      tfhttp.TrackingSourcesReader
}

func init() {
	registerEndpoints(endpointFeature[trackingSourceEndpointWiring]{
		lines: map[string]endpointLine{
			"/transport-fulfillment-tracking-source-endpoint-registrations": {method: http.MethodPost, face: registryWriteFace()},
			"/transport-fulfillment-tracking-sources":                       {method: http.MethodGet, face: operationsReadFace()},
		},
		build: func(sources endpointSources) (trackingSourceEndpointWiring, error) {
			return buildTrackingSourceEndpoints(sources.db)
		},
		mount: func(channels endpointChannels, wiring trackingSourceEndpointWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				// 轨迹源端点与有效时间规则同一格：登进去之后，拉取节拍（cmd/parcel-dispatch）替这个源此后每一拍去问，挂操作者渠道的
				// 「登记册配置写」能力面。查阅口挂主数据与运营查阅读。两个口自己都不发起出向调用。
				{Pattern: "/transport-fulfillment-tracking-source-endpoint-registrations", Handler: tfhttp.NewRegisterTrackingSourceEndpointEndpoint(channels.operatorRegistries.transport, wiring.registration)},
				{Pattern: "/transport-fulfillment-tracking-sources", Handler: tfhttp.NewQueryTrackingSourcesEndpoint(channels.transportCatalogue(), wiring.sources)},
			}
		},
	})
}

// transactionalTrackingSourceEndpointRegistrar 把一次端点登记包进一笔事务：登记册的写口按框架合同无事务即拒，事务边界归
// 装配点。
type transactionalTrackingSourceEndpointRegistrar struct {
	transactor bentoapp.Transactor
	inner      *tfapp.RegisterTrackingSourceEndpointHandler
}

var _ tfhttp.TrackingSourceEndpointRegistrar = transactionalTrackingSourceEndpointRegistrar{}

func (registrar transactionalTrackingSourceEndpointRegistrar) Register(
	ctx context.Context,
	command tfapp.RegisterTrackingSourceEndpointCommand,
) (tfapp.RegisterTrackingSourceEndpointResult, error) {
	var result tfapp.RegisterTrackingSourceEndpointResult
	err := registrar.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := registrar.inner.Register(txCtx, command)
		if handleErr != nil {
			return handleErr
		}
		result = handled
		return nil
	})
	if err != nil {
		return tfapp.RegisterTrackingSourceEndpointResult{}, err
	}
	return result, nil
}

// buildTrackingSourceEndpoints 装配轨迹源端点的登记与各家源现状的查阅：缝只有登记册与时钟，全接真。
func buildTrackingSourceEndpoints(db *bentopg.DB) (trackingSourceEndpointWiring, error) {
	none := trackingSourceEndpointWiring{}
	pulls, err := tfpostgres.NewTrackingPulls(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: tracking source endpoints: %w", err)
	}
	handler, err := tfapp.NewRegisterTrackingSourceEndpointHandler(tfapp.RegisterTrackingSourceEndpointDeps{Endpoints: pulls, Clock: systemClock{}})
	if err != nil {
		return none, fmt.Errorf("parcel-api: tracking source endpoint registration: %w", err)
	}
	sources, err := tfpostgres.NewTrackingSources(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: tracking sources: %w", err)
	}
	return trackingSourceEndpointWiring{
		registration: transactionalTrackingSourceEndpointRegistrar{transactor: db.Transactor(), inner: handler},
		sources:      sources,
	}, nil
}
