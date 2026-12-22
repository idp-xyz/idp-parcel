package postgres

import "go.idp.xyz/idp-parcel/internal/platform/customerscope"

// visibleReception 判一笔收寄：关联上了包裹的看那件包裹；还没关联的看候选，候选都看得见才算。一个候选都没有的认不出是哪家的，
// 只有看得见全部客户的人看得见。
func visibleReception(intake, candidates string) string {
	return `CASE WHEN ` + intake + ` ->> 'association' IS NOT NULL THEN ` + customerscope.Parcel(intake+` ->> 'association'`) + `
		ELSE (SELECT bool_and(COALESCE(` + customerscope.Parcel("candidate.parcel") + `, false))
		        FROM jsonb_array_elements_text(` + candidates + `) AS candidate(parcel)) END`
}

// visibleConsolidationUnit 判一只合包：装过的全看得见才算；还没装过东西的谁都看得见，开包的人要找得到它才装得进去。
var visibleConsolidationUnit = `(` + customerscope.Object("unit_id") + ` OR NOT EXISTS (
		SELECT 1 FROM node_operations.consolidation_fact AS loaded
		 WHERE loaded.tenant_id = $1 AND loaded.unit_id = consolidation_unit.unit_id AND loaded.action = 'ADD_MEMBER'))`
