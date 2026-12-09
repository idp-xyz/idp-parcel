-- 答不出毛利的那一行带上为什么：同是「成本不全」，挂着共享成本、网络服务包裹还没终局、有一段的预期成本还没形成、
-- 有一段还没审出应付，财务要做的事各不相同。原因是封闭的几个词，由派生编排给出，读口原样交出、页面译成话。
--
-- 存量行读作空：那是这一列加上之前写下的答案，下一次派生会照新判据重写。不种任何租户的行。

ALTER TABLE settlement_accounting.direct_operating_disposition
    ADD COLUMN reason text NOT NULL DEFAULT '';
