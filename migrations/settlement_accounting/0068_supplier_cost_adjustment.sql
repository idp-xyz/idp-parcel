-- 承运商调整成本（domain.SupplierCostAdjustment）：承运商事后在账单上单方面加的钱——按实测改了计费依据、加了附加费——
-- 评价算不出来，由有权的人凭承运商的原件按件登成一份预期成本。账单行与审核应付按 version 引它，与评价形成的预期成本
-- （supplier_expected_cost.version）共用一个名字空间；这里的 version 一律带 ADJ/ 前缀，两张表不会撞。
--
-- 一笔一行。内容登下之后不改；登错了撤下（撤下那三格同来同缺），撤一次。

CREATE TABLE settlement_accounting.supplier_cost_adjustment (
    tenant_id         text        NOT NULL,
    version           text        NOT NULL,
    supplier_ref      text        NOT NULL,
    parcel_id         text        NOT NULL,
    fee_item          text        NOT NULL,
    kind              text        NOT NULL,
    basis             text        NOT NULL,
    currency          text        NOT NULL,
    amount_minor      bigint      NOT NULL,
    original          text        NOT NULL,
    entered_by        text        NOT NULL,
    registered_at     timestamptz NOT NULL,
    withdrawal_reason text,
    withdrawn_by      text,
    withdrawn_at      timestamptz,
    PRIMARY KEY (tenant_id, version),
    CONSTRAINT supplier_cost_adjustment_filled
        CHECK (btrim(tenant_id) <> '' AND version LIKE 'ADJ/_%' AND btrim(supplier_ref) <> '' AND btrim(parcel_id) <> ''
               AND btrim(fee_item) <> '' AND btrim(basis) <> '' AND btrim(currency) <> '' AND amount_minor > 0
               AND btrim(original) <> '' AND btrim(entered_by) <> ''),
    -- 封闭集与领域 SupplierCostAdjustmentKind 同笔改。
    CONSTRAINT supplier_cost_adjustment_kind_closed
        CHECK (kind IN ('MEASUREMENT_CORRECTION', 'SURCHARGE')),
    CONSTRAINT supplier_cost_adjustment_withdrawal_whole
        CHECK ((withdrawn_at IS NULL AND withdrawal_reason IS NULL AND withdrawn_by IS NULL)
               OR (withdrawn_at IS NOT NULL AND withdrawal_reason IS NOT NULL AND withdrawn_by IS NOT NULL))
);

-- 按件的直接成本选料按（租户，包裹）取它；查看口按包裹筛。
CREATE INDEX supplier_cost_adjustment_by_parcel
    ON settlement_accounting.supplier_cost_adjustment (tenant_id, parcel_id);

CREATE INDEX supplier_cost_adjustment_by_registered
    ON settlement_accounting.supplier_cost_adjustment (tenant_id, registered_at DESC);
