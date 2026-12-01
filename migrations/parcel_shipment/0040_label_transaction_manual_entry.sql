-- 面单交易上由人经手那两步的留痕（dox/decisions.md「产品形态」）。
--
-- 没有渠道连接器的租户，操作员照合同手工指名渠道依据建立交易、照渠道门户或邮件录入渠道结果。交易本体与择优建立
-- 的落在同一张表、走同一套状态规则；这本册只记「这一笔的这一步是谁照着哪份原件录的」。择优建立的与连接器交来的
-- 结果没有这一条。一笔交易一步至多一条，与那一步同一事务落。原件在记录渠道结果时必填，手工建立时可缺席。

CREATE TABLE parcel_shipment.label_transaction_manual_entry (
    tenant_id            text        NOT NULL,
    label_transaction_id text        NOT NULL,
    step                 text        NOT NULL,
    entered_by           text        NOT NULL,
    original_ref         text        NOT NULL,
    entered_at           timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, label_transaction_id, step),
    CONSTRAINT label_transaction_manual_entry_step
        CHECK (step IN ('ESTABLISHMENT', 'CHANNEL_RESULT')),
    CONSTRAINT label_transaction_manual_entry_filled
        CHECK (btrim(tenant_id) <> '' AND btrim(label_transaction_id) <> '' AND btrim(entered_by) <> ''
               AND (step <> 'CHANNEL_RESULT' OR btrim(original_ref) <> ''))
);
