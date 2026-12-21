-- 历史版本和停用记录均保留占号。只移交编码，原有引用保持不变。

INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT DISTINCT tenant_id, 'WAREHOUSE', warehouse_code,
    document_numbering.master_series('WAREHOUSE',warehouse_code), statement_timestamp()
FROM warehouse_fulfillment.warehouse_revision
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_master_code AFTER INSERT ON warehouse_fulfillment.warehouse_revision
    FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('WAREHOUSE','warehouse_code');

INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT DISTINCT tenant_id, 'LOCATION_TYPE', location_type_code,
    document_numbering.master_series('LOCATION_TYPE',location_type_code), statement_timestamp()
FROM warehouse_fulfillment.location_type_revision
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_master_code AFTER INSERT ON warehouse_fulfillment.location_type_revision
    FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('LOCATION_TYPE','location_type_code');

INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT DISTINCT tenant_id, 'PACKAGING_MATERIAL', packaging_material_code,
    document_numbering.master_series('PACKAGING_MATERIAL',packaging_material_code), statement_timestamp()
FROM warehouse_fulfillment.packaging_material_revision
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_master_code AFTER INSERT ON warehouse_fulfillment.packaging_material_revision
    FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('PACKAGING_MATERIAL','packaging_material_code');
