-- 辖区覆盖：一个监管辖区自某个法定起点起覆盖哪些国家 / 地区。
--
-- 建案要求规则按辖区立键，包裹只带寄收两国；没有这本册时，同一方向的规则不分国家全作候选，只登了一个辖区进口规则的租户
-- 会看到发往任何国家的包裹都「待建」那个辖区的清关单。登了覆盖的辖区只对它覆盖的国家作候选。
--
-- 一版一行、不可覆盖：键是（租户，辖区，生效起点），成员国增减是登一版起点更晚的新版（名单整份重报），不改旧行。
-- 某一刻生效的是起点不晚于那一刻的最新一版。无行即这个辖区没登覆盖——未决，不是「哪国都不覆盖」。
CREATE TABLE customs_compliance.jurisdiction_coverage (
    tenant_id        text        NOT NULL,
    jurisdiction_ref text        NOT NULL,
    applies_from     timestamptz NOT NULL,

    -- 国家 / 地区码（两位大写字母），升序、不重复；编排落库前排好，同一份名单因此只有一种写法，冲突判定逐字比即可。
    countries        text[]      NOT NULL,
    basis            text        NOT NULL,

    -- 管理台登的记登记人（发行方#sub）；受控命令登的没有操作者，留空，留空不读成任何人。
    registered_by    text,
    registered_at    timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT jurisdiction_coverage_pkey
        PRIMARY KEY (tenant_id, jurisdiction_ref, applies_from),

    CONSTRAINT jurisdiction_coverage_not_blank
        CHECK (
            btrim(tenant_id) <> ''
            AND btrim(jurisdiction_ref) <> ''
            AND btrim(basis) <> ''
        ),
    -- 空名单与「没登」分不开，而后者才是未决；一个国家都不覆盖的辖区不必登。
    CONSTRAINT jurisdiction_coverage_countries_present
        CHECK (cardinality(countries) > 0),
    CONSTRAINT jurisdiction_coverage_countries_shape
        CHECK (array_to_string(countries, ',') ~ '^[A-Z]{2}(,[A-Z]{2})*$'),
    CONSTRAINT jurisdiction_coverage_registrant_not_blank
        CHECK (registered_by IS NULL OR btrim(registered_by) <> '')
);
