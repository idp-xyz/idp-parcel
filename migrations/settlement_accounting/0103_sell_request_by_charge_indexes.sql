-- 客户费用册按费用找它是哪件货的：一次评价形成的其余几笔早有按费用的索引，首笔记在请求行上，没有索引时每一笔费用都要扫全册请求。
CREATE INDEX sell_evaluation_request_by_charge
    ON settlement_accounting.sell_evaluation_request (tenant_id, customer_charge_id)
    WHERE customer_charge_id IS NOT NULL;
CREATE INDEX shipment_sell_evaluation_request_by_charge
    ON settlement_accounting.shipment_sell_evaluation_request (tenant_id, customer_charge_id)
    WHERE customer_charge_id IS NOT NULL;
