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

type pricingChargeCodeWiring struct {
	registrar pricinghttp.ChargeCodeRegistrar
	list      pricinghttp.ChargeCodeListReader
}

func init() {
	registerEndpoints(endpointFeature[pricingChargeCodeWiring]{
		lines: map[string]endpointLine{
			"/pricing-charge-code-registrations": {method: http.MethodPost, face: registryWriteFace()},
			"/pricing-charge-codes":              {method: http.MethodGet, face: operationsReadFace()},
		},
		build: func(sources endpointSources) (pricingChargeCodeWiring, error) {
			return buildPricingChargeCodes(sources.db)
		},
		mount: func(channels endpointChannels, wiring pricingChargeCodeWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				// 代码目录由财务在「账务 → 费用代码」页维护，数据归计价保管，登记挂计价的登记册 Intake；授予按能力面给，
				// 与结算参数同是登记册配置写。
				{Pattern: "/pricing-charge-code-registrations", Handler: pricinghttp.NewRegisterChargeCodeEndpoint(channels.operatorRegistries.pricing, wiring.registrar)},
				{Pattern: "/pricing-charge-codes", Handler: pricinghttp.NewQueryChargeCodesEndpoint(channels.pricingCatalogue(), wiring.list)},
			}
		},
	})
}

// transactionalChargeCodeRegistration 把一次目录登记包进一笔事务：目录写口无事务即拒，读最新一版与追加一版要在同一笔里。
type transactionalChargeCodeRegistration struct {
	transactor bentoapp.Transactor
	inner      *pricingapp.RegisterChargeCodeHandler
}

var _ pricinghttp.ChargeCodeRegistrar = transactionalChargeCodeRegistration{}

func (registration transactionalChargeCodeRegistration) Handle(
	ctx context.Context,
	command pricingapp.RegisterChargeCodeCommand,
) (pricingapp.RegisterChargeCodeResult, error) {
	var result pricingapp.RegisterChargeCodeResult
	err := registration.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		var handleErr error
		result, handleErr = registration.inner.Handle(txCtx, command)
		return handleErr
	})
	if err != nil {
		return pricingapp.RegisterChargeCodeResult{}, err
	}
	return result, nil
}

func buildPricingChargeCodes(db *bentopg.DB) (pricingChargeCodeWiring, error) {
	codes, err := pppostgres.NewChargeCodes(db)
	if err != nil {
		return pricingChargeCodeWiring{}, fmt.Errorf("parcel-api: charge code catalogue: %w", err)
	}
	register, err := pricingapp.NewRegisterChargeCodeHandler(codes, systemClock{})
	if err != nil {
		return pricingChargeCodeWiring{}, fmt.Errorf("parcel-api: charge code registration: %w", err)
	}
	list, err := pricingapp.NewListChargeCodesHandler(codes, codes, systemClock{})
	if err != nil {
		return pricingChargeCodeWiring{}, fmt.Errorf("parcel-api: charge code list: %w", err)
	}
	return pricingChargeCodeWiring{
		registrar: transactionalChargeCodeRegistration{transactor: db.Transactor(), inner: register},
		list:      list,
	}, nil
}
