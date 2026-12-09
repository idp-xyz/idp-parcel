-- BUY 评价请求钉上所依那一版供应商协议约定的采购价卡，照协议正文原样（「方案」或「方案@版本」）：计价只在这几张里选，范围里别家或
-- 这家没约定的卡不进候选。
--
-- 不进 source_digest、不进自然键：卡由协议指称确定，同一份指称不会问出两组卡。存量行与 SELL 无关，存量 BUY 行读作空数组——
-- 计价照范围选，续办时补钉。
ALTER TABLE settlement_accounting.evaluation_request
    ADD COLUMN agreed_cards text[] NOT NULL DEFAULT '{}',
    ADD CONSTRAINT evaluation_request_agreed_cards_not_blank
        CHECK (array_position(agreed_cards, '') IS NULL AND array_position(agreed_cards, NULL) IS NULL);
