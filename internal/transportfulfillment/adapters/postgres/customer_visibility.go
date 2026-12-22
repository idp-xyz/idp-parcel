package postgres

import "go.idp.xyz/idp-parcel/internal/platform/customerscope"

// visibleSegment 判一段实际履约：段内参与过的对象全看得见才看得见。一段常拼着几家的货，只露一部分会露出别家有几件、走到哪。
// 对象认不出归谁的段只有看得见全部客户的人看得见。column 要带外层的别名：子查询里也有 segment_ref，不带就成了自己比自己。
func visibleSegment(column string) string {
	return `(SELECT bool_and(COALESCE(` + customerscope.Object("inside.object_ref") + `, false))
		FROM transport_fulfillment.fulfillment_participation AS inside
		WHERE inside.tenant_id = $1 AND inside.segment_ref = ` + column + `)`
}
