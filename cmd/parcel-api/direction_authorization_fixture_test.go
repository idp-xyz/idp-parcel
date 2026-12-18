package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/cmd/internal/enablement/enablementtest"
	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	pricingdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// publishDirectionAuthorizationForCard 为这张卡引用的授权补一版已生效、方向相同的价格政策。
// 只给既有登记用例留一条过得了门的授权，授权号取自卡上的引用，不写成产品默认。顺带把卡上的码登进计价费用代码目录：目录与
// 授权一样是卡外的前置登记，这些用例不钉它；要钉「码没登」那一格的用例直接调 publishDirectionAuthorization。
func publishDirectionAuthorizationForCard(t *testing.T, db *bentopg.DB, registration pricingdomain.PriceCardRegistration) {
	t.Helper()
	if err := publishDirectionAuthorization(t.Context(), db, registration); err != nil {
		t.Fatal(err)
	}
	catalogueChargeCodes(t, db, registration.Tenant().String(), registration.Plan().ChargeCodes()...)
}

// catalogueChargeCodes 把这些码登进这个租户的计价费用代码目录，名称取码本身（合成）；内置码不必登，跳过。
func catalogueChargeCodes(t *testing.T, db *bentopg.DB, tenant string, codes ...string) {
	t.Helper()
	store, err := pppostgres.NewChargeCodes(db)
	if err != nil {
		t.Fatal(err)
	}
	tenantID, err := pricingdomain.NewTenantID(tenant)
	if err != nil {
		t.Fatal(err)
	}
	for _, raw := range codes {
		if pricingdomain.IsBuiltInChargeCode(raw) {
			continue
		}
		code, err := pricingdomain.NewChargeCode(raw)
		if err != nil {
			t.Fatal(err)
		}
		name, err := pricingdomain.NewChargeCodeName(raw)
		if err != nil {
			t.Fatal(err)
		}
		registration, err := pricingdomain.NewChargeCodeRegistration(code, name)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
			_, err := store.SaveChargeCode(ctx, tenantID, registration, time.Now())
			return err
		}); err != nil {
			t.Fatalf("登计价费用代码 %s：%v", raw, err)
		}
	}
}

func publishDirectionAuthorizationForPricingSeed(t *testing.T, db *bentopg.DB, file string) {
	t.Helper()
	publishDirectionAuthorizationForCard(t, db, pricingSeedRegistration(t, file))
}

// enableCardCurrency 给这张卡的租户启用卡的币种（价表的币种）。启用范围管住新登记：经生产装配预览、登记或发布一张卡之前，
// 币种得先启用着。与方向授权分成两个帮手，是让用例能在两者之间钉「授权过了、币种没启用」那一格。
func enableCardCurrency(t *testing.T, db *bentopg.DB, registration pricingdomain.PriceCardRegistration) {
	t.Helper()
	enablementtest.Enable(t, db, registration.Tenant().String(), nil, []string{registration.Plan().RateTable().Currency().String()})
}

func enableCurrencyForPricingSeed(t *testing.T, db *bentopg.DB, file string) {
	t.Helper()
	enableCardCurrency(t, db, pricingSeedRegistration(t, file))
}

func pricingSeedRegistration(t *testing.T, file string) pricingdomain.PriceCardRegistration {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "scripts", "demo-seeds", "data", "pricing", file))
	if err != nil {
		t.Fatal(err)
	}
	registration, err := pricingdomain.RehydratePriceCardRegistration(raw)
	if err != nil {
		t.Fatal(err)
	}
	return registration
}

func publishDirectionAuthorization(ctx context.Context, db *bentopg.DB, registration pricingdomain.PriceCardRegistration) error {
	publications, err := pcpostgres.NewCommercialPublications(db)
	if err != nil {
		return err
	}
	direction, known := pcdomain.PriceDirectionNamed(registration.Plan().Direction().String())
	if !known {
		return fmt.Errorf("价卡方向 %s 不是商业价格方向", registration.Plan().Direction())
	}
	tenant, err := pcdomain.NewTenantID(registration.Tenant().String())
	if err != nil {
		return err
	}
	authID := registration.DirectionAuthorization().ID()
	authVersion := registration.DirectionAuthorization().Version()
	policyID := authID + "-POLICY"
	interval, err := pcdomain.NewEffectiveInterval(time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC), time.Time{})
	if err != nil {
		return err
	}
	policyVersion, err := publishedCommercialVersion(tenant, pcdomain.PriceRuleObject, policyID, "v1", interval, nil)
	if err != nil {
		return err
	}
	authVersionValue, err := publishedCommercialVersion(tenant, pcdomain.AuthorizationRuleObject, authID, authVersion, interval,
		map[pcdomain.CommercialObjectKind]pcdomain.CommercialObjectID{
			pcdomain.PriceRuleObject: mustCommercialID(policyID),
		})
	if err != nil {
		return err
	}
	policy, err := pcdomain.NewCommercialPricePolicy(policyVersion, direction, mustPlanRef(policyID), direction, pcdomain.PlanBindingConversionNone, policyVersion.Scope(), interval)
	if err != nil {
		return err
	}
	return db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		if err := saveCommercialVersion(txCtx, publications, policyVersion); err != nil {
			return err
		}
		outcome, err := publications.SavePricePolicy(txCtx, policy, direction, pcdomain.PlanBindingConversionNone)
		if err != nil {
			return err
		}
		if outcome != pcports.PricePolicySaved && outcome != pcports.PricePolicyAlreadyRegistered {
			return fmt.Errorf("价格政策 %s", outcome)
		}
		return saveCommercialVersion(txCtx, publications, authVersionValue)
	})
}

func saveCommercialVersion(ctx context.Context, publications *pcpostgres.CommercialPublications, version pcdomain.CommercialVersion) error {
	outcome, err := publications.SaveVersion(ctx, version)
	if err != nil {
		return err
	}
	if outcome != pcports.PublicationSaved && outcome != pcports.PublicationAlreadyRegistered {
		return fmt.Errorf("发布 %s/%s：%s", version.ObjectID(), version.Version(), outcome)
	}
	return nil
}

func publishedCommercialVersion(
	tenant pcdomain.TenantID,
	kind pcdomain.CommercialObjectKind,
	objectID, label string,
	interval pcdomain.EffectiveInterval,
	references map[pcdomain.CommercialObjectKind]pcdomain.CommercialObjectID,
) (pcdomain.CommercialVersion, error) {
	object, err := pcdomain.NewCommercialObjectID(objectID)
	if err != nil {
		return pcdomain.CommercialVersion{}, err
	}
	version, err := pcdomain.NewCommercialVersionLabel(label)
	if err != nil {
		return pcdomain.CommercialVersion{}, err
	}
	scope, err := pcdomain.NewCommercialScopeReference("scope-" + objectID)
	if err != nil {
		return pcdomain.CommercialVersion{}, err
	}
	digest, err := pcdomain.NewCommercialContentDigest("digest-" + objectID + "-" + label)
	if err != nil {
		return pcdomain.CommercialVersion{}, err
	}
	approvalRef, err := pcdomain.NewApprovalReference("approval-" + objectID + "-" + label)
	if err != nil {
		return pcdomain.CommercialVersion{}, err
	}
	source, err := pcdomain.NewCommercialSourceReference("source-" + objectID)
	if err != nil {
		return pcdomain.CommercialVersion{}, err
	}
	approval, err := pcdomain.NewApprovalBasis(approvalRef, source, time.Date(2019, 12, 1, 0, 0, 0, 0, time.UTC))
	if err != nil {
		return pcdomain.CommercialVersion{}, err
	}
	return pcdomain.RehydrateCommercialVersion(pcdomain.RehydrateCommercialVersionSpec{
		TenantID: tenant, Kind: kind, ObjectID: object, Version: version, Scope: scope,
		ContentDigest: digest, Effective: interval, Status: pcdomain.CommercialVersionEffective,
		Approval: approval, PublishedAt: time.Date(2019, 12, 15, 0, 0, 0, 0, time.UTC),
		EffectiveAt: interval.StartsAt(), References: references,
	})
}

func mustCommercialID(raw string) pcdomain.CommercialObjectID {
	id, err := pcdomain.NewCommercialObjectID(raw)
	if err != nil {
		panic(err)
	}
	return id
}

func mustPlanRef(raw string) pcdomain.PricingPlanReference {
	reference, err := pcdomain.NewPricingPlanReference(raw)
	if err != nil {
		panic(err)
	}
	return reference
}
