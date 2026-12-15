-- 往来单位各册的登记人。
--
-- 参与方、责任法人、客户账户、参与方关系四本身份册与法人资料、参与方资料两本修订册，行上原先只有依据与落库时刻，
-- 没有「谁登的」。资料改了哪几项已经看得见，是谁改的答不出——合作方的地址、收款账户被改过，事后要找得到人。
-- 写法同各册的操作者引用（发行方#sub），由操作者渠道的登记口照认证出的身份填。
--
-- 本列落地之前的行、受控命令登记的行没有操作者，留空；留空读成「未记录」，不读成任何人。登记人不进快照与内容摘要：
-- 同一份内容由另一位操作者重放仍是重放，册上留的是头一次落册的那一位。
ALTER TABLE party_commercial.business_party_registration
    ADD COLUMN registered_by text,
    ADD CONSTRAINT business_party_registration_registrant_not_blank
        CHECK (registered_by IS NULL OR btrim(registered_by) <> '');

ALTER TABLE party_commercial.legal_entity_registration
    ADD COLUMN registered_by text,
    ADD CONSTRAINT legal_entity_registration_registrant_not_blank
        CHECK (registered_by IS NULL OR btrim(registered_by) <> '');

ALTER TABLE party_commercial.customer_account_registration
    ADD COLUMN registered_by text,
    ADD CONSTRAINT customer_account_registration_registrant_not_blank
        CHECK (registered_by IS NULL OR btrim(registered_by) <> '');

ALTER TABLE party_commercial.party_relationship_registration
    ADD COLUMN registered_by text,
    ADD CONSTRAINT party_relationship_registration_registrant_not_blank
        CHECK (registered_by IS NULL OR btrim(registered_by) <> '');

ALTER TABLE party_commercial.legal_entity_profile_revision
    ADD COLUMN registered_by text,
    ADD CONSTRAINT legal_entity_profile_revision_registrant_not_blank
        CHECK (registered_by IS NULL OR btrim(registered_by) <> '');

ALTER TABLE party_commercial.business_party_profile_revision
    ADD COLUMN registered_by text,
    ADD CONSTRAINT business_party_profile_revision_registrant_not_blank
        CHECK (registered_by IS NULL OR btrim(registered_by) <> '');
