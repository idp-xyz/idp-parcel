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

var entityEffectiveAt = time.Date(2026, 3, 2, 0, 0, 0, 0, time.UTC)

type stubClosures struct {
	closures map[string]pcdomain.CommercialClosure
}

func (stub stubClosures) LoadResolution(_ context.Context, _ pcdomain.TenantID, resolution pcdomain.ResolutionID) (pcdomain.CommercialClosure, bool, error) {
	closure, found := stub.closures[resolution.String()]
	return closure, found, nil
}

type stubLegalEntities struct {
	registrations map[string]pcdomain.LegalEntityRegistration
}

func (stub stubLegalEntities) LoadLatestLegalEntity(_ context.Context, _ pcdomain.TenantID, entity pcdomain.LegalEntityReference) (pcdomain.LegalEntityRegistration, bool, error) {
	registration, found := stub.registrations[entity.String()]
	return registration, found, nil
}

// resolvedClosureFor 造一份按 legalEntity 解析、唯一已解析的闭包：只要客户合同与接单规则包两项。
func resolvedClosureFor(t *testing.T, legalEntity string) pcdomain.CommercialClosure {
	t.Helper()
	registry := pcdomain.NewCommercialRegistry()
	for _, object := range []struct {
		kind pcdomain.CommercialObjectKind
		id   string
	}{{pcdomain.CustomerContractObject, "contract-1"}, {pcdomain.AcceptanceRulePackageObject, "rules-1"}} {
		if _, err := registry.Register(effectiveCommercialVersion(t, object.kind, object.id)); err != nil {
			t.Fatalf("登记 %s：%v", object.id, err)
		}
	}
	anchor, err := pcdomain.NewSelectionAnchor(entityEffectiveAt.Add(24*time.Hour), assemblyValue(t, pcdomain.NewAnchorPolicyVersion, "anchor-policy-v1"))
	if err != nil {
		t.Fatalf("选择锚点：%v", err)
	}
	closure := pcdomain.ResolveCommercialClosure(registry, pcdomain.ClosureResolutionKey{
		TenantID:             assemblyValue(t, pcdomain.NewTenantID, assemblyTenant),
		CustomerAccountID:    assemblyValue(t, pcdomain.NewCustomerAccountID, "customer-1"),
		LegalEntityCandidate: assemblyValue(t, pcdomain.NewLegalEntityReference, legalEntity),
		Scope:                assemblyValue(t, pcdomain.NewCommercialScopeReference, assemblyScope),
		Purpose:              pcdomain.AcceptanceControlPurpose,
		Anchor:               anchor,
		RequiredBases:        []pcdomain.CommercialObjectKind{pcdomain.CustomerContractObject, pcdomain.AcceptanceRulePackageObject},
	}, nil)
	if closure.Outcome() != pcdomain.UniquelyResolved {
		t.Fatalf("outcome = %q（reason=%q），want UNIQUELY_RESOLVED", closure.Outcome(), closure.Reason())
	}
	return closure
}

func effectiveCommercialVersion(t *testing.T, kind pcdomain.CommercialObjectKind, objectID string) pcdomain.CommercialVersion {
	t.Helper()
	interval := intervalOf(t, entityEffectiveAt, entityEffectiveAt.Add(90*24*time.Hour))
	approval, err := pcdomain.NewApprovalBasis(
		assemblyValue(t, pcdomain.NewApprovalReference, "approval-"+objectID),
		assemblyValue(t, pcdomain.NewCommercialSourceReference, "source-"+objectID),
		entityEffectiveAt.Add(-48*time.Hour),
	)
	if err != nil {
		t.Fatalf("批准依据：%v", err)
	}
	version, err := pcdomain.RehydrateCommercialVersion(pcdomain.RehydrateCommercialVersionSpec{
		TenantID:      assemblyValue(t, pcdomain.NewTenantID, assemblyTenant),
		Kind:          kind,
		ObjectID:      assemblyValue(t, pcdomain.NewCommercialObjectID, objectID),
		Version:       assemblyValue(t, pcdomain.NewCommercialVersionLabel, "v1"),
		Scope:         assemblyValue(t, pcdomain.NewCommercialScopeReference, assemblyScope),
		ContentDigest: assemblyValue(t, pcdomain.NewCommercialContentDigest, "digest-"+objectID),
		Effective:     interval,
		Status:        pcdomain.CommercialVersionEffective,
		Approval:      approval,
		PublishedAt:   entityEffectiveAt.Add(-24 * time.Hour),
		EffectiveAt:   entityEffectiveAt,
	})
	if err != nil {
		t.Fatalf("重建 %s：%v", objectID, err)
	}
	return version
}

func legalEntityRegistration(t *testing.T, legalEntity, party string) pcdomain.LegalEntityRegistration {
	t.Helper()
	lifecycle, err := pcdomain.NewIdentityLifecycle(entityEffectiveAt)
	if err != nil {
		t.Fatalf("身份生命周期：%v", err)
	}
	registration, err := pcdomain.NewLegalEntityRegistration(responsibleEntity(t, legalEntity, party), 1,
		assemblyValue(t, pcdomain.NewIdentityBasisReference, "basis-"+legalEntity), lifecycle)
	if err != nil {
		t.Fatalf("登记法人：%v", err)
	}
	return registration
}

// Covers: 这一票的责任法人取接受时闭包解析键上的那个法人，经法人册换成它钉着的参与方；闭包查无、不是唯一已解析、法人不在册
// 都答读不出，不当成「没有法人就不核」。
func TestTheResponsibleLegalEntityIsReadFromTheAcceptedClosure(t *testing.T) {
	tenant := assemblyValue(t, pcdomain.NewTenantID, assemblyTenant)
	resolution := assemblyValue(t, psdomain.NewCommercialResolutionID, basisResolution)
	closures := stubClosures{closures: map[string]pcdomain.CommercialClosure{basisResolution: resolvedClosureFor(t, "legal-sz")}}
	entities := stubLegalEntities{registrations: map[string]pcdomain.LegalEntityRegistration{
		"legal-sz": legalEntityRegistration(t, "legal-sz", "party-sz"),
		"legal-sh": legalEntityRegistration(t, "legal-sh", "party-sh"),
	}}
	source, err := adapter.NewClosureResponsibleEntity(closures, entities)
	if err != nil {
		t.Fatal(err)
	}

	entity, err := source.ResponsibleEntityFor(context.Background(), tenant, resolution)
	if err != nil || entity.ID().String() != "legal-sz" || entity.Party().String() != "party-sz" {
		t.Fatalf("责任法人 = %s / %s，%v；want legal-sz / party-sz", entity.ID(), entity.Party(), err)
	}

	unresolved := map[string]*adapter.ClosureResponsibleEntity{}
	unresolved["闭包查无"], _ = adapter.NewClosureResponsibleEntity(stubClosures{}, entities)
	unresolved["闭包不是唯一已解析"], _ = adapter.NewClosureResponsibleEntity(stubClosures{closures: map[string]pcdomain.CommercialClosure{
		basisResolution: pcdomain.ResolveCommercialClosure(pcdomain.NewCommercialRegistry(), pcdomain.ClosureResolutionKey{}, nil),
	}}, entities)
	unresolved["法人不在册"], _ = adapter.NewClosureResponsibleEntity(closures, stubLegalEntities{})
	for name, source := range unresolved {
		if _, err := source.ResponsibleEntityFor(context.Background(), tenant, resolution); !errors.Is(err, adapter.ErrResponsibleLegalEntityUnresolved) {
			t.Errorf("%s：err = %v，want ErrResponsibleLegalEntityUnresolved", name, err)
		}
	}

	if _, err := adapter.NewClosureResponsibleEntity(nil, entities); err == nil {
		t.Error("缺闭包读口的装配没被拒")
	}
	if _, err := adapter.NewClosureResponsibleEntity(closures, nil); err == nil {
		t.Error("缺法人册读口的装配没被拒")
	}
}
