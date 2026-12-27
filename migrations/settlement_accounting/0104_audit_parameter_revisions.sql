-- 审核授权与越权升级上限改成按版次追加：换审核人、调上限都追加一版，读的人取最新一版；早先的版次留着，已形成的审核决定各自
-- 记着当时审的人。照着哪一版来改由写入方比对，这里只保证同一版次不重。
--
-- 审核授权另带超过升级上限以后由谁批：没定就空着，超过上限的那几行谁都通过不了。

ALTER TABLE settlement_accounting.supplier_audit_authority
    ADD COLUMN revision               integer NOT NULL DEFAULT 1,
    ADD COLUMN escalation_approver_id text;
ALTER TABLE settlement_accounting.supplier_audit_authority
    ALTER COLUMN revision DROP DEFAULT,
    DROP CONSTRAINT supplier_audit_authority_pkey,
    ADD CONSTRAINT supplier_audit_authority_pkey PRIMARY KEY (tenant_id, supplier_id, legal_entity_id, revision),
    ADD CONSTRAINT supplier_audit_authority_revision_positive CHECK (revision >= 1),
    ADD CONSTRAINT supplier_audit_authority_approver_apart
        CHECK (escalation_approver_id IS NULL OR (btrim(escalation_approver_id) <> '' AND escalation_approver_id <> auditor_id));

ALTER TABLE settlement_accounting.audit_escalation_ceiling
    ADD COLUMN revision integer NOT NULL DEFAULT 1;
ALTER TABLE settlement_accounting.audit_escalation_ceiling
    ALTER COLUMN revision DROP DEFAULT,
    DROP CONSTRAINT audit_escalation_ceiling_pkey,
    ADD CONSTRAINT audit_escalation_ceiling_pkey PRIMARY KEY (tenant_id, supplier_id, legal_entity_id, currency, revision),
    ADD CONSTRAINT audit_escalation_ceiling_revision_positive CHECK (revision >= 1);

CREATE VIEW settlement_accounting.supplier_audit_authority_current AS
SELECT DISTINCT ON (tenant_id, supplier_id, legal_entity_id)
       tenant_id, supplier_id, legal_entity_id, revision, auditor_id, escalation_approver_id, registered_at
  FROM settlement_accounting.supplier_audit_authority
 ORDER BY tenant_id, supplier_id, legal_entity_id, revision DESC;

CREATE VIEW settlement_accounting.audit_escalation_ceiling_current AS
SELECT DISTINCT ON (tenant_id, supplier_id, legal_entity_id, currency)
       tenant_id, supplier_id, legal_entity_id, currency, revision, ceiling_minor, registered_at, inserted_at
  FROM settlement_accounting.audit_escalation_ceiling
 ORDER BY tenant_id, supplier_id, legal_entity_id, currency, revision DESC;
