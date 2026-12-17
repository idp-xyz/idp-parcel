-- 第一次就答「不计费」也进实际履约未形成册。
--
-- 结算按件判直接成本到没到齐，问的是「这一件离段之后，运费有没有一个确定的答复」。形成了有发生项在册，答不形成有本册的未形成；唯独协议
-- 明说不计费、又从没答过未形成的那一件，原先哪里都不留痕，读的人分不出它是「协议说不收」还是「派发还没来得及算」。把它当到齐会在运费
-- 还没算出来时把毛利算高，把它当没到齐又永远等不来。所以这一格从此第一次答就立一条，状态直接是不计费；列待办的那一页只问未形成，照旧
-- 看不见它。
--
-- 从没答过未形成的那一条没有「为什么未形成」可写：reason 可缺，只在状态不是未形成时；那时缺陷与问过的那一版也都空着。已有行不动。
ALTER TABLE transport_fulfillment.actual_fulfillment_unformed
    ALTER COLUMN reason DROP NOT NULL;

ALTER TABLE transport_fulfillment.actual_fulfillment_unformed
    ADD CONSTRAINT actual_fulfillment_unformed_reason_absent_only_when_never_unformed
        CHECK (
            reason IS NOT NULL
            OR (state <> 'UNFORMED' AND commission_revision IS NOT NULL
                AND defect IS NULL AND agreement_object IS NULL AND agreement_version IS NULL)
        );
