-- 渠道择优取数登记（domain.ChannelSelectionSourcing）：一个商业范围下面单渠道择优要用的租户取值——客户对渠道有没有约束、
-- 各候选的成本在哪个采购计价范围里比、被授权人是哪个参与方，以及每个候选走哪条账号使用授权、按哪一版供应商协议、用哪
-- 一版采购价卡出价。只记引用，内容在各自的登记册上。只增修订：同一范围再登一条即新修订，读口取最新一条；没登的范围，
-- 择优答未配置。

CREATE TABLE parcel_shipment.channel_selection_sourcing (
    tenant_id        text        NOT NULL,
    scope_ref        text        NOT NULL,
    revision         bigint      NOT NULL,
    constraint_kind  text        NOT NULL,
    allowed_channels jsonb       NOT NULL,
    pricing_scope    text        NOT NULL,
    grantee          text        NOT NULL,
    candidates       jsonb       NOT NULL,
    registered_at    timestamptz NOT NULL,
    registered_by    text        NOT NULL,
    PRIMARY KEY (tenant_id, scope_ref, revision),
    CONSTRAINT channel_selection_sourcing_filled
        CHECK (btrim(tenant_id) <> '' AND btrim(scope_ref) <> '' AND btrim(pricing_scope) <> '' AND btrim(grantee) <> ''
               AND btrim(registered_by) <> '' AND revision > 0
               AND jsonb_typeof(allowed_channels) = 'array' AND jsonb_typeof(candidates) = 'array'),
    -- 封闭集与领域 ChannelConstraintKind 同笔改。限定时至少点名一个渠道，无约束时不点名。
    CONSTRAINT channel_selection_sourcing_constraint
        CHECK ((constraint_kind = 'UNCONSTRAINED' AND jsonb_array_length(allowed_channels) = 0)
            OR (constraint_kind = 'CONSTRAINED' AND jsonb_array_length(allowed_channels) > 0))
);

-- 渠道并列裁决（domain.ChannelTieRuling）：一次择优在最低价上并列时，授权的人点名并列中的一条。挂在那条结论为并列的
-- 择优决定上，一条决定至多一条裁决；不改决定本身。

CREATE TABLE parcel_shipment.channel_tie_ruling (
    tenant_id   text        NOT NULL,
    decision_id text        NOT NULL,
    candidate   text        NOT NULL,
    basis       text        NOT NULL,
    ruled_by    text        NOT NULL,
    ruled_at    timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, decision_id),
    CONSTRAINT channel_tie_ruling_decision
        FOREIGN KEY (tenant_id, decision_id) REFERENCES parcel_shipment.channel_selection_decision (tenant_id, decision_id),
    CONSTRAINT channel_tie_ruling_filled
        CHECK (btrim(tenant_id) <> '' AND btrim(decision_id) <> '' AND btrim(candidate) <> '' AND btrim(basis) <> ''
               AND btrim(ruled_by) <> '')
);
