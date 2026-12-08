-- 渠道择优取数登记不再登被授权人（dox/decisions.md「渠道账号归谁用」）。
--
-- 账号该授给谁，由这一票受理时解析出的责任法人定，择优翻译时从闭包读出、经法人册换成参与方去核授权。登记上另有一格
-- 被授权人，同一件事就有了两处权威：它能与合同不一致，一个商业范围下两个法人各签的线路也只能择优其中一条。
--
-- 旧值不迁到别处：它不是任何判断的依据了，留着只会被当成还在起作用。修订本身照旧只增，删掉的只是这一列。

ALTER TABLE parcel_shipment.channel_selection_sourcing
    DROP CONSTRAINT channel_selection_sourcing_filled;

ALTER TABLE parcel_shipment.channel_selection_sourcing
    DROP COLUMN grantee;

ALTER TABLE parcel_shipment.channel_selection_sourcing
    ADD CONSTRAINT channel_selection_sourcing_filled
        CHECK (btrim(tenant_id) <> '' AND btrim(scope_ref) <> '' AND btrim(pricing_scope) <> ''
               AND btrim(registered_by) <> '' AND revision > 0
               AND jsonb_typeof(allowed_channels) = 'array' AND jsonb_typeof(candidates) = 'array');
