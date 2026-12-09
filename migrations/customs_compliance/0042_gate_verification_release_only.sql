-- 登了门禁目录、放行之外没有别的前提时，这一步只等海关放行：核对结论记满足，前置条件清单为空（2026-12-09 用户定，见
-- dox/decisions.md「关务与贸易合规」）。原约束只许不适用不带前置条件，这样一份核对写不进来，放行检查答此刻写不进。
-- 满足而清单为空可复核：它说的就是「目录在、除放行外无前提」，指纹另取一个固定值与有认定的各版分开。
ALTER TABLE customs_compliance.gate_verification
    DROP CONSTRAINT gate_verification_preconditions_shape,
    ADD CONSTRAINT gate_verification_preconditions_shape
        CHECK (
            jsonb_typeof(preconditions) = 'array'
            AND (conclusion IN ('NOT_APPLICABLE', 'MET') OR jsonb_array_length(preconditions) >= 1)
        );
