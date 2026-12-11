-- 初始路由停在「候选成本待判断」时各待判断候选的头一处缺口：哪一段、为什么（没挂计价依据、没有包裹事实、卡要的那一格
-- 这一段没有、计价侧答待判断、各段币种不齐）、按哪张卡、计价侧交回的问题码。没有它，这一格只剩一个原因码，「没定出路线」
-- 册说不出该去登什么。
--
-- 只在 CANDIDATE_COSTS_PENDING 一格上可以有；可空，这一列落地之前停住的行没有它，照旧合法。其余各格一律不带，与
-- 0025 逐原因钉住在场件同一条纪律。

ALTER TABLE network_routing.initial_route_not_formed
    ADD COLUMN pending_costs jsonb;

ALTER TABLE network_routing.initial_route_not_formed
    ADD CONSTRAINT initial_route_not_formed_pending_costs_by_reason
        CHECK (pending_costs IS NULL OR reason = 'CANDIDATE_COSTS_PENDING');
