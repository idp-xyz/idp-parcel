package domain

import "go.idp.xyz/idp-parcel/internal/platform/ruleversion"

// PlanCommercialApproval 先校验本册的租户和批准条件，再按统一的版本流程决定是否需要复核。
func PlanCommercialApproval(tenant string, history []ruleversion.Row, request ruleversion.Request) (ruleversion.Row, string) {
	const read = "MASTER_DATA_AND_OPERATIONS_READ"
	id, err := NewTenantID(tenant)
	if err != nil {
		return ruleversion.Row{}, "INVALID_CHANGE"
	}
	if request.Action == "SUBMIT" {
		if request.Distinct == nil {
			return ruleversion.Row{}, "INVALID_CHANGE"
		}
		var extra AuthorityLevel
		if request.RequireRead {
			extra, err = NewAuthorityLevel(read)
			if err != nil {
				return ruleversion.Row{}, "INVALID_CHANGE"
			}
		}
		if _, err := NewApprovalDutyRule(id, *request.Distinct, extra); err != nil {
			return ruleversion.Row{}, "INVALID_CHANGE"
		}
	}
	return ruleversion.Next(history, request, read)
}
