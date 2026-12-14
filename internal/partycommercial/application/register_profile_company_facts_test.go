package application_test

import (
	"context"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// groupProfiles 在 fakeProfiles（只装 le-1 自己的修订）之外，按法人标识给出集团里别家公司册上最新的那一笔资料。
type groupProfiles struct {
	*fakeProfiles
	others map[string]domain.LegalEntityProfileRevision
}

func (profiles groupProfiles) LoadLatestLegalEntityProfile(
	ctx context.Context,
	tenant domain.TenantID,
	entity domain.LegalEntityReference,
) (domain.LegalEntityProfileRevision, bool, error) {
	if entity.String() == "le-1" {
		return profiles.fakeProfiles.LoadLatestLegalEntityProfile(ctx, tenant, entity)
	}
	revision, found := profiles.others[entity.String()]
	return revision, found, nil
}

// groupEntities 按法人标识答在不在册：名单里的在册，其余没登记。
type groupEntities struct {
	registered map[string]domain.LegalEntityRegistration
}

var _ ports.LegalEntityRegistrationLookup = groupEntities{}

func (entities groupEntities) LoadLatestLegalEntity(
	_ context.Context,
	_ domain.TenantID,
	entity domain.LegalEntityReference,
) (domain.LegalEntityRegistration, bool, error) {
	registration, found := entities.registered[entity.String()]
	return registration, found, nil
}

// childOf 造 entity 册上的一笔资料，上级公司填 parent（空串即没有上级）。
func childOf(t *testing.T, entity, parent string) domain.LegalEntityProfileRevision {
	t.Helper()
	command := profileCommand(t, 1, "CN", "", "", "")
	if parent != "" {
		command.Supplement.CompanyFacts = &domain.LegalEntityCompanyFacts{ParentLegalEntityID: parent}
	}
	content, err := domain.NewLegalEntityProfileContentWithSupplement(command.Address, nil, nil, nil, command.Supplement)
	if err != nil {
		t.Fatal(err)
	}
	revision, err := domain.NewLegalEntityProfileRevision(
		command.Tenant, identityValue(t, domain.NewLegalEntityReference, entity), 1, command.Basis, command.EffectiveFrom, content)
	if err != nil {
		t.Fatal(err)
	}
	return revision
}

// Covers: 上级公司得是在册、没停用的公司主体；顺着上级一路往上绕回自己的拒；归属正常的收。
func TestParentLegalEntityMustExistAndNotLoopBack(t *testing.T) {
	registered := profileLegalEntity(t, "CN")
	entities := groupEntities{registered: map[string]domain.LegalEntityRegistration{"le-1": registered, "le-2": registered, "le-3": registered, "le-hq": registered}}
	for name, testCase := range map[string]struct {
		parent  string
		others  map[string]domain.LegalEntityProfileRevision
		refusal string
	}{
		"上级在册、上面没有再上级": {"le-hq", nil, ""},
		"上级还有上级，没绕回来":  {"le-2", map[string]domain.LegalEntityProfileRevision{"le-2": childOf(t, "le-2", "le-hq"), "le-hq": childOf(t, "le-hq", "")}, ""},
		"上级没登记":        {"le-missing", nil, "未登记"},
		"上级的上级是自己":     {"le-2", map[string]domain.LegalEntityProfileRevision{"le-2": childOf(t, "le-2", "le-1")}, "绕回"},
		"隔一层绕回自己":      {"le-2", map[string]domain.LegalEntityProfileRevision{"le-2": childOf(t, "le-2", "le-3"), "le-3": childOf(t, "le-3", "le-1")}, "绕回"},
		"册上别处已经成环":     {"le-2", map[string]domain.LegalEntityProfileRevision{"le-2": childOf(t, "le-2", "le-3"), "le-3": childOf(t, "le-3", "le-2")}, "成环"},
	} {
		t.Run(name, func(t *testing.T) {
			handler := application.NewRegisterLegalEntityProfileHandler(
				groupProfiles{fakeProfiles: newFakeProfiles(), others: testCase.others}, entities, newFakeNumberTypes(t))
			command := profileCommand(t, 1, "CN", "", "", "SYN 抬头")
			command.Supplement.CompanyFacts = &domain.LegalEntityCompanyFacts{ParentLegalEntityID: testCase.parent}
			got := registerProfile(t, handler, command)
			if testCase.refusal == "" {
				if got.Outcome() != application.LegalEntityProfileRegistered {
					t.Fatalf("outcome = %s（%v），要 REGISTERED", got.Outcome(), got.Cause())
				}
				return
			}
			if got.Outcome() != application.LegalEntityProfileNotAccepted || !strings.Contains(got.Cause().Error(), testCase.refusal) {
				t.Fatalf("outcome = %s（%v），要未受理并说 %q", got.Outcome(), got.Cause(), testCase.refusal)
			}
		})
	}

	// 自己当自己的上级在领域门就拒，不必走到读册。
	handler := application.NewRegisterLegalEntityProfileHandler(newFakeProfiles(), entities, newFakeNumberTypes(t))
	command := profileCommand(t, 1, "CN", "", "", "SYN 抬头")
	command.Supplement.CompanyFacts = &domain.LegalEntityCompanyFacts{ParentLegalEntityID: "le-1"}
	if got := registerProfile(t, handler, command); got.Outcome() != application.LegalEntityProfileNotAccepted {
		t.Fatalf("自己当自己的上级 = %s，要未受理", got.Outcome())
	}
}

// Covers: 注册资本的币种本公司得启用着，与收款账户的币种同一道门。
func TestRegisteredCapitalCurrencyMustBeEnabled(t *testing.T) {
	book := newEnablementBook()
	book.enable(t, domain.ReferenceKindCountry, "CN")
	handler := application.NewRegisterLegalEntityProfileHandler(
		newFakeProfiles(), &fakeLegalEntities{registration: profileLegalEntity(t, "CN"), found: true}, newFakeNumberTypes(t),
	).WithEnabledReferences(book.gate)
	command := profileCommand(t, 1, "CN", "", "", "SYN 抬头")
	command.Supplement.CompanyFacts = &domain.LegalEntityCompanyFacts{RegisteredCapital: &domain.RegisteredCapital{Amount: "5000000", Currency: "CNY"}}

	got := registerProfile(t, handler, command)
	if got.Outcome() != application.LegalEntityProfileNotAccepted || !strings.Contains(got.Cause().Error(), "注册资本") || !strings.Contains(got.Cause().Error(), "CNY") {
		t.Fatalf("outcome = %s（%v），要说注册资本的 CNY 没启用", got.Outcome(), got.Cause())
	}
	book.enable(t, domain.ReferenceKindCurrency, "CNY")
	if got := registerProfile(t, handler, command); got.Outcome() != application.LegalEntityProfileRegistered {
		t.Fatalf("启用之后 = %s（%v），要 REGISTERED", got.Outcome(), got.Cause())
	}
}
