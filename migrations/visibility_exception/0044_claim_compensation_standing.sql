-- 索赔项名下结算最近一次核定的赔付。金额由结算定、由「赔付已核定」那封信送到，索赔这一侧只拿它判这一项还等不等核定赔付，以及
-- 在列表上说出赔了多少。只留最近一次：以前各次在结算那边有完整的记录，这里再存一份就是第二处口径。

CREATE TABLE visibility_exception.claim_compensation_standing (
    tenant_id          text        NOT NULL,
    batch_ref          text        NOT NULL,
    item_id            text        NOT NULL,
    sequence           integer     NOT NULL,
    -- 核定时依据的那一版责任结论。复核改了结论之后，这一格与当前版本不一致，就知道要重新核定。
    conclusion_version integer     NOT NULL,
    currency           text        NOT NULL,
    total_minor        bigint      NOT NULL,
    decided_at         timestamptz NOT NULL,

    CONSTRAINT claim_compensation_standing_pkey PRIMARY KEY (tenant_id, batch_ref, item_id),
    CONSTRAINT claim_compensation_standing_item_fkey
        FOREIGN KEY (tenant_id, batch_ref, item_id)
        REFERENCES visibility_exception.claim_item (tenant_id, batch_ref, item_id),
    CONSTRAINT claim_compensation_standing_numbers
        CHECK (sequence > 0 AND conclusion_version > 0 AND total_minor >= 0),
    CONSTRAINT claim_compensation_standing_currency_not_blank CHECK (btrim(currency) <> '')
);
