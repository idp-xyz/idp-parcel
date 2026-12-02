-- 渠道端点登记册（domain.LabelChannelEndpoint）：一个渠道账号对到的连接器配置——走哪家适配器、去哪个地址、凭据在运行
-- 环境里叫什么、等多久、这家渠道要的其余固定取值。它是 ADR-0090 决定五里那个「配置」：没登之前连接器对这个账号一律答
-- 出向未配置。只增修订：同一账号再登一条即新修订，旧的留着，读口取最新一条。凭据只记变量名，值不进库。

CREATE TABLE parcel_shipment.label_channel_endpoint (
    tenant_id       text        NOT NULL,
    channel_account text        NOT NULL,
    revision        bigint      NOT NULL,
    channel_kind    text        NOT NULL,
    endpoint        text        NOT NULL,
    credential_var  text        NOT NULL,
    timeout_ms      bigint      NOT NULL,
    settings        jsonb       NOT NULL,
    registered_at   timestamptz NOT NULL,
    registered_by   text        NOT NULL,
    PRIMARY KEY (tenant_id, channel_account, revision),
    CONSTRAINT label_channel_endpoint_filled
        CHECK (btrim(tenant_id) <> '' AND btrim(channel_account) <> '' AND btrim(channel_kind) <> ''
               AND btrim(endpoint) <> '' AND btrim(credential_var) <> '' AND btrim(registered_by) <> ''
               AND revision > 0 AND timeout_ms > 0)
);
