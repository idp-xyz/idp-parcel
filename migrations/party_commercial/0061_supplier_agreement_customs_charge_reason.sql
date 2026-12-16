-- 供应商协议的收费发生条件多一个原因：报关（CUSTOMS_CLEARANCE）。报关行的钱不跟着哪一段运输走，原来的四个原因都是运输
-- 履约的事实，报关行的协议因此一条也写不上，它的账单就永远没有预期成本可对。报关按申报批次或按件计
-- （domain.quantityFormsByReason），所以数量形也多一格 PER_DECLARATION。
--
-- 两条封闭集只放宽，已有的行都仍成立。

ALTER TABLE party_commercial.supplier_agreement_charge_condition
    DROP CONSTRAINT supplier_agreement_charge_condition_reason_closed;

ALTER TABLE party_commercial.supplier_agreement_charge_condition
    ADD CONSTRAINT supplier_agreement_charge_condition_reason_closed
        CHECK (reason IN ('BOOKING', 'CANCELLATION', 'FAILED_ATTEMPT', 'ACTUAL_FULFILLMENT', 'CUSTOMS_CLEARANCE'));

ALTER TABLE party_commercial.supplier_agreement_charge_condition
    DROP CONSTRAINT supplier_agreement_charge_condition_form_closed;

ALTER TABLE party_commercial.supplier_agreement_charge_condition
    ADD CONSTRAINT supplier_agreement_charge_condition_form_closed
        CHECK (quantity_form IS NULL
               OR quantity_form IN ('PER_SEGMENT', 'PER_PIECE', 'PER_ATTEMPT', 'PER_BOOKING', 'PER_DECLARATION'));
