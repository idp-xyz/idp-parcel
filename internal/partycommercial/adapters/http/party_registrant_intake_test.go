package commercialhttp_test

import (
	"context"
	"testing"

	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
)

const synRegistrantReference = "https://issuer.example.invalid#SYN-OPERATOR-01"

// Covers: 往来单位各册的登记口把认证出的操作者标成命令的登记人——登记、停用、资料、结束关系同此；认证结果里没有操作者
// 主体时登记人是零值，不编一个出来。
func TestPartyRegisterIntakesMarkTheAuthenticatedOperatorAsRegistrant(t *testing.T) {
	identity := enablementOperator(t, operatorAuthenticatedTenant, "https://issuer.example.invalid", "SYN-OPERATOR-01")
	intake, err := commercialhttp.NewOperatorRegistryIntake(enablementOperators{presentedToken: identity})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	party, err := intake.IntakeBusinessPartyRegistration(ctx, identityRequest("/commercial-business-party-registrations",
		`{"businessParties":[{"partyId":"SYN-PARTY-02","name":"SYN 合成参与方二号","revision":1,"basis":"SYN-BASIS/party-02","effectiveFrom":"2026-09-16T00:00:00Z"}]}`))
	if err != nil {
		t.Fatalf("party intake：%v", err)
	}
	if got := party.Registrant.String(); got != synRegistrantReference {
		t.Fatalf("party registrant = %q, want %q", got, synRegistrantReference)
	}

	relationship, err := intake.IntakePartyRelationshipRegistration(ctx, identityRequest("/commercial-party-relationship-registrations",
		`{"relationships":[{"relationshipId":"SYN-REL-02","revision":1,"holder":"SYN-PARTY-02","counterparty":"SYN-PARTY-03",`+
			`"role":"CUSTOMER","scope":"s","basis":"b","effectiveStartsAt":"2026-09-01T00:00:00Z"}]}`))
	if err != nil {
		t.Fatalf("relationship intake：%v", err)
	}
	if got := relationship.Registrant.String(); got != synRegistrantReference {
		t.Fatalf("relationship registrant = %q, want %q", got, synRegistrantReference)
	}

	deactivation, err := intake.IntakePartyIdentityDeactivation(ctx, identityRequest("/commercial-party-identity-deactivations",
		`{"deactivations":[{"kind":"BUSINESS_PARTY","id":"SYN-PARTY-02","revision":2,"basis":"b","at":"2026-09-17T00:00:00Z"}]}`))
	if err != nil {
		t.Fatalf("deactivation intake：%v", err)
	}
	if got := deactivation.Registrant.String(); got != synRegistrantReference {
		t.Fatalf("deactivation registrant = %q, want %q", got, synRegistrantReference)
	}

	bare, err := operatorIntake(t).IntakeBusinessPartyRegistration(ctx, identityRequest("/commercial-business-party-registrations",
		`{"businessParties":[{"partyId":"SYN-PARTY-02","name":"SYN 合成参与方二号","revision":1,"basis":"SYN-BASIS/party-02","effectiveFrom":"2026-09-16T00:00:00Z"}]}`))
	if err != nil {
		t.Fatalf("bare intake：%v", err)
	}
	if got := bare.Registrant.String(); got != "" {
		t.Fatalf("an identity without an operator subject yields registrant %q", got)
	}
}
