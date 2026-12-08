-- 人工登记的交接、派送结果与有效交付留痕（dox/decisions.md「产品形态」）。
--
-- 运输全部外包的租户没有场外作业设备：货交给承运方、承运方派送签收，凭的是交接单与签收单，操作员照着录进来。事实本体
-- 与设备报来的落在同一张表、走同一套规则；这三本册只记「这一条是谁照着哪份原件录的」。设备报来的没有这一条。一条事实
-- 至多一条，与事实同一事务落。

CREATE TABLE transport_fulfillment.transport_handover_manual_entry (
    tenant_id        text        NOT NULL,
    object_ref       text        NOT NULL,
    scope_ref        text        NOT NULL,
    handover_version text        NOT NULL,
    entered_by       text        NOT NULL,
    original_ref     text        NOT NULL,
    entered_at       timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, object_ref, scope_ref, handover_version),
    CONSTRAINT transport_handover_manual_entry_filled
        CHECK (btrim(tenant_id) <> '' AND btrim(object_ref) <> '' AND btrim(scope_ref) <> '' AND btrim(handover_version) <> ''
               AND btrim(entered_by) <> '' AND btrim(original_ref) <> '')
);

CREATE TABLE transport_fulfillment.delivery_attempt_manual_entry (
    tenant_id    text        NOT NULL,
    attempt_ref  text        NOT NULL,
    entered_by   text        NOT NULL,
    original_ref text        NOT NULL,
    entered_at   timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, attempt_ref),
    CONSTRAINT delivery_attempt_manual_entry_filled
        CHECK (btrim(tenant_id) <> '' AND btrim(attempt_ref) <> '' AND btrim(entered_by) <> '' AND btrim(original_ref) <> '')
);

CREATE TABLE transport_fulfillment.effective_delivery_manual_entry (
    tenant_id        text        NOT NULL,
    object_ref       text        NOT NULL,
    attempt_ref      text        NOT NULL,
    delivery_version text        NOT NULL,
    entered_by       text        NOT NULL,
    original_ref     text        NOT NULL,
    entered_at       timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, object_ref, attempt_ref, delivery_version),
    CONSTRAINT effective_delivery_manual_entry_filled
        CHECK (btrim(tenant_id) <> '' AND btrim(object_ref) <> '' AND btrim(attempt_ref) <> '' AND btrim(delivery_version) <> ''
               AND btrim(entered_by) <> '' AND btrim(original_ref) <> '')
);
