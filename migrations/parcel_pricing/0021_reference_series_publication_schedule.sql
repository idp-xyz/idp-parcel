-- 参考序列的公布周期：来源多久公布一次、到期后宽限几天才算漏登、按哪个时区的日历算。
--
-- 登记册里最后一期常常没有止点，光看版本表分不出「来源没变」与「来源公布了新的、没人登」。登了公布周期，读面才能说出下一期
-- 该在哪天、过了没有。它只用来提醒，不改评价取数：过期没登的序列照旧按最后一期取值。
--
-- 按（租户、序列、种类）排版次，改周期追加一版，读的人取最新一版。种类进键：版本表没有约束把一条标识钉在一个种类上。
-- 时区记在每一版上：来源可能在别的国家公布，「每周一」要按来源那边的日历算。
-- 来源连接器绑定上的 cadence 是连接器多久去取一次，只登记、不解释，与这里不是一回事。

CREATE TABLE parcel_pricing.reference_series_publication_schedule (
    tenant_id     text        NOT NULL,
    series_id     text        NOT NULL,
    kind          text        NOT NULL,
    revision      integer     NOT NULL,
    cadence       text        NOT NULL,
    grace_days    integer     NOT NULL,
    time_zone     text        NOT NULL,
    registered_by text        NOT NULL,
    registered_at timestamptz NOT NULL,
    inserted_at   timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT reference_series_publication_schedule_pkey
        PRIMARY KEY (tenant_id, series_id, kind, revision),

    CONSTRAINT reference_series_publication_schedule_text_present
        CHECK (
            btrim(tenant_id) <> ''
            AND btrim(series_id) <> ''
            AND btrim(kind) <> ''
            AND btrim(time_zone) <> ''
            AND btrim(registered_by) <> ''
        ),

    CONSTRAINT reference_series_publication_schedule_revision_positive
        CHECK (revision >= 1),

    CONSTRAINT reference_series_publication_schedule_cadence_known
        CHECK (cadence IN ('WORKDAY', 'DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'IRREGULAR')),

    CONSTRAINT reference_series_publication_schedule_grace_bounded
        CHECK (grace_days BETWEEN 0 AND 31),

    -- 不定期公布没有到期日，宽限无从算起。
    CONSTRAINT reference_series_publication_schedule_irregular_no_grace
        CHECK (cadence <> 'IRREGULAR' OR grace_days = 0)
);

CREATE VIEW parcel_pricing.reference_series_publication_schedule_current AS
SELECT DISTINCT ON (tenant_id, series_id, kind)
       tenant_id, series_id, kind, revision, cadence, grace_days, time_zone, registered_by, registered_at
  FROM parcel_pricing.reference_series_publication_schedule
 ORDER BY tenant_id, series_id, kind, revision DESC;
