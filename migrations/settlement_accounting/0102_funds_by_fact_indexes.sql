-- 收付款册按每笔钱取它的映射与核销，两张表只有主键时每一笔都要扫全租户。
CREATE INDEX funds_mapping_by_fact
    ON settlement_accounting.funds_mapping (tenant_id, fact_id);
CREATE INDEX settlement_application_by_fact
    ON settlement_accounting.settlement_application (tenant_id, fact_id);
