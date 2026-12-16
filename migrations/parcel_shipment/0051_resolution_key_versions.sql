-- 客户账户的接单依据（解析键）按版本登记：改口径登新一版，旧版留着。
--
-- 此前一个账户一行、登下不改。货主换签约公司、加一种必需依据或换结算费用范围都是常有的事，改不了就只能另开账户，
-- 而运单、合同与对账都挂在账户上。改成一版一行之后：
--
--   - 第一版没有起用时刻（effective_from 为空）：从来都按它办。既有的行都是第一版。
--   - 之后每一版必须说从什么时刻提交的委托起用它。可以早于登记时刻：登错的口径要连同还没接受的委托一起改过来。
--   - 同一时刻有几版都已起用时，版本号大的那一版作数：后登的从它的起用时刻起盖住先登的，排错的将来版本因此也改得了。
--   - 已接受的委托不受后来登的版本影响：按接受决定那一刻已登记的版本找，registered_at 因此参与选版。
--
-- anchor_at 删掉：选商业版本的时刻一律取该次提交的来源发生时间（dox/decisions.md「对客报价」），这一列从来没有生产调用读过。
-- anchor_policy_version 留着：它进解析标识的指纹，既有的行换掉它会让正在判断的委托解出另一份标识。
--
-- registered_by 是登记人（认证出的操作者引用）；受控 CLI 登的与既有的行没有，为空。

ALTER TABLE parcel_shipment.commercial_resolution_key_registration
    ADD COLUMN version        integer     NOT NULL DEFAULT 1,
    ADD COLUMN effective_from timestamptz,
    ADD COLUMN registered_by  text,
    DROP COLUMN anchor_at;

ALTER TABLE parcel_shipment.commercial_resolution_key_registration
    ALTER COLUMN version DROP DEFAULT;

ALTER TABLE parcel_shipment.commercial_resolution_key_registration
    DROP CONSTRAINT commercial_resolution_key_registration_pkey;

ALTER TABLE parcel_shipment.commercial_resolution_key_registration
    ADD CONSTRAINT commercial_resolution_key_registration_pkey
        PRIMARY KEY (tenant_id, customer_account_id, version),
    ADD CONSTRAINT commercial_resolution_key_registration_version_start
        CHECK (version >= 1 AND (version = 1) = (effective_from IS NULL)),
    ADD CONSTRAINT commercial_resolution_key_registration_registrant_not_blank
        CHECK (registered_by IS NULL OR btrim(registered_by) <> '');
