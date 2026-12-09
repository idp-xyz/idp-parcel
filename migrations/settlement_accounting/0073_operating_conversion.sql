-- 经营核算按本位币换算：一户登一种本位币，每一种外币指一条汇率参考序列（计价那边登记、复核的那一种）。客户费用与
-- 各段供应商成本币种不同时，各笔照它形成时刻的在用汇率折成本位币再成对，组成项留着原币金额与所用汇率版本。
--
-- 汇率序列本身不写是哪两种币，所以「SGD 用哪条」是租户的登记，不由序列标识猜。取值约定是 1 单位外币折多少本位币。
-- 一户只能有一种本位币：同一户再登别的本位币算冲突，不覆盖。没登这本册的户照旧只在同币种时出毛利。不种任何租户的行。

CREATE TABLE settlement_accounting.operating_conversion (
    tenant_id          text        NOT NULL,
    from_currency      text        NOT NULL,
    reporting_currency text        NOT NULL,
    series_id          text        NOT NULL,
    recorded_at        timestamptz NOT NULL,

    CONSTRAINT operating_conversion_pkey
        PRIMARY KEY (tenant_id, from_currency),
    CONSTRAINT operating_conversion_shape
        CHECK (btrim(tenant_id) <> '' AND from_currency ~ '^[A-Z]{3}$' AND reporting_currency ~ '^[A-Z]{3}$'
               AND from_currency <> reporting_currency AND btrim(series_id) <> '')
);
