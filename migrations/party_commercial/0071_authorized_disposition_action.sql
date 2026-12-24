-- 授权动作封闭集加「授权处置」：AUTHORIZED_DISPOSITION，付款检查没过、策略交给授权角色时对去向的决定。它与人工复核、
-- 主动拒绝互不蕴含，所以自占一格。0050 重建过的 authorization_grant_action_closed 把当时的字面量钉在 CHECK 里。不改已施加的
-- 迁移，这里 DROP 再 ADD 同名约束。不预填任何行：哪个法人、哪个范围放行是租户取值，缺席答未配置。
--
-- contract_delegation 的 action CHECK 不扩：这是运营侧自己的决定，客户委派不出去。

ALTER TABLE party_commercial.authorization_grant
    DROP CONSTRAINT authorization_grant_action_closed;

ALTER TABLE party_commercial.authorization_grant
    ADD CONSTRAINT authorization_grant_action_closed
        CHECK (action IN (
            'MANUAL_REVIEW',
            'ACTIVE_REJECTION',
            'SOURCE_DATA_AMENDMENT',
            'CONTROLLED_CLOSURE',
            'REOPENING',
            'WAREHOUSE_FULFILLMENT_AGENCY',
            'AUTHORIZED_DISPOSITION'
        ));
