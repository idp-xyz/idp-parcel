-- 自动关段规则：租户预先作出的关段决定——段上的货全部离段、又有多久没有新的进段与离段登记，就不再接受新对象。「不再接受新对象」
-- 是一个决定，状态推不出来；租户没登记过，就仍由运营逐段关。本迁移不种任何行，产品不给默认时长。
--
-- 一版一行，只追加，最近一版生效；quiet_hours 空即这一版是停用。版次由系统接着上一版往下编，不由登记方指名。
CREATE TABLE transport_fulfillment.segment_auto_closure_rule (
    tenant_id     text        NOT NULL,
    version       integer     NOT NULL,
    quiet_hours   integer,
    registered_by text        NOT NULL,
    recorded_at   timestamptz NOT NULL,

    CONSTRAINT segment_auto_closure_rule_pkey
        PRIMARY KEY (tenant_id, version),

    CONSTRAINT segment_auto_closure_rule_not_blank
        CHECK (btrim(tenant_id) <> '' AND btrim(registered_by) <> ''),

    CONSTRAINT segment_auto_closure_rule_version_positive
        CHECK (version >= 1),

    CONSTRAINT segment_auto_closure_rule_quiet_hours_bounded
        CHECK (quiet_hours IS NULL OR quiet_hours BETWEEN 1 AND 8760)
);

-- 按哪一版规则关的。人关的段记操作者，系统按规则关的段记版次，两样不会同在。
ALTER TABLE transport_fulfillment.actual_fulfillment_segment
    ADD COLUMN closed_by_rule integer,
    ADD CONSTRAINT actual_fulfillment_segment_closed_by_rule_fkey
        FOREIGN KEY (tenant_id, closed_by_rule)
        REFERENCES transport_fulfillment.segment_auto_closure_rule (tenant_id, version),
    ADD CONSTRAINT actual_fulfillment_segment_closed_by_rule_only_when_closed
        CHECK (closed_by_rule IS NULL OR (closed AND closed_by IS NULL));

-- 离段是哪一刻登记的。离段时刻是业务时刻，可以是几天前；补录的人正在一件一件登，按业务时刻算「离段满多久」会在登完之前就把段关上。
-- 本列之前登记的离段没有这一格，按进段的登记时刻与离段时刻算。
ALTER TABLE transport_fulfillment.fulfillment_participation
    ADD COLUMN end_recorded_at timestamptz,
    ADD CONSTRAINT fulfillment_participation_end_recorded_only_when_ended
        CHECK (end_recorded_at IS NULL OR ended_at IS NOT NULL);

-- 派发进程每一拍找还没关的段：关掉的段只增不减，不该每拍都扫过去。
CREATE INDEX actual_fulfillment_segment_not_closed
    ON transport_fulfillment.actual_fulfillment_segment (tenant_id, segment_ref)
    WHERE NOT closed;
