package accessidentity_test

import (
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
)

// Covers: 准入要求清单就是对照登记口认的那一份——清单上每一对都登得进对照，没有重复；各族认证方交回的准入要求都在清单上，
// 族也记对；运营决定一族逐种收全部决定种类。清单之外登不进由 TestAnAdmissionScopeMappingTakesOnlyRequirementsAFaceAsksFor 钉。
func TestTheAdmissionRequirementCatalogueIsWhatTheMappingRegisterTakes(t *testing.T) {
	interval, err := accessidentity.NewEffectiveInterval(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	catalogue := accessidentity.AdmissionRequirementCatalogue()
	families := map[accessidentity.AdmissionRequirement]accessidentity.AdmissionFamily{}
	counts := map[accessidentity.AdmissionFamily]int{}
	for _, entry := range catalogue {
		if _, duplicated := families[entry.Requirement]; duplicated {
			t.Fatalf("清单上 %+v 出现两次", entry.Requirement)
		}
		families[entry.Requirement] = entry.Family
		counts[entry.Family]++
		if _, err := accessidentity.NewAdmissionScopeMapping("SYN-TENANT-01", "SYN-MAP-1", entry.Requirement, "SYN-SCOPE", interval, "SYN-BASIS"); err != nil {
			t.Fatalf("清单上的 %+v 登不进对照：%v", entry.Requirement, err)
		}
	}
	if counts[accessidentity.AdmissionFamilyOperationDecision] != len(accessidentity.DecisionKinds()) {
		t.Fatalf("运营决定一族 %d 对，决定种类 %d 种", counts[accessidentity.AdmissionFamilyOperationDecision], len(accessidentity.DecisionKinds()))
	}
	asked := map[accessidentity.AdmissionRequirement]accessidentity.AdmissionFamily{
		*accessidentity.WorkFactAdmission(accessidentity.WorkFactPick):                                                                                   accessidentity.AdmissionFamilyWorkFact,
		*accessidentity.WorkFactAdmission(accessidentity.WorkFactReturnReceipt):                                                                          accessidentity.AdmissionFamilyWorkFact,
		accessidentity.ShipmentRequestSubmissionAdmission():                                                                                              accessidentity.AdmissionFamilyCustomerCommand,
		{Capability: accessidentity.CustomerCommandAdmissionCapability, FactKind: accessidentity.CustomerCapabilityParcelCancellation.String()}:          accessidentity.AdmissionFamilyCustomerCommand,
		{Capability: accessidentity.ExternalFactAdmissionCapability, FactKind: string(accessidentity.FactExternalFunds)}:                                 accessidentity.AdmissionFamilyExternalFact,
		{Capability: accessidentity.DecisionWaveRelease.String(), FactKind: accessidentity.DecisionWaveRelease.String()}:                                 accessidentity.AdmissionFamilyWarehouseDecision,
		{Capability: accessidentity.CustomerCapabilityReturnDisposition.String(), FactKind: accessidentity.CustomerCapabilityReturnDisposition.String()}: accessidentity.AdmissionFamilyWarehouseCustomerWrite,
		{Capability: accessidentity.CapabilityOperationDecision.String(), FactKind: accessidentity.DecisionLoadAssignment.String()}:                      accessidentity.AdmissionFamilyOperationDecision,
	}
	for requirement, family := range asked {
		if got, listed := families[requirement]; !listed || got != family {
			t.Fatalf("%+v：清单上 listed=%v 族 %q，want 族 %q", requirement, listed, got, family)
		}
	}
	if counts[accessidentity.AdmissionFamilyWarehouseDecision] != 18 {
		t.Fatalf("仓配运营决定 %d 对，want 18", counts[accessidentity.AdmissionFamilyWarehouseDecision])
	}
	// 仓配那几种决定只按字面量那一对判：运营决定词下的同种那一对登得进、却没人问，现状不列；字面量那一对有人问。重新投递与
	// 试点治理的登记决定认证时不判准入（治理登记开的正是准入），那一对也没人问。
	askedByNoFace := map[string]bool{
		accessidentity.DecisionEnvelopeRedelivery.String():           true,
		accessidentity.DecisionGovernanceAdmissionOpening.String():   true,
		accessidentity.DecisionGovernanceSuspension.String():         true,
		accessidentity.DecisionGovernanceProposal.String():           true,
		accessidentity.DecisionGovernanceConfirmation.String():       true,
		accessidentity.DecisionGovernanceProposalWithdrawal.String(): true,
	}
	for _, entry := range catalogue {
		literal := entry.Family == accessidentity.AdmissionFamilyWarehouseDecision
		shadowed := entry.Family == accessidentity.AdmissionFamilyOperationDecision &&
			(families[accessidentity.AdmissionRequirement{Capability: entry.Requirement.FactKind, FactKind: entry.Requirement.FactKind}] == accessidentity.AdmissionFamilyWarehouseDecision ||
				askedByNoFace[entry.Requirement.FactKind])
		if entry.Asked == shadowed || (literal && !entry.Asked) {
			t.Fatalf("%+v：Asked=%v", entry.Requirement, entry.Asked)
		}
	}
}
