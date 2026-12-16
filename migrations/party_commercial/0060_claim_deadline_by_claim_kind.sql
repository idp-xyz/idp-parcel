-- 首次索赔期限可以按索赔类型各登一条。丢件没有签收，跟着别的类型从签收起算就永远算不出截止日，所以它要能有自己的
-- 起算事件与天数。claim_kind_ref 为空串即管全部类型——主键列不能是 NULL，而「管全部」又要与点名某一种的行并存、
-- 各自至多一行；已有的行都是管全部的那一种。
--
-- 只有首次索赔期限分类型：资料补充与结论复核从索赔自己的进程起算，不随类型变（domain.ClaimDeadlineRule）。

ALTER TABLE party_commercial.customer_service_rule_claim_deadline
    ADD COLUMN claim_kind_ref text NOT NULL DEFAULT '';

ALTER TABLE party_commercial.customer_service_rule_claim_deadline
    DROP CONSTRAINT customer_service_rule_claim_deadline_pkey;

ALTER TABLE party_commercial.customer_service_rule_claim_deadline
    ADD CONSTRAINT customer_service_rule_claim_deadline_pkey
        PRIMARY KEY (tenant_id, object_kind, object_id, version_label, deadline_kind, claim_kind_ref);

ALTER TABLE party_commercial.customer_service_rule_claim_deadline
    ADD CONSTRAINT customer_service_rule_claim_deadline_claim_kind
        CHECK (
            claim_kind_ref = ''
            OR (btrim(claim_kind_ref) <> '' AND deadline_kind = 'FIRST_CLAIM')
        );
