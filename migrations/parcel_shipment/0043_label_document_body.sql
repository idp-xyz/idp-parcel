-- 面单文件本体（ADR-0092 决定二说的那个「尚不存在的文件组件」）。
--
-- 聚合上的载荷记录只存摘要与定位符；本体落在这里，按（租户，摘要）唯一——同一份字节只占一份，重打、换单各自的
-- 记录可以指向同一个本体。渠道连接器交来的本体来历两格为空；操作员从渠道门户下载后上传的记录入人与原件。
-- 与载荷记录同一事务落：只落本体是一份没人指着的文件，只落记录是一个指向空处的定位符。

CREATE TABLE parcel_shipment.label_document_body (
    tenant_id    text        NOT NULL,
    digest       text        NOT NULL,
    format       text        NOT NULL,
    media_type   text        NOT NULL,
    body         bytea       NOT NULL,
    entered_by   text,
    original_ref text,
    stored_at    timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, digest),
    CONSTRAINT label_document_body_filled
        CHECK (btrim(tenant_id) <> '' AND btrim(digest) <> '' AND btrim(format) <> ''
               AND btrim(media_type) <> '' AND octet_length(body) > 0),
    CONSTRAINT label_document_body_provenance_pair
        CHECK ((entered_by IS NULL) = (original_ref IS NULL))
);
