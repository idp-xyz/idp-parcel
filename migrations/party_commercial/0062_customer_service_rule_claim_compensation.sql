-- 客户服务规则正文的第三项：认定责任之后按什么赔、赔多少。一种索赔类型至多一行，claim_kind_ref 为空串即管全部类型（写法
-- 与 customer_service_rule_claim_deadline 同一条）。
--
-- 这里只有怎么算，没有任何一笔赔付金额：金额由 settlement-accounting 按这一行算出并核定。没登过这一项的规则版本在这张表里
-- 没有行，核定时如实答「这份规则没写赔付」，不补默认。

CREATE TABLE party_commercial.customer_service_rule_claim_compensation (
    tenant_id                   text     NOT NULL,
    object_kind                 smallint NOT NULL,
    object_id                   text     NOT NULL,
    version_label               text     NOT NULL,
    claim_kind_ref              text     NOT NULL DEFAULT '',
    basis                       text     NOT NULL,
    ratio_basis_points          integer  NOT NULL,
    currency                    text,
    deductible_minor            bigint   NOT NULL,
    parcel_cap_minor            bigint   NOT NULL,
    kilogram_cap_minor          bigint   NOT NULL,
    freight_refund_basis_points integer  NOT NULL,

    CONSTRAINT customer_service_rule_claim_compensation_pkey
        PRIMARY KEY (tenant_id, object_kind, object_id, version_label, claim_kind_ref),

    CONSTRAINT customer_service_rule_claim_compensation_rule_fkey
        FOREIGN KEY (tenant_id, object_kind, object_id, version_label)
        REFERENCES party_commercial.customer_service_rule
            (tenant_id, object_kind, object_id, version_label)
        ON DELETE CASCADE,

    CONSTRAINT customer_service_rule_claim_compensation_claim_kind
        CHECK (claim_kind_ref = '' OR btrim(claim_kind_ref) <> ''),

    CONSTRAINT customer_service_rule_claim_compensation_basis_closed
        CHECK (basis IN ('DECLARED_VALUE', 'PROVEN_VALUE', 'NO_GOODS_VALUE')),

    CONSTRAINT customer_service_rule_claim_compensation_amounts
        CHECK (
            ratio_basis_points BETWEEN 0 AND 10000
            AND freight_refund_basis_points BETWEEN 0 AND 10000
            AND deductible_minor >= 0
            AND parcel_cap_minor >= 0
            AND kilogram_cap_minor >= 0
        ),

    -- 不赔货值的行没有货值条款；赔货值的行必须有比例，金额与币种同在或同缺。
    CONSTRAINT customer_service_rule_claim_compensation_goods_shaped
        CHECK (
            (basis = 'NO_GOODS_VALUE'
             AND ratio_basis_points = 0 AND currency IS NULL
             AND deductible_minor = 0 AND parcel_cap_minor = 0 AND kilogram_cap_minor = 0)
            OR (basis <> 'NO_GOODS_VALUE'
                AND ratio_basis_points > 0
                AND (currency IS NOT NULL)
                    = (deductible_minor > 0 OR parcel_cap_minor > 0 OR kilogram_cap_minor > 0)
                AND (currency IS NULL OR btrim(currency) <> ''))
        )
);
