-- 停滞清单（GET /stalled-transport-objects）按「货还在承运商手里」起查：先取没离场的参与，再逐件找它最近的承运商轨迹与派送任务。
-- 三个方向原来都没有索引，清单每打开一次就要扫全表。

CREATE INDEX fulfillment_participation_present_by_entered
    ON transport_fulfillment.fulfillment_participation (tenant_id, entered_at, object_ref)
    WHERE ended_at IS NULL AND NOT voided;

CREATE INDEX external_carrier_tracking_fact_by_object
    ON transport_fulfillment.external_carrier_tracking_fact (tenant_id, object_ref, occurred_at DESC);

CREATE INDEX dispatch_task_object_by_object
    ON transport_fulfillment.dispatch_task_object (tenant_id, object_ref, task_ref);
