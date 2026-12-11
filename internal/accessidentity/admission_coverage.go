package accessidentity

import (
	"context"
	"slices"
	"time"
)

// AdmissionFamily 是一对准入要求出自哪一族写口，只为让人按族读准入现状：运营决定是操作者在管理台做的，外部结果与资金事实是
// 集成客户端回传的，客户命令与仓配货主写口是首方客户端提交的，作业事实是设备上报的，仓配运营决定是操作者在仓配页做的。
type AdmissionFamily string

const (
	AdmissionFamilyOperationDecision      AdmissionFamily = "OPERATION_DECISION"
	AdmissionFamilyExternalFact           AdmissionFamily = "EXTERNAL_FACT"
	AdmissionFamilyCustomerCommand        AdmissionFamily = "CUSTOMER_COMMAND"
	AdmissionFamilyWorkFact               AdmissionFamily = "WORK_FACT"
	AdmissionFamilyWarehouseDecision      AdmissionFamily = "WAREHOUSE_DECISION"
	AdmissionFamilyWarehouseCustomerWrite AdmissionFamily = "WAREHOUSE_CUSTOMER_WRITE"
)

// CataloguedAdmissionRequirement 是清单上的一对准入要求连同它的族。Asked 为假的那一对对照册收得下、却没有哪一口会问它：
// 准入现状不列它——列出来就会有「这一对放行了」而问另一对的写口照样拒的假象。
type CataloguedAdmissionRequirement struct {
	Family      AdmissionFamily
	Requirement AdmissionRequirement
	Asked       bool
}

// warehouseDecisionsAdmittedByLiteral 是按决定种类字面量判准入的仓配运营决定（ADR-0384 决定八）：能力词与事实类型词都是这一种
// 决定的字面量，不走 CapabilityOperationDecision 那个词。
var warehouseDecisionsAdmittedByLiteral = []DecisionKind{
	DecisionGoodsRecordOnBehalf,
	DecisionInboundPreAdviceRecordOnBehalf,
	DecisionInboundPreAdviceClose,
	DecisionReceiptDiscrepancyRecordOnBehalf,
	DecisionUnclaimedArrivalClaim,
	DecisionUnclaimedArrivalDisposition,
	DecisionStockImportSubmission,
	DecisionConditionRestore,
	DecisionProcessingInstruction,
	DecisionRelabelInstruction,
	DecisionStockFreeze,
	DecisionStockCount,
	DecisionStockAdjustmentApproval,
	DecisionStockAdjustmentSubmission,
	DecisionOutboundRequestRecordOnBehalf,
	DecisionWaveRelease,
	DecisionOutboundConfirmationCorrection,
	DecisionReturnRecordOnBehalf,
}

// decisionsAskedByNoFace 是认证时不判准入范围的决定种类：平台运维与试点治理的登记动作。治理登记不能要准入——开通准入的正是
// 它们，要了就谁也开不了第一扇门；重新投递不形成新的生产事实。它们在运营决定词下的那一对没有哪一口问，记 Asked 为假，准入
// 现状不把它们列成「未放行」。
var decisionsAskedByNoFace = []DecisionKind{
	DecisionEnvelopeRedelivery,
	DecisionGovernanceAdmissionOpening,
	DecisionGovernanceSuspension,
	DecisionGovernanceProposal,
	DecisionGovernanceConfirmation,
	DecisionGovernanceProposalWithdrawal,
}

// AdmissionRequirementCatalogue 交回准入范围对照收得下的每一对准入要求，按族、再按各词表的次序排。它是 checkAdmissionRequirement
// 的判据本身，也是准入现状逐对作答的那份清单：对照登得进的就是要判的，两边不会一边多一对。各族的词只从各自的唯一来源取
// （DecisionKinds、externalFactTypes、customerCapabilitiesAdmittedAtMint、workFactKindsAdmittedAtMint、
// warehouseCustomerWriteAdmission），这里不另抄词。
//
// 运营决定一族收全部决定种类，仓配那几种也在内：对照册历来按这个收，演示种子与开通脚本也逐种登在这个词下。但仓配那几种的
// 认证方问的是字面量那一对（warehousefulfillment 的 mintWarehouseDecision），运营决定词下的那一对没有哪一口问，记 Asked 为假。
func AdmissionRequirementCatalogue() []CataloguedAdmissionRequirement {
	var catalogue []CataloguedAdmissionRequirement
	add := func(family AdmissionFamily, capability, factKind string, asked bool) {
		catalogue = append(catalogue, CataloguedAdmissionRequirement{
			Family:      family,
			Requirement: AdmissionRequirement{Capability: capability, FactKind: factKind},
			Asked:       asked,
		})
	}
	for _, kind := range DecisionKinds() {
		add(AdmissionFamilyOperationDecision, CapabilityOperationDecision.String(), kind.String(),
			!slices.Contains(warehouseDecisionsAdmittedByLiteral, kind) && !slices.Contains(decisionsAskedByNoFace, kind))
	}
	for _, kind := range warehouseDecisionsAdmittedByLiteral {
		add(AdmissionFamilyWarehouseDecision, kind.String(), kind.String(), true)
	}
	for _, fact := range externalFactTypes {
		add(AdmissionFamilyExternalFact, ExternalFactAdmissionCapability, string(fact), true)
	}
	for _, capability := range customerCapabilitiesAdmittedAtMint {
		add(AdmissionFamilyCustomerCommand, CustomerCommandAdmissionCapability, capability.String(), true)
	}
	submission := ShipmentRequestSubmissionAdmission()
	add(AdmissionFamilyCustomerCommand, submission.Capability, submission.FactKind, true)
	for _, capability := range customerCapabilities {
		if requirement := warehouseCustomerWriteAdmission(capability); requirement != nil {
			add(AdmissionFamilyWarehouseCustomerWrite, requirement.Capability, requirement.FactKind, true)
		}
	}
	for _, kind := range workFactKindsAdmittedAtMint {
		add(AdmissionFamilyWorkFact, CapabilityWorkFactRegistration.String(), kind.String(), true)
	}
	return catalogue
}

// AdmissionStandingKind 是一对准入要求在某一刻的现状。准入判据见 adapters/pilotgovernance 的 AdmissionScope.Admits：
// 先取本租户此刻生效的对照换出对象范围，再问治理登记册的生产权威区间。现状逐格对应那两步各自卡在哪。
type AdmissionStandingKind string

const (
	// AdmissionAdmitted：对照生效、区间覆盖，问这一对的写口放行。
	AdmissionAdmitted AdmissionStandingKind = "ADMITTED"
	// AdmissionNotCovered：对照生效，但它指的对象范围上没有本产品的生产权威区间覆盖此刻；续办是登区间。
	AdmissionNotCovered AdmissionStandingKind = "NOT_COVERED"
	// AdmissionNotMapped：本租户此刻没有生效的对照；续办是登对照（对照指的范围上也要有区间）。
	AdmissionNotMapped AdmissionStandingKind = "NOT_MAPPED"
	// AdmissionMappingConflict：同一个键此刻有两行对照都生效。准入判据对它答读不动、不放行；续办是结束其中一行。
	AdmissionMappingConflict AdmissionStandingKind = "MAPPING_CONFLICT"
)

// AdmissionStanding 是一对准入要求的现状。ObjectScope 只在对照生效（ADMITTED、NOT_COVERED）时在场。
type AdmissionStanding struct {
	Family      AdmissionFamily
	Requirement AdmissionRequirement
	Kind        AdmissionStandingKind
	ObjectScope string
}

// AdmissionCoverageAnswer 是某租户某一刻的准入现状。Configured 为假：本产品在治理登记册里的权威串没配，准入范围是
// UnconfiguredAdmissionScope，一切生产写都答不在准入范围，逐对列现状没有意义，Standings 为空。
type AdmissionCoverageAnswer struct {
	Configured bool
	Standings  []AdmissionStanding
}

// AdmissionCoverage 答某租户在 at 那一刻清单上每一对有写口问的准入要求（Asked）的现状；读不动时交回错误，不答「都没放行」。
type AdmissionCoverage interface {
	AdmissionCoverage(ctx context.Context, tenantID string, at time.Time) (AdmissionCoverageAnswer, error)
}

// UnconfiguredAdmissionCoverage 与 UnconfiguredAdmissionScope 成对：权威串没配时装配点交给准入现状读口的就是这一只，
// 对照与区间一行都不读。
type UnconfiguredAdmissionCoverage struct{}

func (UnconfiguredAdmissionCoverage) AdmissionCoverage(context.Context, string, time.Time) (AdmissionCoverageAnswer, error) {
	return AdmissionCoverageAnswer{}, nil
}

// AdmissionScopeMappingLedger 是对照册按租户整本读的口，准入现状读口用它：一次取本租户的全部行连同结束，不逐键各查一次。
// 词已不在 AdmissionRequirementCatalogue 上的行不交回——没有哪一口再问它，列进现状只会多出一对没人判的。
type AdmissionScopeMappingLedger interface {
	ListAdmissionScopeMappings(ctx context.Context, tenantID string) ([]RecordedAdmissionScopeMapping, error)
}
