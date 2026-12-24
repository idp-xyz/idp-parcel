package postgres

import (
	"fmt"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// 本文件是「一张面单还算不算数」在库上的写法，两处共用：还要出面单的委托（unlabelled_shipments.go）与能进交接清单的面单
// （label_transaction_views.go）。判据与 application 的 standingLabels、label_manifest 逐件核的那几条相同；快照里没有的键按空数组算。

// labelInFlightSQL 说交易 transaction 还没定案：已建立、已提交渠道或结果不确定。
func labelInFlightSQL(transaction string) string {
	return fmt.Sprintf("%s.state IN (%d, %d, %d)", transaction,
		domain.LabelTransactionEstablished, domain.LabelTransactionSubmitted, domain.LabelTransactionResultUncertain)
}

// labelStandsSQL 说包裹 parcel 在交易 transaction 上有一张受理了、没被渠道作废也没被换单替代的面单。parcel 是文本表达式。
func labelStandsSQL(transaction, parcel string) string {
	return fmt.Sprintf(`(coalesce((%[1]s.snapshot -> 'parcelResults') @> jsonb_build_array(jsonb_build_object('parcel', %[2]s, 'accepted', true)), false)
		    AND NOT EXISTS (
		        SELECT 1
		          FROM jsonb_array_elements(%[1]s.snapshot -> 'followUpActions') AS action
		         WHERE (action ->> 'kind')::int IN (%[3]d, %[4]d)
		           AND (jsonb_array_length(coalesce(action -> 'parcels', '[]'::jsonb)) = 0 OR (action -> 'parcels') ? %[2]s)))`,
		transaction, parcel, domain.ChannelVoidAction, domain.ChannelReplacementAction)
}

// labelManifestableSQL 说包裹 parcel 在交易 transaction 上的那张面单还能列进交接清单：还算数、没列在另一张没被拒绝的清单上，
// 而且这一件还在走——有终局或已取消的件不会再交给渠道。
func labelManifestableSQL(transaction, parcel string) string {
	return labelStandsSQL(transaction, parcel) + fmt.Sprintf(`
		    AND NOT EXISTS (
		        SELECT 1
		          FROM parcel_shipment.label_manifest_entry entry
		          JOIN parcel_shipment.label_manifest manifest
		            ON manifest.tenant_id = entry.tenant_id AND manifest.manifest_id = entry.manifest_id
		         WHERE entry.tenant_id = %[1]s.tenant_id
		           AND entry.transaction_id = %[1]s.label_transaction_id
		           AND entry.parcel = %[2]s
		           AND manifest.state <> '%[3]s')
		    AND NOT EXISTS (
		        SELECT 1
		          FROM parcel_shipment.final_outcome f
		         WHERE f.tenant_id = %[1]s.tenant_id AND f.parcel_id = %[2]s AND f.is_current)
		    AND NOT EXISTS (
		        SELECT 1
		          FROM parcel_shipment.parcel_cancellation c
		         WHERE c.tenant_id = %[1]s.tenant_id AND c.parcel_id = %[2]s AND %[4]s)`,
		transaction, parcel, domain.LabelManifestRejected, effectiveCancellation)
}
