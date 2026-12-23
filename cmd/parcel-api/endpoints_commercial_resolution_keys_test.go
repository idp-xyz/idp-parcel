package main

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	commercialdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 登记面判不过的一行在开事务之前就答请求畸形，理由是登记面那一句：这里的登记处没有事务器，走到事务就会 panic。
func TestResolutionKeyRegistryRefusesBeforeTheTransaction(t *testing.T) {
	must := func(value any, err error) any {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	settlementWithoutContract := commercialhttp.ResolutionKeyRegistration{
		Tenant:                 must(commercialdomain.NewTenantID("SYN-TENANT-01")).(commercialdomain.TenantID),
		CustomerAccountID:      must(commercialdomain.NewCustomerAccountID("SYN-ACCT-01")).(commercialdomain.CustomerAccountID),
		Scope:                  must(commercialdomain.NewCommercialScopeReference("SYN-SCOPE")).(commercialdomain.CommercialScopeReference),
		LegalEntity:            must(commercialdomain.NewLegalEntityReference("SYN-LE-01")).(commercialdomain.LegalEntityReference),
		RequiredBases:          []commercialdomain.CommercialObjectKind{commercialdomain.SettlementPolicyObject},
		SettlementCounterparty: must(commercialdomain.NewCounterpartyReference("SYN-PARTY-01")).(commercialdomain.CounterpartyReference),
		SettlementChargeScope:  must(commercialdomain.NewChargeScopeReference("SYN-CHARGE")).(commercialdomain.ChargeScopeReference),
		SettlementCurrency:     must(commercialdomain.NewCatalogueCurrencyCode("CNY")).(commercialdomain.CurrencyCode),
	}
	_, err := resolutionKeyRegistry{}.RegisterResolutionKey(context.Background(), settlementWithoutContract)
	if !errors.Is(err, commercialhttp.ErrMalformedRequest) || !strings.Contains(err.Error(), "客户合同") {
		t.Fatalf("err = %v, want 请求畸形并说要客户合同", err)
	}
}

func init() {
	registerUnwired(commercialResolutionKeyWiring{registrar: unwiredResolutionKeys{}, reader: unwiredResolutionKeys{}, checks: unwiredResolutionKeys{}})
}

type unwiredResolutionKeys struct{}

func (unwiredResolutionKeys) RegisterResolutionKey(context.Context, commercialhttp.ResolutionKeyRegistration) (string, error) {
	return "", errOrchestrationNotWired
}

func (unwiredResolutionKeys) ListResolutionKeys(context.Context, commercialdomain.TenantID) ([]commercialhttp.ResolutionKeyRecord, error) {
	return nil, errOrchestrationNotWired
}

func (unwiredResolutionKeys) CheckAcceptance(context.Context, commercialdomain.TenantID, string, time.Time) ([]commercialhttp.AcceptanceCheckRecord, error) {
	return nil, errOrchestrationNotWired
}
