-- 外部资金事实补上「已付出」。此前只有到账、付款失败与资金退回，付给供应商、赔给客户的钱只能登成到账，于是它能被映射到客户
-- 账户上、记成客户的入账。方向由领域守（FundsFactKind.Reaches）：付出的钱只核到供应商应付、费用贷项与客户赔付，到账不核到
-- 应付与赔付；这里只放宽封闭词表。册上已有的映射不改。
ALTER TABLE settlement_accounting.external_funds_fact_version
    DROP CONSTRAINT external_funds_fact_version_kind_closed;
ALTER TABLE settlement_accounting.external_funds_fact_version
    ADD CONSTRAINT external_funds_fact_version_kind_closed
        CHECK (kind IN ('RECEIPT_CONFIRMED', 'PAYMENT_CONFIRMED', 'PAYMENT_FAILED', 'FUNDS_RETURNED'));
