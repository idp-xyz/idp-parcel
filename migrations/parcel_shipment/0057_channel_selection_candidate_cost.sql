-- 渠道择优决定逐候选留下当时比的成本：金额照评价给的十进制原样存，连同币种。
--
-- 比价时的那份评价不落库，价卡此后又会调价，事后再算一遍得不出当时的数。出局的没有成本；这两列之前落下的决定没有它，也
-- 不回填——读面如实说当时没记。

ALTER TABLE parcel_shipment.channel_selection_candidate
    ADD COLUMN cost_amount text,
    ADD COLUMN cost_currency text,
    ADD CONSTRAINT channel_selection_candidate_cost_shape
        CHECK ((cost_amount IS NULL AND cost_currency IS NULL)
            OR (cost_amount ~ '^[0-9]+(\.[0-9]+)?$' AND btrim(cost_currency) <> '' AND outcome <> 'EXCLUDED'));
