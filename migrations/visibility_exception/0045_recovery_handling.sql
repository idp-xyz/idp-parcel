-- 追偿事项按一件包裹、一个责任相对方、一种损失立一项，记下凭什么追、最晚哪天要提、提过几次、对方怎么答。
--
-- 取代 0004 的 recovery_matter / recovery_action：那一版一项只有一个期限、没有对方答复、没有结束，也指不出是哪件包裹、哪种损失，
-- 没有任何一个面写过它。册上有行就停下来看，不随迁移删掉。

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM visibility_exception.recovery_matter) THEN
        RAISE EXCEPTION 'visibility_exception.recovery_matter 还有行：先把它们改登成新的追偿事项，再迁移';
    END IF;
END
$$;

DROP TABLE visibility_exception.recovery_action;
DROP TABLE visibility_exception.recovery_matter;

CREATE TABLE visibility_exception.recovery_matter (
    tenant_id          text        NOT NULL,
    matter_id          text        NOT NULL,

    parcel_ref         text        NOT NULL,
    claim_kind_ref     text        NOT NULL,
    counterparty_ref   text        NOT NULL,
    -- 凭供应商协议追的写那一版协议；不凭协议的由 grounds 说明。
    agreement_ref      text,
    grounds            text,
    legal_entity_ref   text        NOT NULL,

    -- 从哪里来的记号，都可以没有：追偿不等客户索赔。
    case_id            text,
    claim_batch_ref    text,
    claim_item_id      text,

    opened_by          text        NOT NULL,
    opened_at          timestamptz NOT NULL,

    -- 结算最近一次核定的应追偿金额，与已经核销到对方认可上的钱。
    amount_sequence    integer,
    amount_currency    text,
    amount_minor       bigint,
    amount_decided_at  timestamptz,
    collected_minor    bigint      NOT NULL DEFAULT 0,
    collected_as_of    timestamptz,

    closed_reason      text,
    closed_by          text,
    closed_at          timestamptz,

    -- 下面几格由领域推出来、随每次保存写下，列表按它们筛选与排序，不在查询里另推一遍。
    stage              text        NOT NULL,
    stage_since        timestamptz NOT NULL,
    next_deadline_kind text,
    next_deadline_at   timestamptz,
    accepted_minor     bigint,
    revision           integer     NOT NULL,

    CONSTRAINT recovery_matter_pkey PRIMARY KEY (tenant_id, matter_id),
    CONSTRAINT recovery_matter_not_blank
        CHECK (
            btrim(tenant_id) <> '' AND btrim(matter_id) <> '' AND btrim(parcel_ref) <> '' AND btrim(claim_kind_ref) <> ''
            AND btrim(counterparty_ref) <> '' AND btrim(legal_entity_ref) <> '' AND btrim(opened_by) <> ''
        ),
    CONSTRAINT recovery_matter_stands_on_something
        CHECK (btrim(COALESCE(agreement_ref, '')) <> '' OR btrim(COALESCE(grounds, '')) <> ''),
    CONSTRAINT recovery_matter_claim_whole
        CHECK ((claim_batch_ref IS NULL) = (claim_item_id IS NULL)),
    CONSTRAINT recovery_matter_amount_whole
        CHECK (
            (amount_sequence IS NULL) = (amount_currency IS NULL)
            AND (amount_sequence IS NULL) = (amount_minor IS NULL)
            AND (amount_sequence IS NULL) = (amount_decided_at IS NULL)
            AND (amount_minor IS NULL OR amount_minor > 0)
        ),
    CONSTRAINT recovery_matter_collected_not_negative
        CHECK (collected_minor >= 0),
    CONSTRAINT recovery_matter_closure_whole
        CHECK (
            (closed_at IS NULL) = (closed_by IS NULL)
            AND (closed_at IS NULL) = (closed_reason IS NULL)
            AND (closed_reason IS NULL OR btrim(closed_reason) <> '')
        ),
    CONSTRAINT recovery_matter_next_deadline_whole
        CHECK ((next_deadline_kind IS NULL) = (next_deadline_at IS NULL)),
    CONSTRAINT recovery_matter_stage_closed
        CHECK (stage IN ('AMOUNT_PENDING', 'TO_CLAIM', 'AWAITING_ANSWER', 'MATERIALS_WANTED', 'AWAITING_PAYMENT',
                         'RECOVERED', 'REFUSED', 'ENDED'))
);

-- 同一件包裹、同一个相对方、同一种损失同时只追一项；结束了的可以另立。
CREATE UNIQUE INDEX recovery_matter_one_open
    ON visibility_exception.recovery_matter (tenant_id, parcel_ref, counterparty_ref, claim_kind_ref)
    WHERE closed_at IS NULL;
CREATE INDEX recovery_matter_by_tenant_opened
    ON visibility_exception.recovery_matter (tenant_id, opened_at DESC, matter_id DESC);
CREATE INDEX recovery_matter_by_stage
    ON visibility_exception.recovery_matter (tenant_id, stage, stage_since);
CREATE INDEX recovery_matter_by_parcel
    ON visibility_exception.recovery_matter (tenant_id, parcel_ref);

-- 期限、动作与答复都只往后加；number 是它在这一项里的第几笔。
CREATE TABLE visibility_exception.recovery_deadline (
    tenant_id   text        NOT NULL,
    matter_id   text        NOT NULL,
    number      integer     NOT NULL,
    kind        text        NOT NULL,
    due_at      timestamptz NOT NULL,
    met_by      text        NOT NULL,
    source      text        NOT NULL,
    basis       text        NOT NULL,
    starts_from text,
    started_at  timestamptz,
    days        integer,
    recorded_by text        NOT NULL,
    recorded_at timestamptz NOT NULL,

    CONSTRAINT recovery_deadline_pkey PRIMARY KEY (tenant_id, matter_id, number),
    CONSTRAINT recovery_deadline_matter_exists
        FOREIGN KEY (tenant_id, matter_id) REFERENCES visibility_exception.recovery_matter (tenant_id, matter_id),
    CONSTRAINT recovery_deadline_kind_closed
        CHECK (kind IN ('PRELIMINARY_NOTICE', 'FORMAL_ASSERTION')),
    CONSTRAINT recovery_deadline_met_by_closed
        CHECK (met_by IN ('SENT', 'DELIVERED', 'ACKNOWLEDGED')),
    CONSTRAINT recovery_deadline_source_closed
        CHECK (source IN ('AGREEMENT', 'ENTERED', 'EXTENDED')),
    CONSTRAINT recovery_deadline_computed_whole
        CHECK (
            (source = 'AGREEMENT') = (starts_from IS NOT NULL)
            AND (starts_from IS NULL) = (started_at IS NULL)
            AND (starts_from IS NULL) = (days IS NULL)
            AND (starts_from IS NULL OR starts_from IN ('SERVICE', 'DELIVERY'))
            AND (days IS NULL OR days > 0)
        ),
    CONSTRAINT recovery_deadline_not_blank
        CHECK (btrim(basis) <> '' AND btrim(recorded_by) <> '')
);

CREATE TABLE visibility_exception.recovery_action (
    tenant_id   text        NOT NULL,
    matter_id   text        NOT NULL,
    number      integer     NOT NULL,
    kind        text        NOT NULL,
    attempt     integer     NOT NULL,
    milestone   text        NOT NULL,
    channel     text,
    reference   text,
    content     text,
    occurred_at timestamptz NOT NULL,
    recorded_by text        NOT NULL,
    recorded_at timestamptz NOT NULL,

    CONSTRAINT recovery_action_pkey PRIMARY KEY (tenant_id, matter_id, number),
    CONSTRAINT recovery_action_matter_exists
        FOREIGN KEY (tenant_id, matter_id) REFERENCES visibility_exception.recovery_matter (tenant_id, matter_id),
    CONSTRAINT recovery_action_kind_closed
        CHECK (kind IN ('PRELIMINARY_NOTICE', 'FORMAL_ASSERTION')),
    CONSTRAINT recovery_action_attempt_positive
        CHECK (attempt > 0),
    CONSTRAINT recovery_action_milestone_closed
        CHECK (milestone IN ('SUBMITTED', 'DELIVERED', 'ACKNOWLEDGED', 'SUBMISSION_FAILED', 'DELIVERY_FAILED')),
    CONSTRAINT recovery_action_step_once
        UNIQUE (tenant_id, matter_id, kind, attempt, milestone),
    CONSTRAINT recovery_action_attempt_says_what
        CHECK (milestone NOT IN ('SUBMITTED', 'SUBMISSION_FAILED') OR (channel IS NOT NULL AND content IS NOT NULL)),
    CONSTRAINT recovery_action_not_blank
        CHECK (btrim(recorded_by) <> '')
);

CREATE TABLE visibility_exception.recovery_response (
    tenant_id       text        NOT NULL,
    matter_id       text        NOT NULL,
    number          integer     NOT NULL,
    answer          text        NOT NULL,
    reference       text        NOT NULL,
    note            text,
    currency        text,
    accepted_minor  bigint      NOT NULL DEFAULT 0,
    amount_sequence integer,
    reply_by        timestamptz,
    responded_at    timestamptz NOT NULL,
    recorded_by     text        NOT NULL,
    recorded_at     timestamptz NOT NULL,

    CONSTRAINT recovery_response_pkey PRIMARY KEY (tenant_id, matter_id, number),
    CONSTRAINT recovery_response_matter_exists
        FOREIGN KEY (tenant_id, matter_id) REFERENCES visibility_exception.recovery_matter (tenant_id, matter_id),
    CONSTRAINT recovery_response_answer_closed
        CHECK (answer IN ('MORE_INFORMATION', 'UNDER_REVIEW', 'ACCEPTED', 'PARTIALLY_ACCEPTED', 'REJECTED')),
    -- 认可了就说得出认可多少、拿哪一次核定的金额来比；别的答复没有金额。
    CONSTRAINT recovery_response_accepted_whole
        CHECK (
            (answer IN ('ACCEPTED', 'PARTIALLY_ACCEPTED')) = (currency IS NOT NULL)
            AND (currency IS NULL) = (amount_sequence IS NULL)
            AND (currency IS NULL) = (accepted_minor = 0)
            AND accepted_minor >= 0
        ),
    CONSTRAINT recovery_response_not_blank
        CHECK (btrim(reference) <> '' AND btrim(recorded_by) <> '')
);
