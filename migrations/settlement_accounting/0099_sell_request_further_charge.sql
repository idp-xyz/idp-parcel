-- 一份销售评价按费用项目各形成一笔客户费用。请求行上的 customer_charge_id 仍是头一笔，其余各笔登在下面两张表里，序号从 2 起。
-- 按费用找请求、按请求找费用都经两个视图，不直接读那一列，免得漏掉头一笔以外的。

CREATE TABLE settlement_accounting.sell_evaluation_request_further_charge (
    tenant_id          text        NOT NULL,
    request_id         text        NOT NULL,
    ordinal            integer     NOT NULL,
    customer_charge_id text        NOT NULL,
    inserted_at        timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT sell_evaluation_request_further_charge_pkey
        PRIMARY KEY (tenant_id, request_id, ordinal),
    CONSTRAINT sell_evaluation_request_further_charge_once
        UNIQUE (tenant_id, request_id, customer_charge_id),
    CONSTRAINT sell_evaluation_request_further_charge_ordinal
        CHECK (ordinal >= 2),
    CONSTRAINT sell_evaluation_request_further_charge_request_fk
        FOREIGN KEY (tenant_id, request_id)
        REFERENCES settlement_accounting.sell_evaluation_request (tenant_id, request_id),
    CONSTRAINT sell_evaluation_request_further_charge_charge_fk
        FOREIGN KEY (tenant_id, customer_charge_id)
        REFERENCES settlement_accounting.customer_charge (tenant_id, charge_id)
);

CREATE INDEX sell_evaluation_request_further_charge_by_charge
    ON settlement_accounting.sell_evaluation_request_further_charge (tenant_id, customer_charge_id);

CREATE TABLE settlement_accounting.shipment_sell_evaluation_request_further_charge (
    tenant_id          text        NOT NULL,
    request_id         text        NOT NULL,
    ordinal            integer     NOT NULL,
    customer_charge_id text        NOT NULL,
    inserted_at        timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT shipment_sell_request_further_charge_pkey
        PRIMARY KEY (tenant_id, request_id, ordinal),
    CONSTRAINT shipment_sell_request_further_charge_once
        UNIQUE (tenant_id, request_id, customer_charge_id),
    CONSTRAINT shipment_sell_request_further_charge_ordinal
        CHECK (ordinal >= 2),
    CONSTRAINT shipment_sell_request_further_charge_request_fk
        FOREIGN KEY (tenant_id, request_id)
        REFERENCES settlement_accounting.shipment_sell_evaluation_request (tenant_id, request_id),
    CONSTRAINT shipment_sell_request_further_charge_charge_fk
        FOREIGN KEY (tenant_id, customer_charge_id)
        REFERENCES settlement_accounting.customer_charge (tenant_id, charge_id)
);

CREATE INDEX shipment_sell_request_further_charge_by_charge
    ON settlement_accounting.shipment_sell_evaluation_request_further_charge (tenant_id, customer_charge_id);

CREATE VIEW settlement_accounting.sell_request_charge AS
SELECT tenant_id, request_id, 1 AS ordinal, customer_charge_id AS charge_id
  FROM settlement_accounting.sell_evaluation_request
 WHERE customer_charge_id IS NOT NULL
UNION ALL
SELECT tenant_id, request_id, ordinal, customer_charge_id
  FROM settlement_accounting.sell_evaluation_request_further_charge;

CREATE VIEW settlement_accounting.shipment_sell_request_charge AS
SELECT tenant_id, request_id, 1 AS ordinal, customer_charge_id AS charge_id
  FROM settlement_accounting.shipment_sell_evaluation_request
 WHERE customer_charge_id IS NOT NULL
UNION ALL
SELECT tenant_id, request_id, ordinal, customer_charge_id
  FROM settlement_accounting.shipment_sell_evaluation_request_further_charge;
