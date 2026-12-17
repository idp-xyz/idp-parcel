-- 向供应商（或别的责任方）应追偿多少，与对方认可多少。
--
-- 它取代 recovery_receivable、recovery_acknowledgement、claim_amount_adjustment 与 claim_amount_rule：那几张册按「每个责任结论一条
-- 金额、一个回指过来的规则版本」登，说不出金额怎样照供应商协议算出来，改定没处写，认可也不随对方改口而变。它们从没有任何一个面
-- 写过，册上有行就停下来看，不随迁移删掉。金额文法里按索赔规则登的那一种随之没有人读。

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM settlement_accounting.recovery_receivable)
        OR EXISTS (SELECT 1 FROM settlement_accounting.recovery_acknowledgement)
        OR EXISTS (SELECT 1 FROM settlement_accounting.claim_amount_adjustment) THEN
        RAISE EXCEPTION 'settlement_accounting 的旧追偿金额册还有行：先把它们改登成应追偿金额核定与对方认可，再迁移';
    END IF;
    IF EXISTS (SELECT 1 FROM settlement_accounting.claim_amount_rule)
        OR EXISTS (SELECT 1 FROM settlement_accounting.amount_grammar_parameter WHERE subject_kind = 'CLAIM_RULE') THEN
        RAISE EXCEPTION '索赔金额规则册还有行：先把它们改登进客户服务规则或供应商协议的赔付条款，再迁移';
    END IF;
END
$$;

DROP TABLE settlement_accounting.claim_amount_adjustment;
DROP TABLE settlement_accounting.recovery_acknowledgement;
DROP TABLE settlement_accounting.recovery_receivable;
DROP TABLE settlement_accounting.claim_amount_rule;

ALTER TABLE settlement_accounting.amount_grammar_parameter
    DROP CONSTRAINT amount_grammar_parameter_kind_closed;
ALTER TABLE settlement_accounting.amount_grammar_parameter
    ADD CONSTRAINT amount_grammar_parameter_kind_closed
        CHECK (subject_kind = 'RECOVERY_CONTRACT');

-- 一项追偿的应追偿金额，一次核定一行，改定是下一行。只增不改：对方认可时要说得清当时主张的是哪一次的数。
CREATE TABLE settlement_accounting.recovery_amount (
    tenant_id        text        NOT NULL,
    matter_id        text        NOT NULL,
    sequence         integer     NOT NULL,

    parcel_id        text        NOT NULL,
    counterparty_ref text        NOT NULL,
    -- 凭哪一版供应商协议；不凭协议的，凭什么。
    basis            text        NOT NULL,
    legal_entity_id  text        NOT NULL,
    currency         text        NOT NULL,
    goods_minor      bigint      NOT NULL,
    freight_minor    bigint      NOT NULL,

    -- 当时怎么算的：所用条款、货损、重量、汇率、成本与每一步的结果。
    computation      jsonb       NOT NULL,
    reason           text,
    decided_by       text        NOT NULL,
    decided_at       timestamptz NOT NULL,
    recorded_at      timestamptz NOT NULL,
    inserted_at      timestamptz NOT NULL DEFAULT now(),

    -- 两个人同时核定同一项，后到的那一个在这里撞上。
    CONSTRAINT recovery_amount_pkey
        PRIMARY KEY (tenant_id, matter_id, sequence),
    CONSTRAINT recovery_amount_not_blank
        CHECK (
            btrim(tenant_id) <> '' AND btrim(matter_id) <> '' AND btrim(parcel_id) <> '' AND btrim(counterparty_ref) <> ''
            AND btrim(basis) <> '' AND btrim(legal_entity_id) <> '' AND btrim(currency) <> '' AND btrim(decided_by) <> ''
            AND (reason IS NULL OR btrim(reason) <> '')
        ),
    CONSTRAINT recovery_amount_positive
        CHECK (sequence > 0 AND goods_minor >= 0 AND freight_minor >= 0 AND goods_minor + freight_minor > 0),
    CONSTRAINT recovery_amount_computation_shaped
        CHECK (jsonb_typeof(computation) = 'object')
);

-- 对方认可要付给我们的钱，一项追偿一条。对方改了数就改这一条，收回认可就归零；银行流水始终指着同一个号（acknowledgement_id 就是
-- 那一项追偿的标识）。收到多少不落列，从资金核销现算。
CREATE TABLE settlement_accounting.recovery_acknowledgement (
    tenant_id          text        NOT NULL,
    acknowledgement_id text        NOT NULL,

    parcel_id          text        NOT NULL,
    counterparty_ref   text        NOT NULL,
    legal_entity_id    text        NOT NULL,
    currency           text        NOT NULL,
    acknowledged_minor bigint      NOT NULL,
    -- 对方答复时主张的是哪一次核定的金额。
    amount_sequence    integer     NOT NULL,

    -- 对方第几次答复说的。晚到的旧答复不盖过新的。
    response_sequence  integer     NOT NULL,
    response_reference text        NOT NULL,
    responded_at       timestamptz NOT NULL,
    recorded_at        timestamptz NOT NULL,
    inserted_at        timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT recovery_acknowledgement_pkey
        PRIMARY KEY (tenant_id, acknowledgement_id),
    CONSTRAINT recovery_acknowledgement_amount_known
        FOREIGN KEY (tenant_id, acknowledgement_id, amount_sequence)
        REFERENCES settlement_accounting.recovery_amount (tenant_id, matter_id, sequence),
    CONSTRAINT recovery_acknowledgement_not_blank
        CHECK (
            btrim(tenant_id) <> '' AND btrim(acknowledgement_id) <> '' AND btrim(parcel_id) <> ''
            AND btrim(counterparty_ref) <> '' AND btrim(legal_entity_id) <> '' AND btrim(currency) <> ''
            AND btrim(response_reference) <> ''
        ),
    CONSTRAINT recovery_acknowledgement_amounts
        CHECK (acknowledged_minor >= 0 AND amount_sequence > 0 AND response_sequence > 0)
);
