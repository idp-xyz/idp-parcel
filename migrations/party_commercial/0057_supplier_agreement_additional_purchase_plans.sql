-- 供应商协议正文另约定的采购价卡：purchase_plan_ref 之外，按声明顺序。渠道商一份协议卖几家承运商的服务、每家各有
-- 价卡，计价输入又不带渠道维，所以一份协议要能约定多张卡。空数组即只约定 purchase_plan_ref 那一张，既有行照旧成立。
--
-- 存成数组列而不另开子表：卡只随正文一次发布固定，不单独增删，也没有自己的属性。

ALTER TABLE party_commercial.supplier_agreement
    ADD COLUMN additional_purchase_plan_refs text[] NOT NULL DEFAULT '{}';

ALTER TABLE party_commercial.supplier_agreement
    ADD CONSTRAINT supplier_agreement_additional_purchase_plans_coherent
        CHECK (
            array_position(additional_purchase_plan_refs, NULL) IS NULL
            AND NOT (purchase_plan_ref = ANY (additional_purchase_plan_refs))
        );
