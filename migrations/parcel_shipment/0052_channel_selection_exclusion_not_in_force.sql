-- 渠道择优的出局因由加三格：渠道已停用、账号使用授权不在用、供应商协议不在用。
--
-- 此前这三样要等选出最便宜的那一个之后才核，核不过整次择优停下：一个已经停用的渠道只要价最低，同一个服务产品的货就一张面单都
-- 出不来，哪怕别的渠道都好好的。改为比价之前先让它们带着因由出局，决定上照记它们为什么没参选。封闭集与领域
-- ChannelCostUnavailability 同笔改；既有的行只用到前四格，不受影响。

ALTER TABLE parcel_shipment.channel_selection_candidate
    DROP CONSTRAINT channel_selection_candidate_exclusion_closed;

ALTER TABLE parcel_shipment.channel_selection_candidate
    ADD CONSTRAINT channel_selection_candidate_exclusion_closed
        CHECK (exclusion IS NULL OR exclusion IN (
            'PENDING_EVIDENCE', 'RATECARD_EXCLUSION', 'CONFLICT', 'NOT_FORMED',
            'CHANNEL_NOT_OFFERED', 'ACCOUNT_USE_NOT_IN_FORCE', 'AGREEMENT_NOT_IN_FORCE'
        ));
