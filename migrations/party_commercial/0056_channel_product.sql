-- 渠道产品登记册：渠道服务方提供的一项可采购服务，映射、账号使用授权与渠道择优取数引用的那一串标识在这里有正文。
--
-- 键=租户+渠道产品标识+修订，修订从 1 起连续递增；改名、换服务方或停用都形成新修订行，绝不 UPDATE（ADR-0031 登记面
-- 纪律，同 0016）。停用是带结束时刻的修订，所以不存状态列。
--
-- provider_party_id 是渠道服务方：卖这项服务、开面单与账单的那一方。carrier_party_id 是标称承运商，可缺，只供人看与
-- 筛选；它不是实际承运商的证据，实际承运商由运输履约凭证据判断。两列都只是参与方标识引用，册间不设外键——悬空引用由
-- 写入用例把门（同 0016 的裁决）。
--
-- 映射与账号使用授权的新登记要求它们指着的渠道产品在这里在册，0016 与 0018 里已登的行不追溯。

CREATE TABLE party_commercial.channel_product_registration (
    tenant_id           text        NOT NULL,
    channel_product_id  text        NOT NULL,
    revision            integer     NOT NULL,

    name                text        NOT NULL,
    provider_party_id   text        NOT NULL,
    carrier_party_id    text,
    basis_ref           text        NOT NULL,
    effective_starts_at timestamptz NOT NULL,
    effective_ends_at   timestamptz,
    content_digest      text        NOT NULL,
    snapshot            jsonb       NOT NULL,
    recorded_at         timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT channel_product_registration_pkey
        PRIMARY KEY (tenant_id, channel_product_id, revision),

    CONSTRAINT channel_product_registration_not_blank
        CHECK (
            btrim(tenant_id) <> ''
            AND btrim(channel_product_id) <> ''
            AND btrim(name) <> ''
            AND btrim(provider_party_id) <> ''
            AND (carrier_party_id IS NULL OR btrim(carrier_party_id) <> '')
            AND btrim(basis_ref) <> ''
            AND btrim(content_digest) <> ''
        ),

    CONSTRAINT channel_product_registration_revision_positive
        CHECK (revision >= 1),

    CONSTRAINT channel_product_registration_interval_coherent
        CHECK (effective_ends_at IS NULL OR effective_ends_at > effective_starts_at),

    CONSTRAINT channel_product_registration_snapshot_object
        CHECK (jsonb_typeof(snapshot) = 'object')
);

-- 目录按（租户+登记时间倒序）上列；最新修订经主键即可定位。
CREATE INDEX channel_product_registration_by_tenant
    ON party_commercial.channel_product_registration
        (tenant_id, recorded_at DESC);
