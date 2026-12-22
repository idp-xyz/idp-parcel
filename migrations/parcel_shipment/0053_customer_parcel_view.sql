-- 包裹归哪个客户账户：托运发布给别的上下文读的只读视图。各上下文的运营查阅按客户收窄时读它，不读 shipment_request 本身，
-- 那张表怎么存包裹因此仍是托运自己的事。

CREATE VIEW parcel_shipment.customer_parcel AS
SELECT request.tenant_id,
       request.customer_account_id AS owner_account,
       parcel.parcel_id            AS owned_parcel
  FROM parcel_shipment.shipment_request AS request
 CROSS JOIN LATERAL unnest(request.declared_parcel_ids) AS parcel(parcel_id);
