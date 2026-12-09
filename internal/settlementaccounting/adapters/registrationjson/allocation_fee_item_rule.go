package registrationjson

import (
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

type allocationFeeItemRuleDocument struct {
	TenantID    string `json:"tenantId"`
	FeeItem     string `json:"feeItem"`
	RuleVersion string `json:"ruleVersion"`
}

// AllocationFeeItemRuleFromJSON 译装「这个本公司费用项目上的共享金额用哪一版分摊规则」。分法不在这里，另在分法册。
func AllocationFeeItemRuleFromJSON(raw []byte) (domain.TenantID, string, domain.AllocationRuleVersionReference, error) {
	var document allocationFeeItemRuleDocument
	if err := decodeStrict(raw, &document); err != nil {
		return domain.TenantID{}, "", domain.AllocationRuleVersionReference{}, fmt.Errorf("费用项目分摊规则输入不是本入口的形状：%w", err)
	}
	tenant, err := domain.NewTenantID(document.TenantID)
	if err != nil {
		return domain.TenantID{}, "", domain.AllocationRuleVersionReference{}, fmt.Errorf("tenantId：%w", err)
	}
	feeItem := strings.TrimSpace(document.FeeItem)
	if feeItem == "" {
		return domain.TenantID{}, "", domain.AllocationRuleVersionReference{}, fmt.Errorf("feeItem：要写本公司费用项目编号")
	}
	rule, err := domain.NewAllocationRuleVersionReference(document.RuleVersion)
	if err != nil {
		return domain.TenantID{}, "", domain.AllocationRuleVersionReference{}, fmt.Errorf("ruleVersion：%w", err)
	}
	return tenant, feeItem, rule, nil
}
