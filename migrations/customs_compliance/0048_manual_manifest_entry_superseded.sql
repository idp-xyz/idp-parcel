-- 承运商系统的舱单声明取代人录的引用，要两样依据，都补在这里。
--
-- 留痕上记人当时录的内容与被取代的时刻：引用一份舱单只有一行，取代之后人录的那一份只剩留痕。既有留痕只有仍是在册那一版的
-- 补得出内容，其余的内容早已不在引用上，留空；留空的不会再被取代。
--
-- 引用上记承运商系统有没有完整声明过这份舱单（首登口送来过一份，与在册相同也算）。人录之后承运商只送版本推进的，程序与方向
-- 仍是人录的，不能当成它声明过。既有行只有「人工首登、之后没动过」这一种确知没声明过，其余按声明过算，不放宽取代。

ALTER TABLE customs_compliance.external_manifest_manual_entry
    ADD COLUMN superseded_at     timestamptz,
    ADD COLUMN entered_procedure text,
    ADD COLUMN entered_direction text,
    ADD COLUMN entered_scope     text;

UPDATE customs_compliance.external_manifest_manual_entry AS entry
   SET entered_procedure = m.procedure_ref, entered_direction = m.direction, entered_scope = m.scope_ref
  FROM customs_compliance.external_manifest_reference AS m
 WHERE m.tenant_id = entry.tenant_id AND m.carrier_ref = entry.carrier_ref AND m.manifest_id = entry.manifest_id
   AND m.version_id = entry.version_id AND m.accepted_at = entry.entered_at;

ALTER TABLE customs_compliance.external_manifest_manual_entry
    ADD CONSTRAINT external_manifest_manual_entry_content_whole
        CHECK (num_nonnulls(entered_procedure, entered_direction, entered_scope) IN (0, 3)),
    ADD CONSTRAINT external_manifest_manual_entry_superseded_keeps_content
        CHECK (superseded_at IS NULL OR entered_scope IS NOT NULL);

ALTER TABLE customs_compliance.external_manifest_reference
    ADD COLUMN carrier_declared boolean NOT NULL DEFAULT true;

UPDATE customs_compliance.external_manifest_reference AS m
   SET carrier_declared = false
 WHERE m.prior_version IS NULL
   AND EXISTS (SELECT 1 FROM customs_compliance.external_manifest_manual_entry AS entry
                WHERE entry.tenant_id = m.tenant_id AND entry.carrier_ref = m.carrier_ref AND entry.manifest_id = m.manifest_id
                  AND entry.version_id = m.version_id AND entry.entered_at = m.accepted_at);
