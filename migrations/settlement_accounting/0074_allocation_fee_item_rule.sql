-- 共享金额按本公司费用项目找分摊规则：一户一个费用项目登一版分摊规则，那一版选用哪套分法另在 allocation_form_choice。
-- 一车拉多票的干线、集运单元、订舱上的供应商成本，与按票计的客户费用，都按它们的费用项目到这里找规则，再分到各件包裹。
--
-- 挂在费用项目上而不是逐条来源：来源每天成百上千，逐条登记不可行；同一种钱该怎么摊（运费按重、操作费按件）是租户对这项
-- 费用的口径。同一格登不同版本算冲突、不覆盖；按单条来源登记的那本册照旧留着。不种任何租户的行。

CREATE TABLE settlement_accounting.allocation_fee_item_rule (
    tenant_id     text        NOT NULL,
    fee_item      text        NOT NULL,
    rule_version  text        NOT NULL,
    registered_at timestamptz NOT NULL,
    inserted_at   timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT allocation_fee_item_rule_pkey
        PRIMARY KEY (tenant_id, fee_item),
    CONSTRAINT allocation_fee_item_rule_not_blank
        CHECK (btrim(tenant_id) <> '' AND btrim(fee_item) <> '' AND btrim(rule_version) <> '')
);
