-- 审核通过一段之前，要问「各张账单已经凭这一版预期成本形成了多少审核应付」；撤下一笔承运商调整成本之前，要问「有没有
-- 审核应付依着它」。两问都按（租户，预期成本版本）找应付，这一对列上原来没有索引。
--
-- 只多一条可走的路；不改任何列与行，也不种任何租户的行。

CREATE INDEX audited_payable_by_expected_version
    ON settlement_accounting.audited_payable (tenant_id, expected_version);
