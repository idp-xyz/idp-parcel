package partycommercial_test

import (
	"context"
	"errors"
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// accountRegisterDouble 替身的是 party-commercial 的客户账户册：记下被问的是谁，交回给定的那一笔登记。
type accountRegisterDouble struct {
	registration pcdomain.CustomerAccountRegistration
	found        bool
	err          error
	asked        string
}

func (double *accountRegisterDouble) LoadLatestCustomerAccount(
	_ context.Context,
	tenant pcdomain.TenantID,
	account pcdomain.CustomerAccountID,
) (pcdomain.CustomerAccountRegistration, bool, error) {
	double.asked = tenant.String() + "/" + account.String()
	return double.registration, double.found, double.err
}

func accountRegistration(t *testing.T, effectiveFrom time.Time, deactivatedAt time.Time) pcdomain.CustomerAccountRegistration {
	t.Helper()
	tenant := mustID(t, pcdomain.NewTenantID, "SYN-TENANT-01")
	party, err := pcdomain.NewBusinessParty(tenant, mustID(t, pcdomain.NewPartyID, "SYN-PARTY-01"), mustID(t, pcdomain.NewPartyName, "合成客户"))
	if err != nil {
		t.Fatal(err)
	}
	account, err := pcdomain.NewCustomerAccount(tenant, mustID(t, pcdomain.NewCustomerAccountID, "SYN-ACCOUNT-01"), party)
	if err != nil {
		t.Fatal(err)
	}
	lifecycle, err := pcdomain.NewIdentityLifecycle(effectiveFrom)
	if err != nil {
		t.Fatal(err)
	}
	if !deactivatedAt.IsZero() {
		if lifecycle, err = lifecycle.Deactivate(mustID(t, pcdomain.NewIdentityBasisReference, "SYN-BASIS-DEACTIVATION"), deactivatedAt); err != nil {
			t.Fatal(err)
		}
	}
	registration, err := pcdomain.NewCustomerAccountRegistration(account, 1, mustID(t, pcdomain.NewIdentityBasisReference, "SYN-BASIS-01"), lifecycle)
	if err != nil {
		t.Fatal(err)
	}
	return registration
}

// Covers: 代录提交指名的客户账户能不能替它建新委托（dox/decisions.md「运单代录」）——在册且此刻已生效才算；册上没有、
// 生效时点没到、已停用都答否（停用只挡新决定）；册读不动交回错误，不折成不在册。问册带的是同一个租户与账户。
func TestCustomerAccountStandingIsInEffectOnlyBetweenEffectAndDeactivation(t *testing.T) {
	tenant := mustID(t, psdomain.NewTenantID, "SYN-TENANT-01")
	account := mustID(t, psdomain.NewCustomerAccountID, "SYN-ACCOUNT-01")
	effective := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	deactivated := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)

	for name, probe := range map[string]struct {
		register *accountRegisterDouble
		at       time.Time
		want     bool
	}{
		"已生效":    {&accountRegisterDouble{registration: accountRegistration(t, effective, time.Time{}), found: true}, effective.Add(time.Hour), true},
		"生效时点没到": {&accountRegisterDouble{registration: accountRegistration(t, effective, time.Time{}), found: true}, effective.Add(-time.Hour), false},
		"已停用":    {&accountRegisterDouble{registration: accountRegistration(t, effective, deactivated), found: true}, deactivated.Add(time.Hour), false},
		"停用之前":   {&accountRegisterDouble{registration: accountRegistration(t, effective, deactivated), found: true}, deactivated.Add(-time.Hour), true},
		"册上没有":   {&accountRegisterDouble{}, effective.Add(time.Hour), false},
	} {
		standing, err := adapter.NewCustomerAccountStanding(probe.register)
		if err != nil {
			t.Fatal(err)
		}
		got, err := standing.CustomerAccountInEffect(t.Context(), tenant, account, probe.at)
		if err != nil || got != probe.want {
			t.Errorf("%s：inEffect=%v err=%v, want %v", name, got, err, probe.want)
		}
		if probe.register.asked != "SYN-TENANT-01/SYN-ACCOUNT-01" {
			t.Errorf("%s：问册 %q", name, probe.register.asked)
		}
	}

	down, err := adapter.NewCustomerAccountStanding(&accountRegisterDouble{err: errors.New("register unreachable")})
	if err != nil {
		t.Fatal(err)
	}
	if got, err := down.CustomerAccountInEffect(t.Context(), tenant, account, effective); err == nil || got {
		t.Fatalf("册读不动：inEffect=%v err=%v, want error", got, err)
	}
	if _, err := adapter.NewCustomerAccountStanding(nil); err == nil {
		t.Fatal("没接上客户账户册也建成了")
	}
}
