-- 可索赔范围与代提授权能改版：现行一份仍各占一行（键不变，读口不动），被换下来的那一版整份移进各自的历史表。
--
-- 此前两册登了就改不了（0011、0018 的键只有合同范围、只有客户账户）：合同后来加保一种类型、代提人离职，都没有入口。历史表留着是因为
-- 资格审核把规则版本串进依据（claim_item 的 screen_basis），一次`不予受理`要追得回它依据的那一版写了什么；直接覆盖就追不回了。
--
-- registered_at 可空：存量行没有记过登记时刻，如实留空，不拿迁移的时刻冒充。
ALTER TABLE visibility_exception.claim_contract_scope ADD COLUMN registered_at timestamptz;
ALTER TABLE visibility_exception.claim_authorization_catalogue ADD COLUMN registered_at timestamptz;

CREATE TABLE visibility_exception.claim_contract_scope_earlier (
    tenant_id          text        NOT NULL,
    contract_scope_ref text        NOT NULL,
    rule_version       text        NOT NULL,
    customer_ref       text        NOT NULL,
    approved_by        text        NOT NULL,
    covered_kinds      text[]      NOT NULL,
    registered_at      timestamptz,
    replaced_at        timestamptz NOT NULL,
    replaced_by        text        NOT NULL,

    CONSTRAINT claim_contract_scope_earlier_pkey PRIMARY KEY (tenant_id, contract_scope_ref, rule_version),
    CONSTRAINT claim_contract_scope_earlier_current_exists
        FOREIGN KEY (tenant_id, contract_scope_ref)
        REFERENCES visibility_exception.claim_contract_scope (tenant_id, contract_scope_ref)
        ON DELETE RESTRICT,
    CONSTRAINT claim_contract_scope_earlier_covers_something CHECK (cardinality(covered_kinds) > 0),
    CONSTRAINT claim_contract_scope_earlier_moves_on CHECK (replaced_by <> rule_version)
);

CREATE TABLE visibility_exception.claim_authorization_earlier (
    tenant_id     text        NOT NULL,
    customer_ref  text        NOT NULL,
    rule_version  text        NOT NULL,
    approved_by   text        NOT NULL,
    -- 空名单是「这个客户不许任何人代提」的决定，历史里照样是空数组。
    applicants    text[]      NOT NULL,
    registered_at timestamptz,
    replaced_at   timestamptz NOT NULL,
    replaced_by   text        NOT NULL,

    CONSTRAINT claim_authorization_earlier_pkey PRIMARY KEY (tenant_id, customer_ref, rule_version),
    CONSTRAINT claim_authorization_earlier_current_exists
        FOREIGN KEY (tenant_id, customer_ref)
        REFERENCES visibility_exception.claim_authorization_catalogue (tenant_id, customer_ref)
        ON DELETE RESTRICT,
    CONSTRAINT claim_authorization_earlier_moves_on CHECK (replaced_by <> rule_version)
);
