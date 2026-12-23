package main

import (
	"context"

	customsdomain "go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	customsports "go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

func init() {
	registerUnwired(customsCatalogueWiring{
		complianceRules:    unwiredComplianceRules{},
		caseRegisters:      unwiredCaseRegisters{},
		gateConditions:     unwiredGateConditions{},
		gateRules:          unwiredGateRules{},
		portsPaths:         unwiredPortsPaths{},
		credentials:        unwiredCredentialCatalogue{},
		dutyCollaborations: unwiredDutyReconciliationCatalogue{},
		dutyVerifications:  unwiredDutyReconciliationCatalogue{},
		restrictions:       unwiredRestrictions{},
	})
}

// ListNodeCustomsZones 补齐 unwiredPortsPaths 的方法表：节点关务区域并进了口岸与申报路径的读口。占位只在装配测试里用，所以写在
// 这里，不进非测试的占位文件。
func (unwiredPortsPaths) ListNodeCustomsZones(
	context.Context,
	customsdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsports.NodeCustomsZoneCatalogueEntry], error) {
	return cataloguepage.Result[customsports.NodeCustomsZoneCatalogueEntry]{}, errOrchestrationNotWired
}

// unwiredGateRules 是两条门禁规则册列表读口的占位，方法表与 customsports.GateRuleCatalogueRead 逐一对上。
type unwiredGateRules struct{}

func (unwiredGateRules) ListDutyPaymentGateRules(
	context.Context,
	customsdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsports.DutyPaymentGateRuleEntry], error) {
	return cataloguepage.Result[customsports.DutyPaymentGateRuleEntry]{}, errOrchestrationNotWired
}

func (unwiredGateRules) ListWeightDiscrepancyGateRules(
	context.Context,
	customsdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsports.WeightDiscrepancyGateRuleEntry], error) {
	return cataloguepage.Result[customsports.WeightDiscrepancyGateRuleEntry]{}, errOrchestrationNotWired
}

func (unwiredGateRules) ListPayerRequirements(
	context.Context,
	customsdomain.TenantID,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsports.PayerRequirementEntry], error) {
	return cataloguepage.Result[customsports.PayerRequirementEntry]{}, errOrchestrationNotWired
}

// unwiredRestrictions 是两册限制列表读口的占位。
type unwiredRestrictions struct{}

func (unwiredRestrictions) ListRegulatoryRestrictions(
	context.Context,
	customsdomain.TenantID,
	customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsdomain.RegulatoryRestriction], error) {
	return cataloguepage.Result[customsdomain.RegulatoryRestriction]{}, errOrchestrationNotWired
}

func (unwiredRestrictions) ListInternalRestrictions(
	context.Context,
	customsdomain.TenantID,
	customerscope.Visibility,
	int,
	cataloguepage.Query,
) (cataloguepage.Result[customsdomain.InternalRestriction], error) {
	return cataloguepage.Result[customsdomain.InternalRestriction]{}, errOrchestrationNotWired
}
