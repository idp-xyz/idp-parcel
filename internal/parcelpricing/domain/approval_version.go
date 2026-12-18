package domain

import "go.idp.xyz/idp-parcel/internal/platform/ruleversion"

func PlanPriceCardApproval(tenant string, history []ruleversion.Row, request ruleversion.Request) (ruleversion.Row, string) {
	return planApproval(tenant, history, request, NewPriceCardApprovalDutyRule)
}

func PlanReferenceReview(tenant string, history []ruleversion.Row, request ruleversion.Request) (ruleversion.Row, string) {
	return planApproval(tenant, history, request, NewReferenceReviewDutyRule)
}

// 两类规则各经本册的领域构造器校验，共用附加权限和版本流程。
func planApproval[T any](tenant string, history []ruleversion.Row, request ruleversion.Request, build func(TenantID, bool, OperatorGrant) (T, error)) (ruleversion.Row, string) {
	const read = "MASTER_DATA_AND_OPERATIONS_READ"
	id, err := NewTenantID(tenant)
	if err != nil {
		return ruleversion.Row{}, "INVALID_CHANGE"
	}
	if request.Action == "SUBMIT" {
		if request.Distinct == nil {
			return ruleversion.Row{}, "INVALID_CHANGE"
		}
		var extra OperatorGrant
		if request.RequireRead {
			extra, err = NewOperatorGrant(read)
			if err != nil {
				return ruleversion.Row{}, "INVALID_CHANGE"
			}
		}
		if _, err := build(id, *request.Distinct, extra); err != nil {
			return ruleversion.Row{}, "INVALID_CHANGE"
		}
	}
	return ruleversion.Next(history, request, read)
}
