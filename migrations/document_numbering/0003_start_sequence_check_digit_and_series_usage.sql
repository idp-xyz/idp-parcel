-- 规则版本多两格，另加号段用量册。
--
-- 起始流水与校验位算法记在规则版本上，与模板同为一版规则的内容：同一生效时刻再登，三格都相同才是重放。两格都给
-- 默认值，在册的旧版本读回来就是「从 1 数起、不带校验位」，与它们出号时的行为一致，不必回填。校验位算法只收
-- docnumber.CheckAlgorithm 那几个取值，库里再守一道。
--
-- 号段用量册按（租户，类型，号段，周期）一行，记两件事：这条号段这个周期的流水比平台序列多出的偏移，与上一次出的
-- 流水、号码和时刻。起始流水靠偏移实现而不去改平台的序列表——那张表的资产归平台库，本仓只经它的公开接口取值。
-- 号段是规则用到的部件取值拼成的键，规则不分号段时为空串；周期键不分周期时为空串，所以两列都不设非空白约束。
-- last_number 可空：被跳过的流水不记号，从升级前带过来的行也没有号。

ALTER TABLE document_numbering.rule_version
    ADD COLUMN start_sequence  bigint NOT NULL DEFAULT 1,
    ADD COLUMN check_algorithm text   NOT NULL DEFAULT 'NONE',
    ADD CONSTRAINT rule_version_start_sequence_in_range
        CHECK (start_sequence BETWEEN 1 AND 999999999999),
    ADD CONSTRAINT rule_version_check_algorithm_known
        CHECK (check_algorithm IN ('NONE', 'MOD10', 'LUHN', 'MOD11'));

CREATE TABLE document_numbering.series_usage (
    tenant_id       text        NOT NULL,
    type_code       text        NOT NULL,
    series          text        NOT NULL,
    period          text        NOT NULL,
    sequence_offset bigint      NOT NULL DEFAULT 0,
    last_sequence   bigint      NOT NULL,
    last_number     text,
    last_issued_at  timestamptz NOT NULL,

    CONSTRAINT series_usage_pkey
        PRIMARY KEY (tenant_id, type_code, series, period),

    CONSTRAINT series_usage_text_present
        CHECK (btrim(tenant_id) <> '' AND btrim(type_code) <> ''),

    CONSTRAINT series_usage_counts_forward
        CHECK (sequence_offset >= 0 AND last_sequence >= 1)
);

-- 读口按租户取每类最近的几行。
CREATE INDEX series_usage_recent_idx
    ON document_numbering.series_usage (tenant_id, type_code, last_issued_at DESC);

-- 升级前已经出过号的序列带过来一行，偏移为零、流水就是平台序列此刻的值：不带的话，这些序列在下一次出号之前，
-- 页面上会写成「本期还没出过号」。升级前没有号段，序列的作用域就是租户。只读平台的序列表这一次，之后不再碰它。
INSERT INTO document_numbering.series_usage (tenant_id, type_code, series, period, sequence_offset, last_sequence, last_issued_at)
SELECT scope, doc_type, '', period, 0, next_val, updated_at
  FROM platform.numbering_sequence
 WHERE next_val >= 1 AND btrim(scope) <> '' AND btrim(doc_type) <> '';
