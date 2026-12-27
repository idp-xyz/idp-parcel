-- 本次服务已经了结的包裹：托运发布给别的上下文读的只读视图。有当前终局的是办完了，没有终局而有有效取消的是取消了，一件至多一行。
-- 有效取消与 FindCancellation 同一判法。终局失效、取消被认定依据不成立以后这一行就没有了：了结不了结只在托运判，读的人不另记一份。

CREATE VIEW parcel_shipment.ended_parcel AS
SELECT final.tenant_id,
       final.parcel_id   AS ended_parcel,
       'FINAL'           AS ended_by,
       final.occurred_at AS ended_at
  FROM parcel_shipment.final_outcome AS final
 WHERE final.is_current
UNION ALL
SELECT cancellation.tenant_id,
       cancellation.parcel_id,
       'CANCELLED',
       min(cancellation.requested_at)
  FROM parcel_shipment.parcel_cancellation AS cancellation
 WHERE cancellation.kind = 'PARCEL_CANCELLED'
   AND NOT EXISTS (
       SELECT 1 FROM parcel_shipment.cancellation_order_conflict_decision AS decision
        WHERE decision.tenant_id = cancellation.tenant_id
          AND decision.parcel_id = cancellation.parcel_id
          AND decision.cancellation_id = cancellation.cancellation_id
          AND decision.decision_kind = 'CANCELLATION_NOT_UPHELD')
   AND NOT EXISTS (
       SELECT 1 FROM parcel_shipment.final_outcome AS final
        WHERE final.tenant_id = cancellation.tenant_id
          AND final.parcel_id = cancellation.parcel_id
          AND final.is_current)
 GROUP BY cancellation.tenant_id, cancellation.parcel_id;
