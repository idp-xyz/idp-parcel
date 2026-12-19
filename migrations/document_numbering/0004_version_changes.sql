-- 规则和时区只追加。撤回单独留痕，原版的生效时刻仍由原记录占用。
ALTER TABLE document_numbering.rule_version ADD COLUMN reason text NOT NULL DEFAULT '';
ALTER TABLE document_numbering.numbering_time_zone_version ADD COLUMN reason text NOT NULL DEFAULT '';

CREATE TABLE document_numbering.schedule_withdrawal (
    tenant_id text NOT NULL,
    -- 空串只代表公司时区。单据类型均为非空代码。
    type_code text NOT NULL,
    effective_from timestamptz NOT NULL,
    withdrawn_at timestamptz NOT NULL,
    withdrawn_by text NOT NULL,
    reason text NOT NULL,
    PRIMARY KEY (tenant_id, type_code, effective_from),
    CHECK (withdrawn_at < effective_from),
    CHECK (btrim(reason) <> '' AND btrim(withdrawn_by) <> '')
);
