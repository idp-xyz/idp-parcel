package application_test

import (
	"context"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// Covers: 登记与停用各把命令上的操作者标到自己落册的那一笔上——停用那一笔记的是按下停用的人，不是当初登记的人；
// 命令没带操作者（受控命令）时那一笔不带登记人。
func TestEachRegisteredRevisionCarriesTheOperatorOfItsOwnCommand(t *testing.T) {
	registry := newFakePartyRegistry()
	handler := application.NewRegisterPartyIdentityHandler(registry, nil)
	ctx := context.Background()
	tenant := identityValue(t, domain.NewTenantID, "tenant-1")
	one := identityValue(t, domain.NewOperatorSubjectReference, "https://issuer.example.invalid#SYN-OPERATOR-01")
	two := identityValue(t, domain.NewOperatorSubjectReference, "https://issuer.example.invalid#SYN-OPERATOR-02")

	registrantOf := func(party string) (domain.OperatorSubjectReference, bool) {
		t.Helper()
		latest, found, err := registry.LoadLatestBusinessParty(ctx, tenant, identityValue(t, domain.NewPartyID, party))
		if err != nil || !found {
			t.Fatalf("load %s = (%v, %v)", party, found, err)
		}
		return latest.Registrant()
	}
	register := func(party string, registrant domain.OperatorSubjectReference) {
		t.Helper()
		result, err := handler.RegisterBusinessParty(ctx, application.RegisterBusinessPartyCommand{
			Party:         testParty(t, "tenant-1", party, "参与方"),
			Revision:      1,
			Basis:         identityValue(t, domain.NewIdentityBasisReference, "basis-1"),
			EffectiveFrom: partyEffectiveFrom,
			Registrant:    registrant,
		})
		if err != nil || result.Outcome() != application.PartyIdentityRegistered {
			t.Fatalf("register %s = (%v, %v)", party, result.Outcome(), err)
		}
	}
	deactivate := func(party string, registrant domain.OperatorSubjectReference) {
		t.Helper()
		result, err := handler.Deactivate(ctx, application.DeactivatePartyIdentityCommand{
			Tenant:     tenant,
			Kind:       application.BusinessPartyIdentity,
			ID:         party,
			Revision:   2,
			Basis:      identityValue(t, domain.NewIdentityBasisReference, "basis-stop"),
			At:         partyEffectiveFrom,
			Registrant: registrant,
		})
		if err != nil || result.Outcome() != application.PartyIdentityDeactivated {
			t.Fatalf("deactivate %s = (%v, %v, %v)", party, result.Outcome(), result.Cause(), err)
		}
	}

	register("party-1", one)
	if got, has := registrantOf("party-1"); !has || got != one {
		t.Fatalf("registered by (%v, %v), want %v", got, has, one)
	}
	deactivate("party-1", two)
	if got, has := registrantOf("party-1"); !has || got != two {
		t.Fatalf("deactivated by (%v, %v), want %v — the one who pressed it", got, has, two)
	}

	register("party-2", one)
	deactivate("party-2", domain.OperatorSubjectReference{})
	if got, has := registrantOf("party-2"); has {
		t.Fatalf("a deactivation without an operator carries %v", got)
	}
}
