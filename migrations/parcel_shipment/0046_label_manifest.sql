-- 渠道交接清单（domain.LabelManifest）：把一批已买到、没作废、同一渠道账号的面单汇成一张交给渠道服务方，换回清单号与
-- 清单文件（USPS 叫 SCAN form）。它不是交接事实：承运方收没收由 transport-fulfillment 判。
--
-- 清单一行，清单上的面单各一行。内容在建立时固定，之后只有状态与定局那几格会变；定局只落一次。清单文件的本体在
-- label_document_body，这里只记摘要与格式。

CREATE TABLE parcel_shipment.label_manifest (
    tenant_id          text        NOT NULL,
    manifest_id        text        NOT NULL,
    channel_account    text        NOT NULL,
    service_provider   text        NOT NULL,
    handover_date      date        NOT NULL,
    entry_postal_code  text        NOT NULL,
    origin_street      text        NOT NULL,
    origin_city        text        NOT NULL,
    origin_region      text        NOT NULL,
    origin_postal_code text        NOT NULL,
    state              text        NOT NULL,
    established_at     timestamptz NOT NULL,
    submitted_at       timestamptz,
    channel_reference  text,
    rejection_reason   text,
    document_digest    text,
    document_format    text,
    entered_by         text,
    original           text,
    settled_at         timestamptz,
    PRIMARY KEY (tenant_id, manifest_id),
    CONSTRAINT label_manifest_filled
        CHECK (btrim(tenant_id) <> '' AND btrim(manifest_id) <> '' AND btrim(channel_account) <> ''
               AND btrim(service_provider) <> '' AND btrim(entry_postal_code) <> ''
               AND btrim(origin_street) <> '' AND btrim(origin_city) <> '' AND btrim(origin_postal_code) <> ''),
    -- 封闭集与领域 LabelManifestState 同笔改。
    CONSTRAINT label_manifest_state_closed
        CHECK (state IN ('ESTABLISHED', 'SUBMITTED_TO_CHANNEL', 'RESULT_UNCERTAIN', 'ACCEPTED', 'REJECTED')),
    CONSTRAINT label_manifest_settlement_matches_state
        CHECK ((state = 'ACCEPTED' AND channel_reference IS NOT NULL AND settled_at IS NOT NULL AND rejection_reason IS NULL)
               OR (state = 'REJECTED' AND rejection_reason IS NOT NULL AND settled_at IS NOT NULL AND channel_reference IS NULL)
               OR (state NOT IN ('ACCEPTED', 'REJECTED') AND channel_reference IS NULL AND rejection_reason IS NULL AND settled_at IS NULL)),
    CONSTRAINT label_manifest_document_whole
        CHECK ((document_digest IS NULL) = (document_format IS NULL)),
    CONSTRAINT label_manifest_entry_trail_whole
        CHECK ((entered_by IS NULL) = (original IS NULL))
);

CREATE INDEX label_manifest_by_established
    ON parcel_shipment.label_manifest (tenant_id, established_at DESC);

CREATE TABLE parcel_shipment.label_manifest_entry (
    tenant_id          text    NOT NULL,
    manifest_id        text    NOT NULL,
    position           integer NOT NULL,
    transaction_id     text    NOT NULL,
    parcel             text    NOT NULL,
    channel_identifier text    NOT NULL,
    PRIMARY KEY (tenant_id, manifest_id, position),
    CONSTRAINT label_manifest_entry_of_a_manifest
        FOREIGN KEY (tenant_id, manifest_id) REFERENCES parcel_shipment.label_manifest (tenant_id, manifest_id),
    CONSTRAINT label_manifest_entry_listed_once
        UNIQUE (tenant_id, manifest_id, transaction_id, parcel),
    CONSTRAINT label_manifest_entry_filled
        CHECK (position >= 0 AND btrim(transaction_id) <> '' AND btrim(parcel) <> '' AND btrim(channel_identifier) <> '')
);

-- 建立一张清单时按（租户，面单交易，包裹）查这张面单是不是已经列在别的清单上。
CREATE INDEX label_manifest_entry_by_label
    ON parcel_shipment.label_manifest_entry (tenant_id, transaction_id, parcel);
