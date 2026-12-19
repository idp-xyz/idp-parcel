-- 会计科目与费用代码的科目。科目照租户财务系统里的抄进来，只为把每个费用代码对到收入科目与成本科目上、往后生成凭证交给财务
-- 系统；本上下文不记账、不过账、不算余额。
--
-- 两本册都按键排版次、只增不改：科目的名称与停用改一次追加一版，编码、类别、余额方向与上级登了不变；费用代码改选科目追加一版，
-- 之后生成的凭证用新科目。读的人取最新一版。不登任何租户的行：用哪套科目是租户取值。

CREATE TABLE settlement_accounting.ledger_account (
    tenant_id         text        NOT NULL,
    account_code      text        NOT NULL,
    revision          integer     NOT NULL,
    name              text        NOT NULL,
    category          text        NOT NULL,
    balance_direction text        NOT NULL,
    parent_code       text,
    active            boolean     NOT NULL,
    registered_at     timestamptz NOT NULL,
    inserted_at       timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT ledger_account_pkey
        PRIMARY KEY (tenant_id, account_code, revision),

    CONSTRAINT ledger_account_text_present
        CHECK (
            btrim(tenant_id) <> ''
            AND btrim(account_code) <> ''
            AND btrim(name) <> ''
            AND (parent_code IS NULL OR btrim(parent_code) <> '')
        ),

    CONSTRAINT ledger_account_revision_positive
        CHECK (revision >= 1),

    CONSTRAINT ledger_account_category_closed
        CHECK (category IN ('ASSET', 'LIABILITY', 'COMMON', 'EQUITY', 'COST', 'PROFIT_LOSS')),

    CONSTRAINT ledger_account_direction_closed
        CHECK (balance_direction IN ('DEBIT', 'CREDIT')),

    -- 明细科目的编码以上级编码开头：凭证与报表按编码前缀归拢上下级。
    CONSTRAINT ledger_account_child_under_parent
        CHECK (parent_code IS NULL OR (account_code LIKE parent_code || '%' AND account_code <> parent_code))
);

CREATE VIEW settlement_accounting.ledger_account_current AS
SELECT DISTINCT ON (tenant_id, account_code)
       tenant_id, account_code, revision, name, category, balance_direction, parent_code, active, registered_at, inserted_at
  FROM settlement_accounting.ledger_account
 ORDER BY tenant_id, account_code, revision DESC;

CREATE TABLE settlement_accounting.charge_code_ledger_account (
    tenant_id           text        NOT NULL,
    pricing_charge_code text        NOT NULL,
    side                text        NOT NULL,
    revision            integer     NOT NULL,
    ledger_account      text        NOT NULL,
    registered_at       timestamptz NOT NULL,
    inserted_at         timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT charge_code_ledger_account_pkey
        PRIMARY KEY (tenant_id, pricing_charge_code, side, revision),

    CONSTRAINT charge_code_ledger_account_text_present
        CHECK (btrim(tenant_id) <> '' AND btrim(pricing_charge_code) <> '' AND btrim(ledger_account) <> ''),

    CONSTRAINT charge_code_ledger_account_side_closed
        CHECK (side IN ('INCOME', 'COST')),

    CONSTRAINT charge_code_ledger_account_revision_positive
        CHECK (revision >= 1)
);

CREATE VIEW settlement_accounting.charge_code_ledger_account_current AS
SELECT DISTINCT ON (tenant_id, pricing_charge_code, side)
       tenant_id, pricing_charge_code, side, revision, ledger_account, registered_at, inserted_at
  FROM settlement_accounting.charge_code_ledger_account
 ORDER BY tenant_id, pricing_charge_code, side, revision DESC;
