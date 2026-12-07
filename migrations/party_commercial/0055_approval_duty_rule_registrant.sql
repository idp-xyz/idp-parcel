-- 审批职责规则的登记人。
--
-- 规则原先只有受控命令一个登记口，行上没有「谁登的」。管理台的登记口由持操作者接入管理授予的人来登，这是一条
-- 治理取值——录入的人与批准的人要不要分开——事后要答得出是谁定的，所以记下登记人，写法同各册的操作者引用
-- （发行方#sub）。受控命令登记的行没有操作者，留空；留空不读成任何人。
ALTER TABLE party_commercial.publication_approval_duty_rule
    ADD COLUMN registered_by text,
    ADD CONSTRAINT publication_approval_duty_rule_registrant_not_blank
        CHECK (registered_by IS NULL OR btrim(registered_by) <> '');
