package postgres_test

import (
	"context"
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
)

func TestCountryUsageCountsLatestPartyProfile(t *testing.T) {
	profiles, db := newBusinessPartyProfiles(t)
	repo, err := adapter.NewReferenceEnablements(db)
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	for _, tenant := range []string{"tenant-1", "tenant-2"} {
		full := fullPartyProfile(t, tenant, 1, enablementEffective)
		mustWithinPublicationTransaction(t, db.Transactor(), ctx, func(tx context.Context) error {
			_, err := profiles.SaveBusinessPartyProfile(tx, full)
			return err
		})
	}
	check := func(expected int) {
		t.Helper()
		amounts, err := repo.CurrencyReferences(ctx, pcTenant(t, "tenant-1"))
		if err != nil || amounts.Parties["CNY"] != expected {
			t.Fatalf("币种关联 %v 错误 %v", amounts, err)
		}
		usage, err := repo.CountryReferences(ctx, pcTenant(t, "tenant-1"))
		if err != nil || usage.Parties["CN"] != expected || usage.Parties["SG"] != expected {
			t.Fatalf("关联 %v 错误 %v", usage, err)
		}
	}
	check(1)
	mustWithinPublicationTransaction(t, db.Transactor(), ctx, func(tx context.Context) error {
		_, err := profiles.SaveBusinessPartyProfile(tx, emptyPartyProfile(t, 2, enablementEffective.Add(time.Hour)))
		return err
	})
	check(0)
}
