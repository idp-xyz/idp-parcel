-- 运单代录添补充这一种（dox/decisions.md「运单代录」）：委托停在等客户补充时，运营照客户的指令原件替客户补上缺的格。
-- 留痕的命令种类因此多一个词；补充与提交、撤回一样不指包裹，包裹那一格的形状约束不用动。

ALTER TABLE parcel_shipment.on_behalf_record
    DROP CONSTRAINT on_behalf_record_kind_closed,
    ADD CONSTRAINT on_behalf_record_kind_closed
        CHECK (command_kind IN ('SUBMISSION', 'WITHDRAWAL', 'PARCEL_CANCELLATION', 'SUPPLEMENT'));
