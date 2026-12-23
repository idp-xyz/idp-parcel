package postgres_test

import (
	"context"
	"reflect"
	"sync"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

func scopeRevision(t *testing.T, version, replaces, customer string, kinds ...string) ports.ClaimEligibilityRegistration {
	t.Helper()
	registration := ports.ClaimEligibilityRegistration{
		Header:   ports.CatalogApprovalHeader{Version: version, ApprovedBy: "claims-ops", Replaces: replaces},
		Contract: build(t, domain.NewContractScopeReference, "CONTRACT-01"),
		Customer: build(t, domain.NewCustomerAccountReference, customer),
	}
	for _, kind := range kinds {
		registration.CoveredKinds = append(registration.CoveredKinds, build(t, domain.NewClaimKindReference, kind))
	}
	return registration
}

func rosterRevision(t *testing.T, version, replaces string, applicants ...string) ports.ClaimAuthorizationRegistration {
	t.Helper()
	registration := ports.ClaimAuthorizationRegistration{
		Header:   ports.CatalogApprovalHeader{Version: version, ApprovedBy: "claims-ops", Replaces: replaces},
		Customer: build(t, domain.NewCustomerAccountReference, "CUST-01"),
	}
	for _, applicant := range applicants {
		registration.Applicants = append(registration.Applicants, build(t, domain.NewApplicantReference, applicant))
	}
	return registration
}

// Covers: 可索赔范围改版——指名换下的那一版才换得动，现行的整份换成新的（多一种类型、归属改对），旧版连同内容留在历史里；
// 没指名的、指错的、版本号用过的一律不动现行版。
func TestClaimScopeIsRevisedByNamingTheVersionItReplaces(t *testing.T) {
	fixture := newRegistrarFixture(t)
	tenant := registrarTenant(t)
	register := func(registration ports.ClaimEligibilityRegistration) ports.CatalogRegistrationOutcome {
		return registerWithin(t, fixture, func(txCtx context.Context) (ports.CatalogRegistrationOutcome, error) {
			return fixture.registrar.RegisterClaimEligibility(txCtx, tenant, registration)
		})
	}

	if outcome := register(scopeRevision(t, "v1", "v0", "CUST-01", "LOSS")); outcome != ports.CatalogReplacedVersionStale {
		t.Fatalf("册上还没有这份合同，换不下任何一版，实得 %s", outcome)
	}
	if outcome := register(scopeRevision(t, "v1", "", "CUST-02", "LOSS")); outcome != ports.CatalogVersionRegistered {
		t.Fatalf("头一次登记应成功，实得 %s", outcome)
	}
	if outcome := register(scopeRevision(t, "v2", "", "CUST-01", "LOSS", "DELAY")); outcome != ports.CatalogVersionAlreadyRegistered {
		t.Fatalf("没指名换下哪一版就不顶替，实得 %s", outcome)
	}
	if outcome := register(scopeRevision(t, "v2", "v1", "CUST-01", "LOSS", "DELAY")); outcome != ports.CatalogVersionRegistered {
		t.Fatalf("指名换下 v1 应成功，实得 %s", outcome)
	}
	for _, again := range []struct {
		name         string
		registration ports.ClaimEligibilityRegistration
		want         ports.CatalogRegistrationOutcome
	}{
		{"同一份再交一次", scopeRevision(t, "v2", "v1", "CUST-01", "LOSS", "DELAY"), ports.CatalogVersionAlreadyRegistered},
		{"照旧版改的", scopeRevision(t, "v3", "v1", "CUST-01", "DAMAGE"), ports.CatalogReplacedVersionStale},
		{"版本号历史里用过", scopeRevision(t, "v1", "v2", "CUST-01", "DAMAGE"), ports.CatalogVersionAlreadyRegistered},
	} {
		if outcome := register(again.registration); outcome != again.want {
			t.Fatalf("%s：想要 %s，实得 %s", again.name, again.want, outcome)
		}
	}

	rows, err := rowsOf(listCatalogue(t, fixture).ListClaimEligibilities(t.Context(), tenant, 10, firstPage(t, ports.ClaimEligibilityCataloguePages)))
	if err != nil || len(rows) != 1 {
		t.Fatalf("一份合同仍只占一行：rows=%d err=%v", len(rows), err)
	}
	row := rows[0]
	if row.Version != "v2" || row.Customer != "CUST-01" || row.RegisteredAt.IsZero() || !reflect.DeepEqual(row.CoveredKinds, []string{"DELAY", "LOSS"}) {
		t.Fatalf("现行版走样：%+v", row)
	}
	if len(row.Earlier) != 1 || row.Earlier[0].Version != "v1" || row.Earlier[0].ReplacedAt.IsZero() ||
		!reflect.DeepEqual(row.Earlier[0].CoveredKinds, []string{"LOSS"}) {
		t.Fatalf("旧版没有原样留下：%+v", row.Earlier)
	}
}

// Covers: 代提名单改版——去掉的人当场不再获授权，改成空名单也是一版；历史里各版名单原样。
func TestClaimAuthorizationRosterIsRevised(t *testing.T) {
	fixture := newRegistrarFixture(t)
	tenant := registrarTenant(t)
	for _, step := range []ports.ClaimAuthorizationRegistration{
		rosterRevision(t, "v1", "", "APPLICANT-01", "APPLICANT-02"),
		rosterRevision(t, "v2", "v1", "APPLICANT-02"),
		rosterRevision(t, "v3", "v2"),
	} {
		if outcome := registerWithin(t, fixture, func(txCtx context.Context) (ports.CatalogRegistrationOutcome, error) {
			return fixture.registrar.RegisterClaimAuthorization(txCtx, tenant, step)
		}); outcome != ports.CatalogVersionRegistered {
			t.Fatalf("登记 %s 应成功，实得 %s", step.Header.Version, outcome)
		}
	}
	rows, err := rowsOf(listCatalogue(t, fixture).ListClaimAuthorizations(t.Context(), tenant, 10, firstPage(t, ports.ClaimAuthorizationCataloguePages)))
	if err != nil || len(rows) != 1 {
		t.Fatalf("上列授权册：rows=%d err=%v", len(rows), err)
	}
	if rows[0].Version != "v3" || len(rows[0].Applicants) != 0 || len(rows[0].Earlier) != 2 {
		t.Fatalf("现行版或历史不对：%+v", rows[0])
	}
	if first := rows[0].Earlier[1]; first.Version != "v1" || !reflect.DeepEqual(first.Applicants, []string{"APPLICANT-01", "APPLICANT-02"}) {
		t.Fatalf("最早那一版名单走样：%+v", first)
	}
}

// Covers: 两个人照同一版各改一份，只有一个换得上，另一个答「换下的那一版已不是现行版」——不会把前一个的改动盖掉。
func TestConcurrentClaimScopeRevisionsLandExactlyOnce(t *testing.T) {
	fixture := newRegistrarFixture(t)
	tenant := registrarTenant(t)
	registerWithin(t, fixture, func(txCtx context.Context) (ports.CatalogRegistrationOutcome, error) {
		return fixture.registrar.RegisterClaimEligibility(txCtx, tenant, scopeRevision(t, "v1", "", "CUST-01", "LOSS"))
	})
	revisions := []ports.ClaimEligibilityRegistration{
		scopeRevision(t, "v2-a", "v1", "CUST-01", "LOSS", "DELAY"),
		scopeRevision(t, "v2-b", "v1", "CUST-01", "LOSS", "DAMAGE"),
	}
	outcomes := make([]ports.CatalogRegistrationOutcome, len(revisions))
	failures := make([]error, len(revisions))
	var group sync.WaitGroup
	for index, revision := range revisions {
		group.Add(1)
		go func() {
			defer group.Done()
			failures[index] = fixture.transactor.WithinTransaction(t.Context(), func(txCtx context.Context) error {
				var err error
				outcomes[index], err = fixture.registrar.RegisterClaimEligibility(txCtx, tenant, revision)
				return err
			})
		}()
	}
	group.Wait()
	landed := 0
	for index, outcome := range outcomes {
		if failures[index] != nil {
			t.Fatalf("并发改版报错：%v", failures[index])
		}
		switch outcome {
		case ports.CatalogVersionRegistered:
			landed++
		case ports.CatalogReplacedVersionStale:
		default:
			t.Fatalf("并发改版只该有登上与已过时两种，实得 %s", outcome)
		}
	}
	if landed != 1 {
		t.Fatalf("恰有一份换得上，实得 %d 份", landed)
	}
}

// Covers: 登了将来起用的新版，旧版当场补上终点，但到那天之前仍是它在用——分诊与异常披露都不许出现两版都不算的空档。
func TestARuleVersionStaysInForceUntilTheScheduledSuccessorStarts(t *testing.T) {
	fixture := newRegistrarFixture(t)
	tenant := registrarTenant(t)
	kind := build(t, domain.NewExceptionSignalKindReference, "CUSTOMS_HOLD")
	confidence := build(t, domain.NewConfidenceReference, "CARRIER_CONFIRMED")
	customer := build(t, domain.NewCustomerAccountReference, "acct-1")
	for _, step := range []struct {
		suffix string
		from   time.Time
	}{
		{"v1", time.Now().UTC().Add(-time.Hour)},
		{"v2", time.Now().UTC().Add(7 * 24 * time.Hour)},
	} {
		for name, register := range map[string]func(context.Context) (ports.CatalogRegistrationOutcome, error){
			"分诊": func(txCtx context.Context) (ports.CatalogRegistrationOutcome, error) {
				return fixture.registrar.RegisterTriageRules(txCtx, tenant, ports.TriageRuleRegistration{
					Header:  mappingHeader("triage/"+step.suffix, step.from),
					Entries: []ports.TriageRuleEntry{{Kind: kind, Confidence: confidence, Outcome: domain.NoCaseNeeded}},
				})
			},
			"披露": func(txCtx context.Context) (ports.CatalogRegistrationOutcome, error) {
				return fixture.registrar.RegisterExceptionDisclosureRules(txCtx, tenant, ports.ExceptionDisclosureRuleRegistration{
					Header:  mappingHeader("disclose/"+step.suffix, step.from),
					Entries: []ports.ExceptionDisclosureRuleEntry{disclosureRuleEntry(t, "acct-1", "CUSTOMS_HOLD", "CARRIER_CONFIRMED", false, false, "")},
				})
			},
		} {
			if outcome := registerWithin(t, fixture, register); outcome != ports.CatalogVersionRegistered {
				t.Fatalf("%s %s 应登上，实得 %s", name, step.suffix, outcome)
			}
		}
	}

	triage := (&catalogFixture{pool: fixture.pool, db: fixture.db}).triageFor(t, tenant.String())
	answer, configured, err := triage.TriageSignal(t.Context(), triageQuery(t, "CUSTOMS_HOLD", "CARRIER_CONFIRMED"))
	if err != nil || !configured || answer.Rule.String() != "triage/v1" {
		t.Fatalf("新版起用前分诊仍按 v1：err=%v configured=%v rule=%s", err, configured, answer.Rule)
	}
	rule, configured, err := disclosureRuleView(t, fixture, tenant).RuleForSignal(t.Context(), customer, kind, confidence)
	if err != nil || !configured || rule.Policy.String() != "disclose/v1" {
		t.Fatalf("新版起用前披露仍按 v1：err=%v configured=%v rule=%s", err, configured, rule.Policy)
	}
}
