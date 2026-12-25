-- 算一张清关单轮到哪一步，要按提交版本找技术回执，要从带冲突标记的海关结果找起：两处都没有对得上的索引，回执与结果多了以后每一页都
-- 要整本扫。
CREATE INDEX technical_receipt_by_attempt
    ON customs_compliance.technical_receipt (tenant_id, version_id, sequence, received_at);

CREATE INDEX external_result_in_conflict
    ON customs_compliance.external_result (tenant_id, submission_version)
    WHERE layer_conflict;
