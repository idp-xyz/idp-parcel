-- 门禁目录的一行明说「这一步受不受门禁」（2026-12-09 用户定，见 dox/decisions.md「关务与贸易合规」）。此前「登了目录、
-- 没有任何前置条件」折成不适用，准入因此答不受门禁，海关放没放行都放过；改为登了目录即受门禁，没有前置条件时只看放行，
-- 不受门禁要在目录上明说。
--
-- 存量安全：照旧读法回填。旧读法下折成不适用的，只有「没有逐项认定、税费付款与毛重差异两条规则都在且都不构成前置条件」
-- 那些行，它们回填成不受门禁；其余行旧读法本就受门禁或停在规则未配置，新读法同答，不动。
ALTER TABLE customs_compliance.gate_condition_catalog
    ADD COLUMN not_guarded boolean NOT NULL DEFAULT false;

UPDATE customs_compliance.gate_condition_catalog AS catalog
   SET not_guarded = true
 WHERE NOT EXISTS (
           SELECT 1 FROM customs_compliance.gate_condition_finding AS finding
            WHERE finding.tenant_id = catalog.tenant_id AND finding.scope_ref = catalog.scope_ref
              AND finding.action = catalog.action AND finding.boundary_ref = catalog.boundary_ref)
   AND EXISTS (
           SELECT 1 FROM customs_compliance.gate_condition_duty_payment_rule AS duty
            WHERE duty.tenant_id = catalog.tenant_id AND duty.scope_ref = catalog.scope_ref
              AND duty.action = catalog.action AND duty.boundary_ref = catalog.boundary_ref
              AND duty.not_a_precondition)
   AND EXISTS (
           SELECT 1 FROM customs_compliance.gate_condition_weight_discrepancy_rule AS weight
            WHERE weight.tenant_id = catalog.tenant_id AND weight.scope_ref = catalog.scope_ref
              AND weight.action = catalog.action AND weight.boundary_ref = catalog.boundary_ref
              AND weight.not_a_precondition);
