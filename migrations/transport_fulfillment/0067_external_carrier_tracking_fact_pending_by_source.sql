-- 「哪些轨迹源有待判断的事实、各几条、最早一条何时收到」这一问（GET /transport-fulfillment-pending-effective-time-sources）
-- 只看待判断的行。事实册按事件计量，待判断的是其中很小的一部分：部分索引让这一问不必扫整册。被回指的旧版也可能是待判断，
-- 仍由读面的「没有任何行回指它」筛掉。

CREATE INDEX external_carrier_tracking_fact_pending_by_source
    ON transport_fulfillment.external_carrier_tracking_fact (tenant_id, source_ref, received_at)
    WHERE effective_basis = 'PENDING';
