-- 原先无当前有效路由的复核比出几条一样便宜的，挂一份改路建议，由授权角色从候选里择一（PAR-NET-16「不得任选」）。
--
-- 这条线没有被复核的计划，所以建议所在的复核行没有 reviewed_plan，决定行也没有 original_plan：填上一份早已离场的计划会把
-- 替代关系说错。其余形状照旧：建议在场必是`仅建议`且候选可用，没有建议就没有改路判定。判定在哪些结论上能在场由各结论的
-- 形状约束逐个说全，原先单独那一条「判定在场必有被复核计划」不再成立，拆掉。

ALTER TABLE network_routing.route_reassessment
    DROP CONSTRAINT route_reassessment_reroute_on_reviewed_plan;

ALTER TABLE network_routing.route_reassessment
    DROP CONSTRAINT route_reassessment_lapsed_shape;

ALTER TABLE network_routing.route_reassessment
    ADD CONSTRAINT route_reassessment_lapsed_shape
    CHECK (conclusion <> 'PLAN_LAPSED' OR (
        new_plan IS NULL AND decision IS NULL
        AND ((reviewed_plan IS NOT NULL AND lapse_basis IS NOT NULL)
             OR (reviewed_plan IS NULL AND lapse_basis IS NULL
                 AND (suggestion IS NULL) = (reroute_state IS NULL)
                 AND (suggestion IS NULL
                      OR (reroute_state = 'SUGGESTION_ONLY'
                          AND candidate_state IS NOT DISTINCT FROM 'CANDIDATES_AVAILABLE'))))));

-- 空着即那份建议没有被复核的计划。非空时「换了版本」与「不留空白」两条 CHECK 照旧管。
ALTER TABLE network_routing.authorized_reroute_decision
    ALTER COLUMN original_plan DROP NOT NULL;
