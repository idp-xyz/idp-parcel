-- 经营核算的本位币一户一种，由库来守：另立一张一户一行的本位币表，换算册每一行的本位币都要指到它。此前只靠写口先读
-- 后插，两种外币带着不同的本位币同时登记时两行都会落下，读口取到哪一行的本位币，毛利就按哪一种币出。
--
-- 存量照换算册回填，每户取它登过的那一种。某户已登过两种本位币时外键加不上，迁移整笔失败、要人先处理——那正是需要
-- 看见的数据缺陷，不替它挑一种。不种任何租户的行。

CREATE TABLE settlement_accounting.operating_reporting_currency (
    tenant_id          text        NOT NULL,
    reporting_currency text        NOT NULL,
    recorded_at        timestamptz NOT NULL,

    CONSTRAINT operating_reporting_currency_pkey
        PRIMARY KEY (tenant_id),
    CONSTRAINT operating_reporting_currency_pair
        UNIQUE (tenant_id, reporting_currency),
    CONSTRAINT operating_reporting_currency_shape
        CHECK (btrim(tenant_id) <> '' AND reporting_currency ~ '^[A-Z]{3}$')
);

INSERT INTO settlement_accounting.operating_reporting_currency (tenant_id, reporting_currency, recorded_at)
SELECT tenant_id, min(reporting_currency), min(recorded_at)
  FROM settlement_accounting.operating_conversion
 GROUP BY tenant_id;

ALTER TABLE settlement_accounting.operating_conversion
    ADD CONSTRAINT operating_conversion_one_reporting_currency
        FOREIGN KEY (tenant_id, reporting_currency)
        REFERENCES settlement_accounting.operating_reporting_currency (tenant_id, reporting_currency);
