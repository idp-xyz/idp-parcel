package main

import (
	"context"
	"fmt"
	"net/http"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	pspartycommercial "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	commercialdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

type commercialResolutionKeyWiring struct {
	registrar commercialhttp.ResolutionKeyRegistrar
	reader    commercialhttp.ResolutionKeyReader
	checks    commercialhttp.AcceptanceCheckReader
}

// resolutionKeyRegistry 把在线口译出的一版交给 parcel-shipment 的解析键登记面，与受控 CLI `register-resolution-key` 是同一个
// 登记面、同一道判。判不过的在开事务之前就包成请求畸形交回：那是改载荷才会好的拒绝，不是依赖故障。
type resolutionKeyRegistry struct {
	transactor bentoapp.Transactor
	store      *pspostgres.CommercialResolutionKeyStore
	keys       *pspartycommercial.CommercialResolutionKeys
}

var (
	_ commercialhttp.ResolutionKeyRegistrar = resolutionKeyRegistry{}
	_ commercialhttp.ResolutionKeyReader    = resolutionKeyRegistry{}
)

func (registry resolutionKeyRegistry) RegisterResolutionKey(
	ctx context.Context,
	registration commercialhttp.ResolutionKeyRegistration,
) (string, error) {
	translated, err := shipmentResolutionKeyRegistration(registration)
	if err != nil {
		return "", fmt.Errorf("%w: %v", commercialhttp.ErrMalformedRequest, err)
	}
	if err := translated.Validate(); err != nil {
		return "", fmt.Errorf("%w: %v", commercialhttp.ErrMalformedRequest, err)
	}
	outcome, err := commercialInTransaction(ctx, registry.transactor,
		func(txCtx context.Context) (pspartycommercial.ResolutionKeySaveOutcome, error) {
			return registry.keys.Register(txCtx, translated)
		})
	if err != nil {
		return "", err
	}
	return outcome.String(), nil
}

func shipmentResolutionKeyRegistration(
	registration commercialhttp.ResolutionKeyRegistration,
) (pspartycommercial.ResolutionKeyRegistration, error) {
	none := pspartycommercial.ResolutionKeyRegistration{}
	tenant, err := psdomain.NewTenantID(registration.Tenant.String())
	if err != nil {
		return none, err
	}
	customer, err := psdomain.NewCustomerAccountID(registration.CustomerAccountID.String())
	if err != nil {
		return none, err
	}
	return pspartycommercial.ResolutionKeyRegistration{
		TenantID:               tenant,
		CustomerAccountID:      customer,
		Scope:                  registration.Scope,
		LegalEntity:            registration.LegalEntity,
		RequiredBases:          registration.RequiredBases,
		SettlementCounterparty: registration.SettlementCounterparty,
		SettlementChargeScope:  registration.SettlementChargeScope,
		SettlementCurrency:     registration.SettlementCurrency,
		CreditLevel:            registration.CreditLevel,
		CreditChargeType:       registration.CreditChargeType,
		Revision: pspartycommercial.ResolutionKeyRevision{
			BaseVersion:   registration.BaseVersion,
			EffectiveFrom: registration.EffectiveFrom,
			RegisteredBy:  registration.RegisteredBy.String(),
		},
	}, nil
}

// ListResolutionKeys 把按账户排、新版在前的各版折成一个账户一条。现行的是起用了的里头版本号最大的那一版：与接单时选版是同一条规则，
// 此刻提交的委托用的就是它。
func (registry resolutionKeyRegistry) ListResolutionKeys(
	ctx context.Context,
	tenant commercialdomain.TenantID,
) ([]commercialhttp.ResolutionKeyRecord, error) {
	listings, err := registry.store.ListResolutionKeys(ctx, tenant.String())
	if err != nil {
		return nil, err
	}
	records := make([]commercialhttp.ResolutionKeyRecord, 0, len(listings))
	for _, listing := range listings {
		row := listing.Row
		if len(records) == 0 || records[len(records)-1].CustomerAccountID != row.CustomerAccountID {
			records = append(records, commercialhttp.ResolutionKeyRecord{CustomerAccountID: row.CustomerAccountID})
		}
		account := &records[len(records)-1]
		if account.CurrentVersion == 0 && listing.Started {
			account.CurrentVersion = listing.Version
		}
		account.Versions = append(account.Versions, commercialhttp.ResolutionKeyVersionRecord{
			Version:                listing.Version,
			EffectiveFrom:          listing.EffectiveFrom,
			RegisteredAt:           listing.RegisteredAt,
			RegisteredBy:           listing.RegisteredBy,
			Scope:                  row.Scope,
			LegalEntity:            row.LegalEntity,
			RequiredBases:          row.RequiredBases,
			SettlementCounterparty: row.SettlementCounterparty,
			SettlementChargeScope:  row.SettlementChargeScope,
			SettlementCurrency:     row.SettlementCurrency,
			CreditLevel:            row.CreditLevel,
			CreditChargeType:       row.CreditChargeType,
		})
	}
	return records, nil
}

// acceptanceChecks 拿每个账户此刻作数的那一版口径，按接单时的同一套判法核对依据找不找得齐。
type acceptanceChecks struct {
	store   *pspostgres.CommercialResolutionKeyStore
	checker *pcapplication.CheckCommercialBasisHandler
}

var _ commercialhttp.AcceptanceCheckReader = acceptanceChecks{}

func (checks acceptanceChecks) CheckAcceptance(
	ctx context.Context,
	tenant commercialdomain.TenantID,
	only string,
	at time.Time,
) ([]commercialhttp.AcceptanceCheckRecord, error) {
	listings, err := checks.store.ListResolutionKeys(ctx, tenant.String())
	if err != nil {
		return nil, err
	}
	records := []commercialhttp.AcceptanceCheckRecord{}
	keys := []commercialdomain.ClosureResolutionKey{}
	for _, listing := range listings {
		account := listing.Row.CustomerAccountID
		if only != "" && account != only {
			continue
		}
		if !listing.Started || (len(records) > 0 && records[len(records)-1].CustomerAccountID == account) {
			continue
		}
		key, err := pspartycommercial.ClosureKeyOfRow(listing.Row, at)
		if err != nil {
			return nil, fmt.Errorf("check acceptance: %w", err)
		}
		records = append(records, commercialhttp.AcceptanceCheckRecord{CustomerAccountID: account, KeyVersion: listing.Version})
		keys = append(keys, key)
	}
	results, err := checks.checker.Handle(ctx, keys)
	if err != nil {
		return nil, err
	}
	for index, products := range results {
		for _, product := range products {
			records[index].Results = append(records[index].Results,
				commercialhttp.AcceptanceCheckResult{ServiceProduct: product.ServiceProduct.String(), Closure: product.Closure})
		}
	}
	return records, nil
}

func init() {
	registerEndpoints(endpointFeature[commercialResolutionKeyWiring]{
		lines: map[string]endpointLine{
			"/commercial-resolution-keys":              {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-resolution-key-registrations": {method: http.MethodPost, face: registryWriteFace()},
			"/commercial-acceptance-checks":            {method: http.MethodGet, face: operationsReadFace()},
		},
		build: func(sources endpointSources) (commercialResolutionKeyWiring, error) {
			none := commercialResolutionKeyWiring{}
			store, err := pspostgres.NewCommercialResolutionKeyStore(sources.db)
			if err != nil {
				return none, err
			}
			keys, err := pspartycommercial.NewCommercialResolutionKeys(store)
			if err != nil {
				return none, err
			}
			registry := resolutionKeyRegistry{transactor: sources.db.Transactor(), store: store, keys: keys}
			publications, err := pcpostgres.NewCommercialPublications(sources.db)
			if err != nil {
				return none, err
			}
			authority, err := pcpostgres.NewCommercialAuthority(publications)
			if err != nil {
				return none, err
			}
			checker, err := pcapplication.NewCheckCommercialBasisHandler(authority)
			if err != nil {
				return none, err
			}
			return commercialResolutionKeyWiring{registrar: registry, reader: registry, checks: acceptanceChecks{store: store, checker: checker}}, nil
		},
		mount: func(channels endpointChannels, wiring commercialResolutionKeyWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				// 解析键的行存在 parcel-shipment，口挂在商业这一侧：它登的是商业解析的口径（范围、法人候选、必需依据），
				// 受控 CLI 也在 parcel-commercial 下。登记挂登记册配置写，列表挂主数据与运营查阅读。
				{Pattern: "/commercial-resolution-keys", Handler: commercialhttp.NewQueryResolutionKeysEndpoint(channels.commercialCatalogue(), wiring.reader)},
				{Pattern: "/commercial-resolution-key-registrations", Handler: commercialhttp.NewRegisterResolutionKeyEndpoint(channels.operatorRegistries.commercial, wiring.registrar)},
				{Pattern: "/commercial-acceptance-checks", Handler: commercialhttp.NewQueryAcceptanceChecksEndpoint(channels.commercialCatalogue(), wiring.checks, time.Now)},
			}
		},
	})
}
