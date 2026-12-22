package postgres

import "go.idp.xyz/idp-parcel/internal/platform/customerscope"

// 清关单自己记着每件包裹属于哪个客户（customs_case.parcels），其余各册经申报单元回到清关单。一张单上有几个客户的，全看得见才看得见。

// visibleCase 判别名 alias 的那张清关单。
func visibleCase(alias string) string {
	return `(SELECT bool_and(COALESCE(` + customerscope.Account("declared ->> 'customer'") + `, false))
		FROM jsonb_array_elements(` + alias + `.parcels) AS declared)`
}

func visibleCaseReference(column string) string {
	return column + ` IN (SELECT owner.case_id FROM customs_compliance.customs_case AS owner
		WHERE owner.tenant_id = $1 AND ` + visibleCase("owner") + `)`
}

func visibleUnit(column string) string {
	return column + ` IN (SELECT declared_unit.unit_id FROM customs_compliance.declaration_unit AS declared_unit
		WHERE declared_unit.tenant_id = $1 AND ` + visibleCaseReference("declared_unit.case_id") + `)`
}

// visibleSubmission 判归到某个提交版本上的外部结果；归不到版本的说不出是哪家的。
func visibleSubmission(column string) string {
	return column + ` IN (SELECT submitted.version_id FROM customs_compliance.declaration_submission AS submitted
		WHERE submitted.tenant_id = $1 AND ` + visibleUnit("submitted.unit_id") + `)`
}

// visibleScope 判一个范围：税费与舱单的范围是申报单元、包裹或合包。
func visibleScope(column string) string {
	return `(` + visibleUnit(column) + ` OR ` + customerscope.Object(column) + `)`
}

// visibleGateScope 判一条门禁条件：范围指着某个申报单元、包裹或作业对象的按它收，其余（全部、某类货）是配置，不涉客户。
func visibleGateScope(column string) string {
	return `(` + visibleScope(column) + ` OR NOT EXISTS (
			SELECT 1 FROM customs_compliance.declaration_unit AS declared_unit
			 WHERE declared_unit.tenant_id = $1 AND declared_unit.unit_id = ` + column + `)
		AND NOT EXISTS (
			SELECT 1 FROM parcel_shipment.customer_parcel AS owned
			 WHERE owned.tenant_id = $1 AND owned.owned_parcel = ` + column + `)
		AND NOT EXISTS (
			SELECT 1 FROM node_operations.work_object_parcel AS held
			 WHERE held.tenant_id = $1 AND held.work_object = ` + column + `))`
}
