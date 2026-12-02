-- 外部标识关联按（租户，包裹）查：运输履约拿包裹问「渠道给它签发过哪些包裹件号、各自适用与否」
-- （ports.ParcelChannelNumberView）。external_identifier_relation_by_number 按号码、external_identifier_relation_by_basis
-- 按形成依据，都接不住这一问。

CREATE INDEX external_identifier_relation_by_parcel
    ON parcel_shipment.external_identifier_relation (tenant_id, object_ref);
