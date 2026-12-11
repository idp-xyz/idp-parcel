package main

import (
	"context"
	"fmt"
	"net/http"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// stalledAcceptanceWiring 装「受理没有跑起来」的读口与「重新受理」命令口（dox/contexts/parcel-shipment.md「受理没有跑起来」）。
// 命令口只记请求，重跑由 parcel-dispatch 的拍子拿同一只接受判断链处理方去做（shipmentapp.RequestAcceptanceRerunHandler 的注释）。
type stalledAcceptanceWiring struct {
	stalled shipmenthttp.StalledAcceptanceQueueReader
	rerun   shipmenthttp.AcceptanceRerunHandler
}

func init() {
	registerEndpoints(endpointFeature[stalledAcceptanceWiring]{
		lines: map[string]endpointLine{
			"/stalled-acceptance-queue":            {method: http.MethodGet, face: operationsReadFace()},
			"/shipment-requests/acceptance-reruns": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionManualReviewCompletion)},
		},
		build: func(sources endpointSources) (stalledAcceptanceWiring, error) {
			views, err := pspostgres.NewShipmentRequestViews(sources.db)
			if err != nil {
				return stalledAcceptanceWiring{}, err
			}
			stalled, err := shipmentapp.NewListStalledAcceptancesHandler(views, systemClock{})
			if err != nil {
				return stalledAcceptanceWiring{}, err
			}
			requests, err := pspostgres.NewShipmentRequests(sources.db)
			if err != nil {
				return stalledAcceptanceWiring{}, err
			}
			reruns, err := pspostgres.NewAcceptanceReruns(sources.db)
			if err != nil {
				return stalledAcceptanceWiring{}, err
			}
			rerun, err := shipmentapp.NewRequestAcceptanceRerunHandler(shipmentapp.RequestAcceptanceRerunDeps{
				Requests: requests,
				Register: reruns,
				Clock:    systemClock{},
			})
			if err != nil {
				return stalledAcceptanceWiring{}, fmt.Errorf("parcel-api: acceptance rerun: %w", err)
			}
			return stalledAcceptanceWiring{
				stalled: stalled,
				rerun:   transactionalAcceptanceRerun{transactor: sources.db.Transactor(), inner: rerun},
			}, nil
		},
		mount: func(channels endpointChannels, wiring stalledAcceptanceWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				{Pattern: "/stalled-acceptance-queue", Handler: shipmenthttp.NewQueryStalledAcceptanceQueueEndpoint(channels.shipmentViews(), wiring.stalled)},
				{Pattern: "/shipment-requests/acceptance-reruns", Handler: shipmenthttp.NewRequestAcceptanceRerunEndpoint(channels.operatorDecisions.shipment, wiring.rerun)},
			}
		},
	})
}

// transactionalAcceptanceRerun 把重新受理请求包进一笔事务：请求册的写口无事务即拒，事务边界归装配点。
type transactionalAcceptanceRerun struct {
	transactor bentoapp.Transactor
	inner      *shipmentapp.RequestAcceptanceRerunHandler
}

func (rerun transactionalAcceptanceRerun) Handle(
	ctx context.Context,
	command shipmentapp.RequestAcceptanceRerunCommand,
) (shipmentapp.RequestAcceptanceRerunResult, error) {
	var result shipmentapp.RequestAcceptanceRerunResult
	err := rerun.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := rerun.inner.Handle(txCtx, command)
		result = handled
		return handleErr
	})
	return result, err
}
