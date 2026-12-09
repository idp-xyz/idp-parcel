-- 资金映射、核销与核销撤销的操作证据：这三步开了管理台的运营决定口之后，财务照银行回单在页面上做，各记下由谁提交（操作者渠道上是
-- `OPERATOR/<发行方>#<sub>`）。核销与撤销分两列：撤的常常不是核的那一位。
--
-- 只作审计，判据同 0050、0052 那几列：不进 content_digest，不进重放比对，也不进任何门——同一份由另一位操作者重放答已存在，留下的仍是
-- 首次那一位。可空：离线命令与存量行一律 NULL，读作「这一份不记提交方」。
ALTER TABLE settlement_accounting.funds_mapping
    ADD COLUMN operation_evidence text,
    ADD CONSTRAINT funds_mapping_operation_evidence_not_blank
        CHECK (operation_evidence IS NULL OR btrim(operation_evidence) <> '');

ALTER TABLE settlement_accounting.settlement_application
    ADD COLUMN operation_evidence text,
    ADD COLUMN reversal_evidence text,
    ADD CONSTRAINT settlement_application_operation_evidence_not_blank
        CHECK (operation_evidence IS NULL OR btrim(operation_evidence) <> ''),
    -- 没有撤销就没有撤销人；等号碰上 NULL 给 NULL，先 IS NULL。
    ADD CONSTRAINT settlement_application_reversal_evidence_follows_reversal
        CHECK (reversal_evidence IS NULL OR (btrim(reversal_evidence) <> '' AND reversed_at IS NOT NULL));
