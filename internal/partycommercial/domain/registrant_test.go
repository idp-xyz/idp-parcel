package domain

import (
	"testing"
	"time"
)

// Covers: 登记人只标在被标的那一笔上——由它推出的停用修订不沿用；零值是「没有操作者」。
func TestTheRegistrantMarksOnlyTheRevisionItWasPutOn(t *testing.T) {
	tenant, err := NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatal(err)
	}
	id, err := NewPartyID("SYN-PARTY-01")
	if err != nil {
		t.Fatal(err)
	}
	name, err := NewPartyName("SYN 往来单位")
	if err != nil {
		t.Fatal(err)
	}
	party, err := NewBusinessParty(tenant, id, name)
	if err != nil {
		t.Fatal(err)
	}
	basis, err := NewIdentityBasisReference("SYN-BASIS-01")
	if err != nil {
		t.Fatal(err)
	}
	effectiveFrom := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	lifecycle, err := NewIdentityLifecycle(effectiveFrom)
	if err != nil {
		t.Fatal(err)
	}
	registration, err := NewBusinessPartyRegistration(party, 1, basis, lifecycle)
	if err != nil {
		t.Fatal(err)
	}
	if _, has := registration.Registrant(); has {
		t.Fatal("a fresh registration must carry no registrant")
	}

	operator, err := NewOperatorSubjectReference("https://issuer.example.invalid#SYN-OPERATOR-01")
	if err != nil {
		t.Fatal(err)
	}
	marked := registration.RegisteredBy(operator)
	if got, has := marked.Registrant(); !has || got != operator {
		t.Fatalf("Registrant() = %v, %v; want %v, true", got, has, operator)
	}
	if _, has := registration.Registrant(); has {
		t.Fatal("marking must not reach back into the registration it was copied from")
	}

	next, err := marked.Deactivate(basis, effectiveFrom.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if _, has := next.Registrant(); has {
		t.Fatal("the deactivating revision must not inherit the registrant of the revision before it")
	}
	if _, has := marked.RegisteredBy(OperatorSubjectReference{}).Registrant(); has {
		t.Fatal("marking with the zero reference must clear the registrant")
	}
}
