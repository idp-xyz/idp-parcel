-- 关闭核对的一项义务按适用起点分版本（2026-12-09 用户定，见 dox/decisions.md「关务与贸易合规」）。原键（租户，清关单，
-- 义务）一项一行、不可改：登成未解决之后放行回执到了也登不成已了结，那张清关单就永远关不了。改为键带适用起点，
-- 后登的一版从它的起点起顶替前一版；截点盘点取起点不晚于截点的最新一版。存量每项一行，换键不动数据。
ALTER TABLE customs_compliance.closure_obligation_item
    DROP CONSTRAINT closure_obligation_item_pkey,
    ADD CONSTRAINT closure_obligation_item_pkey
        PRIMARY KEY (tenant_id, case_ref, obligation, applies_from);
