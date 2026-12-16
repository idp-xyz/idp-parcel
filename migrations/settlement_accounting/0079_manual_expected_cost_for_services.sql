-- 人工登记的预期成本原先只收承运商事后调整，一笔指着一件包裹。仓储、清关代办、操作这类不跟着运输走的服务费同样没有评价可依：
-- 没有预期成本，供应商账单上那几行就没有可匹配的，审不出应付。本迁移让同一本册收下它们：
--   - kind 加两种：CUSTOMS_FEE（某一批的报关费，协议算不出时手登）与 SERVICE_FEE（按协议结算的服务费）；
--   - 一笔可以落在几件包裹上（按费用项目的分法分到件）、一个报关批次上（成员登记时抄下），或不落在包裹上（整月仓租，只供对账单，
--     不进按件毛利）；
--   - incurred_at 是服务发生的时刻，折本位币按它取汇率；承运商调整没有这一格，照旧按登记时刻。
ALTER TABLE settlement_accounting.supplier_cost_adjustment
    ADD COLUMN parcel_ids      text[] NOT NULL DEFAULT '{}',
    ADD COLUMN declaration_ref text,
    ADD COLUMN incurred_at     timestamptz;

UPDATE settlement_accounting.supplier_cost_adjustment SET parcel_ids = ARRAY[parcel_id];

ALTER TABLE settlement_accounting.supplier_cost_adjustment
    DROP CONSTRAINT supplier_cost_adjustment_filled,
    DROP CONSTRAINT supplier_cost_adjustment_kind_closed;

DROP INDEX settlement_accounting.supplier_cost_adjustment_by_parcel;

ALTER TABLE settlement_accounting.supplier_cost_adjustment
    DROP COLUMN parcel_id,
    ADD CONSTRAINT supplier_cost_adjustment_filled
        CHECK (btrim(tenant_id) <> '' AND version LIKE 'ADJ/_%' AND btrim(supplier_ref) <> ''
               AND btrim(fee_item) <> '' AND btrim(basis) <> '' AND btrim(currency) <> '' AND amount_minor > 0
               AND btrim(original) <> '' AND btrim(entered_by) <> ''
               AND array_position(parcel_ids, NULL) IS NULL AND NOT ('' = ANY (parcel_ids))
               AND (declaration_ref IS NULL OR btrim(declaration_ref) <> '')),
    -- 封闭集与领域 SupplierCostAdjustmentKind 同笔改。
    ADD CONSTRAINT supplier_cost_adjustment_kind_closed
        CHECK (kind IN ('MEASUREMENT_CORRECTION', 'SURCHARGE', 'CUSTOMS_FEE', 'SERVICE_FEE')),
    -- 每一种各落在哪里：承运商调整恰一件包裹；报关费必指一个报关批次；服务费指包裹、指批次或都不指，但必有发生时刻。
    ADD CONSTRAINT supplier_cost_adjustment_scope_by_kind
        CHECK (CASE
            WHEN kind IN ('MEASUREMENT_CORRECTION', 'SURCHARGE')
                THEN cardinality(parcel_ids) = 1 AND declaration_ref IS NULL AND incurred_at IS NULL
            WHEN kind = 'CUSTOMS_FEE'
                THEN cardinality(parcel_ids) >= 1 AND declaration_ref IS NOT NULL AND incurred_at IS NOT NULL
            ELSE incurred_at IS NOT NULL AND (declaration_ref IS NULL OR cardinality(parcel_ids) >= 1)
        END);

CREATE INDEX supplier_cost_adjustment_by_parcels
    ON settlement_accounting.supplier_cost_adjustment USING GIN (parcel_ids);

-- 一个报关批次只有一笔没撤下的报关费：两笔都进成本，同一件事减两次。
CREATE UNIQUE INDEX supplier_cost_adjustment_one_customs_fee
    ON settlement_accounting.supplier_cost_adjustment (tenant_id, declaration_ref)
    WHERE kind = 'CUSTOMS_FEE' AND withdrawn_at IS NULL;

CREATE INDEX supplier_cost_adjustment_by_declaration
    ON settlement_accounting.supplier_cost_adjustment (tenant_id, declaration_ref)
    WHERE declaration_ref IS NOT NULL;
