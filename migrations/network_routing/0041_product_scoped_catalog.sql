-- 产品挑线：线路版本与路由策略版本的适用范围由一格改成一组，三本判断册各记这次判断采用的服务产品。
--
-- 适用范围的每一项是一个服务目的（判断键上那一格，等于这一形态的全部产品）或一个服务产品身份。哪一项算覆盖这次判断归
-- 折叠层：范围里有这次的服务目的，或有委托采用的服务产品。库面只守形：至少一项、项不空、不重复。存量行原样搬成一项，
-- 含义不变——登成服务目的的线路照旧对该形态的全部产品适用。
--
-- 服务产品记在初始路由、未形成登记与可达性判断三本册上：复核、并列裁决、改路决定与可达性重校都按这件包裹当初采用的产品
-- 圈线路，不另去商业侧重问。可空：这一列落地之前的行没有它，那时的判断只认登成服务目的的线路与策略，读回照旧按那个口径。

-- PostgreSQL 不允许 CHECK 含子查询，逐项核对只能包进 IMMUTABLE 函数。
CREATE FUNCTION network_routing.applicable_scopes_well_formed(scopes text[])
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
    SELECT cardinality(scopes) >= 1
       AND NOT EXISTS (
           SELECT 1
             FROM unnest(scopes) AS item(scope)
            WHERE item.scope IS NULL OR btrim(item.scope) = ''
       )
       AND cardinality(scopes) = (
           SELECT count(DISTINCT item.scope)
             FROM unnest(scopes) AS item(scope)
       );
$$;

ALTER TABLE network_routing.line_version
    ADD COLUMN applicable_scopes text[];

UPDATE network_routing.line_version
   SET applicable_scopes = ARRAY[applicable_scope];

ALTER TABLE network_routing.line_version
    ALTER COLUMN applicable_scopes SET NOT NULL,
    DROP CONSTRAINT line_version_not_blank,
    ADD CONSTRAINT line_version_not_blank
        CHECK (
            btrim(tenant_id) <> ''
            AND btrim(line_code) <> ''
            AND btrim(business_timezone) <> ''
        ),
    ADD CONSTRAINT line_version_applicable_scopes_well_formed
        CHECK (network_routing.applicable_scopes_well_formed(applicable_scopes)),
    DROP COLUMN applicable_scope;

ALTER TABLE network_routing.route_strategy_version
    ADD COLUMN applicable_scopes text[];

UPDATE network_routing.route_strategy_version
   SET applicable_scopes = ARRAY[applicable_scope];

ALTER TABLE network_routing.route_strategy_version
    ALTER COLUMN applicable_scopes SET NOT NULL,
    DROP CONSTRAINT route_strategy_version_not_blank,
    ADD CONSTRAINT route_strategy_version_not_blank
        CHECK (
            btrim(tenant_id) <> ''
            AND btrim(strategy_code) <> ''
        ),
    ADD CONSTRAINT route_strategy_version_applicable_scopes_well_formed
        CHECK (network_routing.applicable_scopes_well_formed(applicable_scopes)),
    DROP COLUMN applicable_scope;

ALTER TABLE network_routing.initial_route
    ADD COLUMN service_product text,
    ADD CONSTRAINT initial_route_service_product_not_blank
        CHECK (service_product IS NULL OR btrim(service_product) <> '');

ALTER TABLE network_routing.initial_route_not_formed
    ADD COLUMN service_product text,
    ADD CONSTRAINT initial_route_not_formed_service_product_not_blank
        CHECK (service_product IS NULL OR btrim(service_product) <> '');

ALTER TABLE network_routing.reachability_judgment
    ADD COLUMN service_product text,
    ADD CONSTRAINT reachability_judgment_service_product_not_blank
        CHECK (service_product IS NULL OR btrim(service_product) <> '');
