-- 历史版本和停用记录均保留占号。只移交编码，原有引用保持不变。

INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT DISTINCT tenant_id, 'LOGISTICS_NODE', node_code,
    document_numbering.master_series('LOGISTICS_NODE',node_code), statement_timestamp()
FROM network_routing.logistics_node_version
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_master_code AFTER INSERT ON network_routing.logistics_node_version
    FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('LOGISTICS_NODE','node_code');

INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT DISTINCT tenant_id, 'NETWORK_CONNECTION', connection_code,
    document_numbering.master_series('NETWORK_CONNECTION',connection_code), statement_timestamp()
FROM network_routing.network_connection_version
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_master_code AFTER INSERT ON network_routing.network_connection_version
    FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('NETWORK_CONNECTION','connection_code');

INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT DISTINCT tenant_id, 'NETWORK_LINE', line_code,
    document_numbering.master_series('NETWORK_LINE',line_code), statement_timestamp()
FROM network_routing.line_version
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_master_code AFTER INSERT ON network_routing.line_version
    FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('NETWORK_LINE','line_code');

INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT DISTINCT tenant_id, 'SERVICE_AREA', area_code,
    document_numbering.master_series('SERVICE_AREA',area_code), statement_timestamp()
FROM network_routing.service_area_version
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_master_code AFTER INSERT ON network_routing.service_area_version
    FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('SERVICE_AREA','area_code');

INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT DISTINCT tenant_id, 'ROUTE_STRATEGY', strategy_code,
    document_numbering.master_series('ROUTE_STRATEGY',strategy_code), statement_timestamp()
FROM network_routing.route_strategy_version
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_master_code AFTER INSERT ON network_routing.route_strategy_version
    FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('ROUTE_STRATEGY','strategy_code');
