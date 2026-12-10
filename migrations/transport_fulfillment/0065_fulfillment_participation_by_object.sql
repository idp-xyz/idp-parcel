-- 按载运对象反查它进过哪些实际履约段（运单旅程的计划段与运输段对照按 object 点名读参与册）。主键与两道部分唯一索引都从段出发，
-- 这份索引从对象出发。

CREATE INDEX fulfillment_participation_by_object
    ON transport_fulfillment.fulfillment_participation (tenant_id, object_ref);
