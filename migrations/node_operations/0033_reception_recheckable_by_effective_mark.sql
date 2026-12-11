-- 补录货物上的号码（node-operations「补录货物上的号码」）之后，按号找待重核的待识别比的是此刻该问的号：补录过取来源文档里补录的号，
-- 没补录取原样扫到的号。补录随追加的那一版写进来源文档（NRS-4 多 supplementary_mark 一格，只在补录过时有键），原号不改。
--
-- 只重建 reception_recheckable_by_mark 这一本索引，部分条件照迁移 0012 不动，键从原号的 md5 换成此刻该问的号的 md5；查的一方
-- （FindRecheckableByMark）用逐字同形的表达式，规划器才认得出。不动表形状与约束，不改写任何一行：没补录的行两个表达式取值相同。
DROP INDEX node_operations.reception_recheckable_by_mark;

CREATE INDEX reception_recheckable_by_mark
    ON node_operations.reception (tenant_id, md5(COALESCE(source_document ->> 'supplementary_mark', source_document ->> 'mark')))
    WHERE kind = 'PENDING_IDENTIFICATION'
      AND (NOT identity_conflict OR identity_conflict_cause = 'AMBIGUITY_ONLY')
      AND source_document IS NOT NULL;
