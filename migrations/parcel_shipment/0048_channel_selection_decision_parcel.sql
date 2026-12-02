-- 渠道择优决定记下是给哪件包裹比的（domain.ChannelSelectionDecision 的 Parcel）。
--
-- 一次择优按一件包裹的申报去评各候选的成本；一笔面单交易覆盖多件时，比的是第一件。决定上此前只有商业范围与映射，
-- 并列的那一条之后有没有被裁掉、有没有建成面单交易，对不回去：裁决是重比一遍、挂在重比出的那条决定上，手工指名渠道
-- 建立的交易更不经过决定册。记下包裹之后，「这一条还等不等人裁」由登记册现算——同一对象、同一件包裹此后有没有更新的
-- 决定，此后有没有建成覆盖这件包裹的面单交易（走 label_transaction_by_covered_parcel 那只索引）。
--
-- 列可空：决定册只追加，这一列之前落下的决定没有它，也不回填——评价引用里虽然带着包裹号，那是计价适配器自己起的引用
-- 写法，不拿它当数据源。没记包裹的并列决定去向判不出，读面照旧列着、如实说判不出。

ALTER TABLE parcel_shipment.channel_selection_decision
    ADD COLUMN parcel_ref text,
    ADD CONSTRAINT channel_selection_decision_parcel_not_blank
        CHECK (parcel_ref IS NULL OR btrim(parcel_ref) <> '');

-- 「同一对象、同一件包裹此后有没有更新的决定」按这一只找：等值到包裹，再按决定时刻与标识往后看。
CREATE INDEX channel_selection_decision_by_parcel
    ON parcel_shipment.channel_selection_decision (tenant_id, parcel_ref, scope_ref, mapping_ref, decided_at, decision_id)
    WHERE parcel_ref IS NOT NULL;
