package main

import (
	"context"

	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	commercialapp "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	commercialdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

func init() {
	registerUnwired(commercialApprovalDutyRuleWiring{
		// 操作者接入管理面的两只 Intake 由特性自建；装配测试里它们是未配置那一只。
		administrationWrite: commercialhttp.UnconfiguredIntake{},
		administrationRead:  commercialhttp.UnconfiguredIntake{},
		registration:        unwiredApprovalDutyRule{},
		rule:                unwiredApprovalDutyRule{},
	})
}

// unwiredApprovalDutyRule 是审批职责规则登记与读回的占位：装配测试用它证每一行都接到了处理器、且未配置 Intake 拒在编排之前。
type unwiredApprovalDutyRule struct{}

func (unwiredApprovalDutyRule) Register(
	context.Context, commercialapp.RegisterApprovalDutyRuleCommand,
) (commercialapp.ApprovalDutyRuleRegistrationResult, error) {
	return commercialapp.ApprovalDutyRuleRegistrationResult{}, errOrchestrationNotWired
}

func (unwiredApprovalDutyRule) Handle(
	context.Context, commercialdomain.TenantID,
) (commercialapp.ApprovalDutyRuleReadback, error) {
	return commercialapp.ApprovalDutyRuleReadback{}, errOrchestrationNotWired
}
