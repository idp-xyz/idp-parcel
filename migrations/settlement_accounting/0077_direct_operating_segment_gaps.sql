-- 网络服务包裹的直接成本按它走过的每一段判到没到齐：一段没采用运输委托、没关段，或关了段那一件的实际履约发生项还挂着
-- 「未形成」，就答成本不全，并点名是哪几段、各缺哪一样。原先只认得已有发生项的段，没采用委托的段静默算成零成本。
--
-- segments 是答不出毛利那一行点名的段：每一项一段号与它缺的那一样（原因词同 reason 那一列的 SEGMENT_ 几个），没有就是空数组。
-- 存量行读作空数组，下一次派生照新判据重写。
--
-- 按段的重算请求：段的采用、解除、关段或发生项变了，走过它的包裹要重算。这几样一天里会发生很多次，记成整户的请求会把
-- 正在走的整户重算一次次拨回起点、永远走不完，所以按段记一行，由派发进程在推进整户请求的同一拍里先认领、展开成包裹重算、
-- 删掉。一段一行：重算之前又变了一次，不排第二份。不种任何租户的行。

ALTER TABLE settlement_accounting.direct_operating_disposition
    ADD COLUMN segments jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE settlement_accounting.direct_operating_disposition
    ADD CONSTRAINT direct_operating_disposition_segments_array
        CHECK (jsonb_typeof(segments) = 'array');

CREATE TABLE settlement_accounting.direct_operating_rederive_segment (
    tenant_id    text        NOT NULL,
    segment_ref  text        NOT NULL,
    requested_at timestamptz NOT NULL,

    CONSTRAINT direct_operating_rederive_segment_pkey
        PRIMARY KEY (tenant_id, segment_ref),
    CONSTRAINT direct_operating_rederive_segment_not_blank
        CHECK (btrim(tenant_id) <> '' AND btrim(segment_ref) <> '')
);

-- 派发进程按请求先后认领。
CREATE INDEX direct_operating_rederive_segment_order
    ON settlement_accounting.direct_operating_rederive_segment (requested_at, tenant_id, segment_ref);
