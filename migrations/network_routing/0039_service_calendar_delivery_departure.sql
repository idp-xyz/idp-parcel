-- 服务日历的派送出车时刻：交付节点日历上的一格，按节点业务时区的当日分钟计（0–1439），与截单同一写法。
-- 登了，交付段从备好之后最近的一次出车起算，备好不晚于当天出车就当天派，晚了排次日；没登，交付段照旧从离开
-- 交付节点起算。可空，空是没登记这一格；不写默认时刻，也不种租户行。只有带派送时长的节点日历读它。

ALTER TABLE network_routing.service_calendar_version
    ADD COLUMN delivery_departure_local_minute integer;

ALTER TABLE network_routing.service_calendar_version
    ADD CONSTRAINT service_calendar_version_delivery_departure
        CHECK (delivery_departure_local_minute IS NULL
               OR (delivery_departure_local_minute >= 0 AND delivery_departure_local_minute <= 1439));
