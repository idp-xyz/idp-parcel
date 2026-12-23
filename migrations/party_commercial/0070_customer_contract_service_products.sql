-- 合同可以写明可用产品：写了，接单时只有这几个产品能用这份合同；没写（NULL）就不限产品，加这一列之前的合同都是这一种。
-- 列在正文父表上而不另立子表：它随正文一次写下、发布后不改，读的地方也总是整组读。每一项非空白与不重复由领域构造门守。
ALTER TABLE party_commercial.customer_contract_content
    ADD COLUMN service_product_ids text[],
    ADD CONSTRAINT customer_contract_content_products_named
        CHECK (service_product_ids IS NULL
            OR (cardinality(service_product_ids) > 0
                AND array_position(service_product_ids, NULL) IS NULL
                AND array_position(service_product_ids, '') IS NULL));
