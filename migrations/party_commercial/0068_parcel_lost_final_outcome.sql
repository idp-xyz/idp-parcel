-- 终局规则声明的责任结果加一格 PARCEL_LOST（货物丢失）：与服务终止分开声明，规则包可以给两者不同的终局类型。
-- 只放宽可选值，不预填任何行：没声明的规则包，丢失照旧形不成终局。

ALTER TABLE party_commercial.final_rule_declaration
    DROP CONSTRAINT final_rule_declaration_closed_set,
    ADD CONSTRAINT final_rule_declaration_closed_set
        CHECK (outcome IN (
            'EFFECTIVE_DELIVERY',
            'RETURN_COMPLETED',
            'SERVICE_TERMINATED',
            'REGULATORY_DISPOSITION',
            'LABEL_SERVICE_COMPLETED',
            'LABEL_SERVICE_FAILED',
            'PARCEL_LOST'
        ));
