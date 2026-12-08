-- 接单规则包可以不绑客户合同：没绑的是这个服务产品的默认，闭包在合同层零候选时回落到它。合同列由此可空；
-- 在场时仍不许是空白串——空白与缺席是两回事，只有 NULL 读作「产品默认」。

ALTER TABLE party_commercial.acceptance_rule_package
    ALTER COLUMN contract_id DROP NOT NULL;

ALTER TABLE party_commercial.acceptance_rule_package
    DROP CONSTRAINT acceptance_rule_package_not_blank;

ALTER TABLE party_commercial.acceptance_rule_package
    ADD CONSTRAINT acceptance_rule_package_not_blank
        CHECK (
            btrim(tenant_id) <> ''
            AND btrim(object_id) <> ''
            AND btrim(version_label) <> ''
            AND btrim(service_product_id) <> ''
            AND (contract_id IS NULL OR btrim(contract_id) <> '')
            AND btrim(legal_entity_ref) <> ''
            AND btrim(scope_ref) <> ''
        );
