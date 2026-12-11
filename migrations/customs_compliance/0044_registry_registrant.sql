-- 节点关务区域与两条门禁规则（税费付款、毛重差异）的登记人。
--
-- 三本册原先行上都没有「谁登的」，节点关务区域连登记时刻也没有。管理台的登记口由持登记册配置写授予的人来登，跨关区移动
-- 判不判得出、放行检查放不放得过都跟着这几行走，事后要答得出是谁登的，所以记下登记人，写法同各册的操作者引用（发行方#sub）。
-- 受控命令登记的行没有操作者，留空；存量行同样留空。留空不读成任何人。区域的登记时刻取库时钟，存量行留空。
ALTER TABLE customs_compliance.node_customs_zone
    ADD COLUMN registered_by text,
    ADD COLUMN registered_at timestamptz,
    ADD CONSTRAINT node_customs_zone_registrant_not_blank
        CHECK (registered_by IS NULL OR btrim(registered_by) <> '');

ALTER TABLE customs_compliance.gate_condition_duty_payment_rule
    ADD COLUMN registered_by text,
    ADD CONSTRAINT gate_condition_duty_payment_rule_registrant_not_blank
        CHECK (registered_by IS NULL OR btrim(registered_by) <> '');

ALTER TABLE customs_compliance.gate_condition_weight_discrepancy_rule
    ADD COLUMN registered_by text,
    ADD CONSTRAINT gate_condition_weight_discrepancy_rule_registrant_not_blank
        CHECK (registered_by IS NULL OR btrim(registered_by) <> '');
