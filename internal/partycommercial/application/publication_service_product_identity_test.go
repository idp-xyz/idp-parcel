package application_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 本文件证服务产品的名称与形态随发布登上：受控批文与待批准发布两条路都走同一个用例，形态挂在刚生效的那一版上。

func productIdentity(t *testing.T, name string, form domain.ServiceProductForm) *application.ServiceProductDeclaration {
	t.Helper()
	declaration := &application.ServiceProductDeclaration{Form: form}
	if name != "" {
		declaration.Name = pcValue(t, domain.NewServiceProductName, name)
	}
	return declaration
}

func productIdentitySpec(t *testing.T, objectID, label string, body domain.ServiceProductBody) domain.CommercialVersionSpec {
	t.Helper()
	spec := publishSpec(t, domain.ServiceProductObject, objectID, label)
	canonical, err := domain.CanonicalizePublicationContent(domain.PublicationContent{Kind: domain.ServiceProductObject, ServiceProduct: &body})
	if err != nil {
		t.Fatalf("规范化服务产品正文：%v", err)
	}
	spec.ContentDigest = canonical.Digest()
	return spec
}

func publishProduct(t *testing.T, registry *publicationRegistryDouble, spec domain.CommercialVersionSpec, declarations application.CommercialDeclarations) (application.PublishCommercialAuthorityResult, error) {
	t.Helper()
	handler := application.NewPublishCommercialAuthorityHandler(registry, fixedClock{at: pubNow}, &operatorRegistrationHandoffDouble{})
	return handler.Handle(context.Background(), application.PublishCommercialAuthorityCommand{
		Spec:         spec,
		Approval:     publishApproval(t, "product-1"),
		RoleStanding: domain.ApprovalRoleConfirmed,
		Declarations: declarations,
	})
}

// Covers: 名称与形态随版本发布——形态写进形态册、拥有对象是已生效的那一版；名称写进名称册；报告各占一格。只录一格就只写一格。
func TestAServiceProductPublishesItsNameAndForm(t *testing.T) {
	name := pcValue(t, domain.NewServiceProductName, "合成美国专线")
	registry := &publicationRegistryDouble{}
	result, err := publishProduct(t, registry,
		productIdentitySpec(t, "product-1", "v1", domain.ServiceProductBody{Name: name, Form: domain.LabelChannelServiceForm}),
		application.CommercialDeclarations{ServiceProduct: productIdentity(t, "合成美国专线", domain.LabelChannelServiceForm)})
	if err != nil || result.Outcome() != application.CommercialVersionPublishedEffective {
		t.Fatalf("outcome = %q, err = %v, cause = %v", result.Outcome(), err, result.RefusalCause())
	}
	if len(registry.savedProducts) != 1 || registry.savedProducts[0].Form() != domain.LabelChannelServiceForm ||
		registry.savedProducts[0].Version().Status() != domain.CommercialVersionEffective {
		t.Fatalf("形态册收到 %#v", registry.savedProducts)
	}
	if len(registry.savedProductNames) != 1 || registry.savedProductNames[0].String() != "合成美国专线" {
		t.Fatalf("名称册收到 %v", registry.savedProductNames)
	}
	reports := result.Declarations()
	if len(reports) != 2 || reports[0].Channel.String() != "SERVICE_PRODUCT_FORM" || reports[0].Outcome != ports.DeclarationSaved ||
		reports[1].Channel.String() != "SERVICE_PRODUCT_NAME" || reports[1].Outcome != ports.DeclarationSaved {
		t.Fatalf("报告 = %#v", reports)
	}

	formOnly := &publicationRegistryDouble{}
	if result, err := publishProduct(t, formOnly,
		productIdentitySpec(t, "product-1", "v1", domain.ServiceProductBody{Form: domain.NetworkServiceForm}),
		application.CommercialDeclarations{ServiceProduct: productIdentity(t, "", domain.NetworkServiceForm)}); err != nil ||
		result.Outcome() != application.CommercialVersionPublishedEffective || len(formOnly.savedProducts) != 1 || len(formOnly.savedProductNames) != 0 {
		t.Fatalf("只录形态：%q %v，形态 %d 份、名称 %d 份", result.Outcome(), err, len(formOnly.savedProducts), len(formOnly.savedProductNames))
	}
}

// Covers: 带名称或形态的项过对账门——声明的摘要不是按这份正文算的就不受理，一个字节不写；挂在别的册的版本上在写之前拒，不静默
// 丢弃。
func TestAServiceProductNameAndFormAreGuardedBeforeAnythingIsWritten(t *testing.T) {
	registry := &publicationRegistryDouble{}
	result, err := publishProduct(t, registry, publishSpec(t, domain.ServiceProductObject, "product-1", "v1"),
		application.CommercialDeclarations{ServiceProduct: productIdentity(t, "合成美国专线", domain.LabelChannelServiceForm)})
	if err != nil {
		t.Fatalf("Handle：%v——未受理不是 error", err)
	}
	if result.Outcome() != application.CommercialPublicationNotAccepted || !errors.Is(result.RefusalCause(), domain.ErrDeclaredDigestMismatch) {
		t.Fatalf("outcome = %q, cause = %v; want NOT_ACCEPTED / ErrDeclaredDigestMismatch", result.Outcome(), result.RefusalCause())
	}
	if _, computed, ok := result.DigestReconciliation(); !ok || !strings.HasPrefix(computed, "PCC-7:") {
		t.Fatalf("对账的串 = %q / %v", computed, ok)
	}

	foreign := contractDeclarations(t, "rules-1")
	spec := customerContractSpec(t, "contract-1", "v1", foreign)
	foreign.ServiceProduct = productIdentity(t, "合成美国专线", domain.ServiceProductFormInvalid)
	handler := application.NewPublishCommercialAuthorityHandler(registry, fixedClock{at: pubNow}, &operatorRegistrationHandoffDouble{})
	if _, err := handler.Handle(context.Background(), application.PublishCommercialAuthorityCommand{
		Spec: spec, Approval: publishApproval(t, "contract-1"), RoleStanding: domain.ApprovalRoleConfirmed, Declarations: foreign,
	}); !errors.Is(err, domain.ErrInvalidServiceProduct) {
		t.Fatalf("名称挂在合同上：err = %v, want ErrInvalidServiceProduct", err)
	}
	if len(registry.savedVersions) != 0 || len(registry.savedProducts) != 0 || len(registry.savedProductNames) != 0 || len(registry.declarationLog) != 0 {
		t.Fatal("拒收的发布写了库")
	}
}

// Covers: 形态册、名称册上已经有别的内容时，冲突留在报告里，发布不因此失败——版本已经登上，改名改形态发新版本。
func TestAConflictingServiceProductFormIsReportedNotRaised(t *testing.T) {
	registry := &publicationRegistryDouble{
		productOutcome:     ports.ServiceProductContentConflict,
		declarationOutcome: ports.DeclarationAlreadyRegistered,
	}
	name := pcValue(t, domain.NewServiceProductName, "合成美国专线")
	result, err := publishProduct(t, registry,
		productIdentitySpec(t, "product-1", "v1", domain.ServiceProductBody{Name: name, Form: domain.NetworkServiceForm}),
		application.CommercialDeclarations{ServiceProduct: productIdentity(t, "合成美国专线", domain.NetworkServiceForm)})
	if err != nil {
		t.Fatalf("Handle：%v", err)
	}
	reports := result.Declarations()
	if len(reports) != 2 || reports[0].Outcome != ports.DeclarationContentConflict || reports[1].Outcome != ports.DeclarationAlreadyRegistered {
		t.Fatalf("报告 = %#v", reports)
	}
}

// Covers: 待批准发布上录的名称与形态，发布时原样折回同一个用例；没录的一格都不写，由补登的口去登。
func TestTheNameAndFormOnADraftPublishThroughTheExistingUseCase(t *testing.T) {
	for name, tc := range map[string]struct {
		body  *domain.ServiceProductBody
		forms int
		names int
	}{
		"两格都录": {&domain.ServiceProductBody{Name: pcValue(t, domain.NewServiceProductName, "合成美国专线"), Form: domain.LabelChannelServiceForm}, 1, 1},
		"只录名称": {&domain.ServiceProductBody{Name: pcValue(t, domain.NewServiceProductName, "合成美国专线")}, 0, 1},
		"都没录":  {nil, 0, 0},
	} {
		t.Run(name, func(t *testing.T) {
			drafts := newDraftRegistryDouble()
			shell := draftShell(t, domain.ServiceProductObject, "product-1", "v1")
			submitted, err := application.NewSubmitPublicationDraftHandler(drafts, fixedClock{at: draftSubmittedAt}).Handle(context.Background(),
				application.SubmitPublicationDraftCommand{
					Shell:     shell,
					Content:   domain.PublicationContent{Kind: domain.ServiceProductObject, ServiceProduct: tc.body},
					Submitter: pcValue(t, domain.NewOperatorSubjectReference, "op-submitter"),
				})
			if err != nil || submitted.Outcome() != application.PublicationDraftSubmitted {
				t.Fatalf("录入 = %q, %v", submitted.Outcome(), err)
			}
			approved, err := application.NewApprovePublicationDraftHandler(drafts, approvalDutyRuleDouble{rule: dutyRule(t, true, ""), found: true}, fixedClock{at: draftApprovedAt}).
				Handle(context.Background(), application.ApprovePublicationDraftCommand{
					Tenant: shell.TenantID, Kind: shell.Kind, ObjectID: shell.ObjectID, Version: shell.Version,
					Approver: operatorSubject(t, "op-approver"),
				})
			if err != nil || approved.Outcome() != application.PublicationDraftApproved {
				t.Fatalf("批准 = %q, %v", approved.Outcome(), err)
			}
			registry := &publicationRegistryDouble{}
			publisher := application.NewPublishCommercialAuthorityHandler(registry, fixedClock{at: draftPublishedAt}, &operatorRegistrationHandoffDouble{})
			result, err := application.NewPublishPublicationDraftHandler(drafts, publisher, fixedClock{at: draftPublishedAt}).
				Handle(context.Background(), application.PublishPublicationDraftCommand{
					Tenant: shell.TenantID, Kind: shell.Kind, ObjectID: shell.ObjectID, Version: shell.Version,
				})
			if err != nil || result.Outcome() != application.PublicationDraftPublished {
				t.Fatalf("发布 = %q, %v", result.Outcome(), err)
			}
			if len(registry.savedProducts) != tc.forms || len(registry.savedProductNames) != tc.names {
				t.Fatalf("形态 %d 份、名称 %d 份，want %d / %d", len(registry.savedProducts), len(registry.savedProductNames), tc.forms, tc.names)
			}
			draft, _ := submitted.Draft()
			if len(registry.savedVersions) != 1 || registry.savedVersions[0].ContentDigest() != draft.Canonical().Digest() {
				t.Fatalf("入册的版本 = %#v", registry.savedVersions)
			}
		})
	}
}
