-- 索赔赔付核定：一项索赔应赔多少、这一次相对已经给出去的改变多少、走对账单还是另行付款。一次核定一行，改定是另一行；
-- 还没给出去就改定的，旧行由新行替掉（superseded_*），给出去的不动，新行只记差额。
--
-- 它取代 customer_claim_amount：那张册按「每个责任结论一条金额」登，没有规则展开、没有改定，也进不了对账单与余额。它从没有
-- 任何一个面写过，册上有行就停下来看，不随迁移删掉。

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM settlement_accounting.customer_claim_amount) THEN
        RAISE EXCEPTION 'settlement_accounting.customer_claim_amount 还有行：先把它们改登成赔付核定，再迁移';
    END IF;
    IF EXISTS (SELECT 1 FROM settlement_accounting.claim_amount_adjustment WHERE target_kind = 'CUSTOMER_CLAIM_AMOUNT') THEN
        RAISE EXCEPTION 'settlement_accounting.claim_amount_adjustment 还有指着客户赔付金额的行：先改登成赔付核定，再迁移';
    END IF;
END
$$;

DROP TABLE settlement_accounting.customer_claim_amount;

ALTER TABLE settlement_accounting.claim_amount_adjustment
    DROP CONSTRAINT claim_amount_adjustment_target_closed;
ALTER TABLE settlement_accounting.claim_amount_adjustment
    ADD CONSTRAINT claim_amount_adjustment_target_closed
        CHECK (target_kind IN ('RECOVERY_RECEIVABLE', 'ACKNOWLEDGEMENT'));

CREATE TABLE settlement_accounting.claim_compensation (
    tenant_id          text        NOT NULL,
    compensation_id    text        NOT NULL,

    claim_batch        text        NOT NULL,
    claim_item         text        NOT NULL,
    -- 索赔单据号（没有号的是项标识）与客户，照核定那一刻记下，只给人认。
    claim_reference    text        NOT NULL,
    customer_id        text        NOT NULL,
    -- 同一项索赔的第几次核定。
    sequence           integer     NOT NULL,
    parcel_id          text        NOT NULL,
    conclusion_version integer     NOT NULL,

    legal_entity_id    text        NOT NULL,
    account_id         text        NOT NULL,
    currency           text        NOT NULL,

    goods_minor        bigint      NOT NULL,
    freight_minor      bigint      NOT NULL,
    -- 这一次要给出去的：正数给客户，负数从客户收回。
    entry_minor        bigint      NOT NULL,
    method             text        NOT NULL,

    -- 当时怎么算的：所用规则版本与条款、货损、重量、汇率、运费与每一步的结果。
    computation        jsonb       NOT NULL,
    reason             text,
    decided_by         text        NOT NULL,
    decided_at         timestamptz NOT NULL,

    superseded_by      text,
    superseded_at      timestamptz,

    recorded_at        timestamptz NOT NULL,
    inserted_at        timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT claim_compensation_pkey
        PRIMARY KEY (tenant_id, compensation_id),
    -- 两个人同时核定同一项，后到的那一个在这里撞上。
    CONSTRAINT claim_compensation_one_per_sequence
        UNIQUE (tenant_id, claim_batch, claim_item, sequence),
    CONSTRAINT claim_compensation_superseded_by_known
        FOREIGN KEY (tenant_id, superseded_by)
        REFERENCES settlement_accounting.claim_compensation (tenant_id, compensation_id),
    CONSTRAINT claim_compensation_not_blank
        CHECK (
            btrim(tenant_id) <> '' AND btrim(compensation_id) <> ''
            AND btrim(claim_batch) <> '' AND btrim(claim_item) <> '' AND btrim(parcel_id) <> ''
            AND btrim(claim_reference) <> '' AND btrim(customer_id) <> ''
            AND btrim(legal_entity_id) <> '' AND btrim(account_id) <> '' AND btrim(currency) <> ''
            AND btrim(decided_by) <> '' AND (reason IS NULL OR btrim(reason) <> '')
        ),
    CONSTRAINT claim_compensation_amounts
        CHECK (sequence > 0 AND conclusion_version > 0 AND goods_minor >= 0 AND freight_minor >= 0),
    CONSTRAINT claim_compensation_method
        CHECK (method = 'OFFSET' OR (method = 'PAYOUT' AND entry_minor > 0)),
    CONSTRAINT claim_compensation_computation_shaped
        CHECK (jsonb_typeof(computation) = 'object'),
    CONSTRAINT claim_compensation_superseded_coherent
        CHECK ((superseded_by IS NULL) = (superseded_at IS NULL))
);

-- 按账户取：余额要合计、截单要带还没上单的。
CREATE INDEX claim_compensation_by_account
    ON settlement_accounting.claim_compensation (tenant_id, account_id, currency)
    WHERE superseded_at IS NULL AND method = 'OFFSET';

CREATE INDEX claim_compensation_by_decided_at
    ON settlement_accounting.claim_compensation (tenant_id, decided_at DESC, compensation_id DESC);

-- 对账单多一种行：赔付。一张单可以只有赔付行。
ALTER TABLE settlement_accounting.customer_statement
    ADD COLUMN compensation_lines jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE settlement_accounting.customer_statement
    DROP CONSTRAINT customer_statement_lines_or_adjustments_present;
ALTER TABLE settlement_accounting.customer_statement
    ADD CONSTRAINT customer_statement_has_lines
        CHECK (
            jsonb_typeof(lines) = 'array'
            AND jsonb_typeof(adjustment_lines) = 'array'
            AND jsonb_typeof(compensation_lines) = 'array'
            AND jsonb_array_length(lines) + jsonb_array_length(adjustment_lines) + jsonb_array_length(compensation_lines) > 0
        );
