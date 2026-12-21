-- 记账凭证。每家责任法人一个账套，登它的记账本位币、科目、汇率与导出版式；凭证按账套、按会计期间一批一批从结算事实生成，导出给
-- 租户的财务系统。本上下文不过账、不结账。

-- 账套设置：改一次追加一版，生成凭证的那一批记着用的是哪一版。
CREATE TABLE settlement_accounting.ledger_book (
    tenant_id       text        NOT NULL,
    legal_entity_id text        NOT NULL,
    revision        integer     NOT NULL,
    document        jsonb       NOT NULL,
    registered_at   timestamptz NOT NULL,
    inserted_at     timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT ledger_book_pkey
        PRIMARY KEY (tenant_id, legal_entity_id, revision),
    CONSTRAINT ledger_book_text_present
        CHECK (btrim(tenant_id) <> '' AND btrim(legal_entity_id) <> ''),
    CONSTRAINT ledger_book_revision_positive
        CHECK (revision >= 1),
    CONSTRAINT ledger_book_document_shaped
        CHECK (jsonb_typeof(document) = 'object')
);

CREATE VIEW settlement_accounting.ledger_book_current AS
SELECT DISTINCT ON (tenant_id, legal_entity_id)
       tenant_id, legal_entity_id, revision, document, registered_at, inserted_at
  FROM settlement_accounting.ledger_book
 ORDER BY tenant_id, legal_entity_id, revision DESC;

-- 一批凭证。state：GENERATED 已生成，POSTED 财务系统里已入账，VOIDED 已作废。作废放开这一批占着的来源，下一批可以再出。
CREATE TABLE settlement_accounting.voucher_batch (
    tenant_id       text        NOT NULL,
    batch_id        text        NOT NULL,
    legal_entity_id text        NOT NULL,
    period          text        NOT NULL,
    sequence        integer     NOT NULL,
    book_revision   integer     NOT NULL,
    book_currency   text        NOT NULL,
    first_number    integer     NOT NULL,
    last_number     integer     NOT NULL,
    voucher_count   integer     NOT NULL,
    source_count    integer     NOT NULL,
    book_minor      bigint      NOT NULL,
    content_digest  text        NOT NULL,
    state           text        NOT NULL,
    inserted_at     timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT voucher_batch_pkey
        PRIMARY KEY (tenant_id, batch_id),
    CONSTRAINT voucher_batch_sequence_unique
        UNIQUE (tenant_id, legal_entity_id, period, sequence),
    CONSTRAINT voucher_batch_book_fk
        FOREIGN KEY (tenant_id, legal_entity_id, book_revision)
        REFERENCES settlement_accounting.ledger_book (tenant_id, legal_entity_id, revision),
    CONSTRAINT voucher_batch_state_closed
        CHECK (state IN ('GENERATED', 'POSTED', 'VOIDED')),
    CONSTRAINT voucher_batch_counts
        CHECK (sequence >= 1 AND first_number >= 1 AND last_number = first_number + voucher_count - 1
               AND voucher_count >= 1 AND source_count >= 1)
);

-- 一批凭证从生成到入账或作废的经过，只增不改。
CREATE TABLE settlement_accounting.voucher_batch_event (
    tenant_id   text        NOT NULL,
    batch_id    text        NOT NULL,
    sequence    integer     NOT NULL,
    event       text        NOT NULL,
    occurred_at timestamptz NOT NULL,
    operator    text        NOT NULL,
    reason      text,
    inserted_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT voucher_batch_event_pkey
        PRIMARY KEY (tenant_id, batch_id, sequence),
    CONSTRAINT voucher_batch_event_batch_fk
        FOREIGN KEY (tenant_id, batch_id) REFERENCES settlement_accounting.voucher_batch (tenant_id, batch_id),
    CONSTRAINT voucher_batch_event_closed
        CHECK (event IN ('GENERATED', 'POSTED', 'POSTING_WITHDRAWN', 'VOIDED')),
    -- 撤回与作废要说为什么。
    CONSTRAINT voucher_batch_event_reasoned
        CHECK (event IN ('GENERATED', 'POSTED') OR (reason IS NOT NULL AND btrim(reason) <> ''))
);

CREATE TABLE settlement_accounting.voucher (
    tenant_id      text        NOT NULL,
    batch_id       text        NOT NULL,
    voucher_number integer     NOT NULL,
    document       jsonb       NOT NULL,
    inserted_at    timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT voucher_pkey
        PRIMARY KEY (tenant_id, batch_id, voucher_number),
    CONSTRAINT voucher_batch_fk
        FOREIGN KEY (tenant_id, batch_id) REFERENCES settlement_accounting.voucher_batch (tenant_id, batch_id),
    CONSTRAINT voucher_document_shaped
        CHECK (jsonb_typeof(document) = 'object')
);

-- 进了某一批的每一条来源。没放开的，同一条来源只能有一行：这条唯一索引保证一笔费用不会出两次凭证。
-- voucher_number 为零是与同批另一条互相抵掉、没有落成分录的。
CREATE TABLE settlement_accounting.voucher_source (
    tenant_id      text        NOT NULL,
    batch_id       text        NOT NULL,
    source_key     text        NOT NULL,
    source_kind    text        NOT NULL,
    document       text        NOT NULL,
    business_date  date        NOT NULL,
    party          text        NOT NULL,
    currency       text        NOT NULL,
    amount_minor   bigint      NOT NULL,
    voucher_number integer     NOT NULL,
    released       boolean     NOT NULL DEFAULT false,
    inserted_at    timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT voucher_source_pkey
        PRIMARY KEY (tenant_id, batch_id, source_key),
    CONSTRAINT voucher_source_batch_fk
        FOREIGN KEY (tenant_id, batch_id) REFERENCES settlement_accounting.voucher_batch (tenant_id, batch_id)
);

CREATE UNIQUE INDEX voucher_source_taken_once
    ON settlement_accounting.voucher_source (tenant_id, source_key)
    WHERE NOT released;

CREATE INDEX voucher_source_by_voucher
    ON settlement_accounting.voucher_source (tenant_id, batch_id, voucher_number);

-- 追偿认可只存最新的金额，出过多少凭证从这里按那一项合计。
CREATE INDEX voucher_source_by_document
    ON settlement_accounting.voucher_source (tenant_id, source_kind, document)
    WHERE NOT released;
