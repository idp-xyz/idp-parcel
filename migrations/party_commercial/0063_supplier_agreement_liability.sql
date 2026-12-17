-- 供应商协议的责任条款：向它提索赔的期限，与它按什么赔、赔多少。两张表各自一种索赔类型至多一行，claim_kind_ref 为空串即管
-- 全部类型（写法与 customer_service_rule_claim_compensation 同一条）。一版协议可以只写其中一张，也可以都不写——没写的，追偿时期限
-- 与金额由人定，系统不补默认。
--
-- 赔多少那张表与赔给客户的那张同列同约束：两边算的是同一道题，结算用同一套算法。

CREATE TABLE party_commercial.supplier_agreement_claim_limit (
    tenant_id      text     NOT NULL,
    object_kind    smallint NOT NULL,
    object_id      text     NOT NULL,
    version_label  text     NOT NULL,
    claim_kind_ref text     NOT NULL DEFAULT '',
    starts_from    text     NOT NULL,
    notice_days    integer  NOT NULL,
    claim_days     integer  NOT NULL,
    calendar_ref   text     NOT NULL,
    counts_when    text     NOT NULL,

    CONSTRAINT supplier_agreement_claim_limit_pkey
        PRIMARY KEY (tenant_id, object_kind, object_id, version_label, claim_kind_ref),
    CONSTRAINT supplier_agreement_claim_limit_agreement_fkey
        FOREIGN KEY (tenant_id, object_kind, object_id, version_label)
        REFERENCES party_commercial.supplier_agreement (tenant_id, object_kind, object_id, version_label)
        ON DELETE CASCADE,
    CONSTRAINT supplier_agreement_claim_limit_claim_kind
        CHECK (claim_kind_ref = '' OR btrim(claim_kind_ref) <> ''),
    CONSTRAINT supplier_agreement_claim_limit_closed
        CHECK (starts_from IN ('SERVICE', 'DELIVERY') AND counts_when IN ('SENT', 'DELIVERED', 'ACKNOWLEDGED')),
    -- 零天通知即没约定要先通知；通知不能比正式提出还晚。
    CONSTRAINT supplier_agreement_claim_limit_days
        CHECK (claim_days > 0 AND notice_days >= 0 AND notice_days <= claim_days),
    CONSTRAINT supplier_agreement_claim_limit_calendar_not_blank
        CHECK (btrim(calendar_ref) <> '')
);

CREATE TABLE party_commercial.supplier_agreement_claim_compensation (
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

    CONSTRAINT supplier_agreement_claim_compensation_pkey
        PRIMARY KEY (tenant_id, object_kind, object_id, version_label, claim_kind_ref),
    CONSTRAINT supplier_agreement_claim_compensation_agreement_fkey
        FOREIGN KEY (tenant_id, object_kind, object_id, version_label)
        REFERENCES party_commercial.supplier_agreement (tenant_id, object_kind, object_id, version_label)
        ON DELETE CASCADE,
    CONSTRAINT supplier_agreement_claim_compensation_claim_kind
        CHECK (claim_kind_ref = '' OR btrim(claim_kind_ref) <> ''),
    CONSTRAINT supplier_agreement_claim_compensation_basis_closed
        CHECK (basis IN ('DECLARED_VALUE', 'PROVEN_VALUE', 'NO_GOODS_VALUE')),
    CONSTRAINT supplier_agreement_claim_compensation_amounts
        CHECK (
            ratio_basis_points BETWEEN 0 AND 10000
            AND freight_refund_basis_points BETWEEN 0 AND 10000
            AND deductible_minor >= 0
            AND parcel_cap_minor >= 0
            AND kilogram_cap_minor >= 0
        ),
    CONSTRAINT supplier_agreement_claim_compensation_goods_shaped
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
