-- 运单代录留痕（dox/decisions.md「运单代录」）：运营替客户提交运单、撤回运单、取消包裹时，记下是谁代录的、凭的是客户的
-- 哪一份指令原件。命令本身的结果在各自的册上（委托、撤回决定、取消决定），这里只记「谁、凭什么」这两格。
--
-- 键是（租户，命令种类，代录请求键，包裹）：提交与撤回不指包裹，那一格是空串。同一把键重放不再写第二行——先落的那一行
-- 就是这次代录的留痕，重放时换一份原件不改它。

CREATE TABLE parcel_shipment.on_behalf_record (
    tenant_id           text        NOT NULL,
    command_kind        text        NOT NULL,
    request_key         text        NOT NULL,
    parcel_id           text        NOT NULL DEFAULT '',
    shipment_request_id text        NOT NULL,
    customer_account_id text        NOT NULL,
    recorded_by         text        NOT NULL,
    original            text        NOT NULL,
    recorded_at         timestamptz NOT NULL,

    CONSTRAINT on_behalf_record_pkey PRIMARY KEY (tenant_id, command_kind, request_key, parcel_id),
    CONSTRAINT on_behalf_record_kind_closed
        CHECK (command_kind IN ('SUBMISSION', 'WITHDRAWAL', 'PARCEL_CANCELLATION')),
    CONSTRAINT on_behalf_record_not_blank
        CHECK (
            btrim(tenant_id) <> ''
            AND btrim(request_key) <> ''
            AND btrim(shipment_request_id) <> ''
            AND btrim(customer_account_id) <> ''
            AND btrim(recorded_by) <> ''
            AND btrim(original) <> ''
        ),
    -- 只有取消指包裹。
    CONSTRAINT on_behalf_record_parcel_shape
        CHECK ((command_kind = 'PARCEL_CANCELLATION') = (btrim(parcel_id) <> ''))
);

CREATE INDEX on_behalf_record_by_request
    ON parcel_shipment.on_behalf_record (tenant_id, shipment_request_id, recorded_at);
