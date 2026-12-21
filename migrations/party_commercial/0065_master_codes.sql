-- 历史版本和停用记录均保留占号。只移交编码，原有引用保持不变。

INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT DISTINCT tenant_id, 'BUSINESS_PARTY', party_id,
    document_numbering.master_series('BUSINESS_PARTY',party_id), statement_timestamp()
FROM party_commercial.business_party_registration
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_master_code AFTER INSERT ON party_commercial.business_party_registration
    FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('BUSINESS_PARTY','party_id');

INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT DISTINCT tenant_id, 'LEGAL_ENTITY', legal_entity_id,
    document_numbering.master_series('LEGAL_ENTITY',legal_entity_id), statement_timestamp()
FROM party_commercial.legal_entity_registration
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_master_code AFTER INSERT ON party_commercial.legal_entity_registration
    FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('LEGAL_ENTITY','legal_entity_id');

INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT DISTINCT tenant_id, 'CUSTOMER_ACCOUNT', account_id,
    document_numbering.master_series('CUSTOMER_ACCOUNT',account_id), statement_timestamp()
FROM party_commercial.customer_account_registration
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_master_code AFTER INSERT ON party_commercial.customer_account_registration
    FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('CUSTOMER_ACCOUNT','account_id');

INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT DISTINCT tenant_id, 'CHANNEL_PRODUCT', channel_product_id,
    document_numbering.master_series('CHANNEL_PRODUCT',channel_product_id), statement_timestamp()
FROM party_commercial.channel_product_registration
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_master_code AFTER INSERT ON party_commercial.channel_product_registration
    FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('CHANNEL_PRODUCT','channel_product_id');

INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT DISTINCT tenant_id, 'SERVICE_PRODUCT', object_id,
    document_numbering.master_series('SERVICE_PRODUCT',object_id), statement_timestamp()
FROM party_commercial.commercial_version WHERE object_kind=1
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_master_code AFTER INSERT ON party_commercial.commercial_version
    FOR EACH ROW WHEN (NEW.object_kind=1) EXECUTE FUNCTION document_numbering.record_master_code('SERVICE_PRODUCT','object_id');

-- 手填产品编码在提交审批时就占用，尚未发布的稿件也不能再次分配给新产品。
INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,drafted_at)
SELECT tenant_id, 'SERVICE_PRODUCT', object_id, 'SERVICE_PRODUCT', min(submitted_at)
FROM party_commercial.publication_draft WHERE object_kind=1
GROUP BY tenant_id,object_id
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_master_code AFTER INSERT ON party_commercial.publication_draft
    FOR EACH ROW WHEN (NEW.object_kind=1)
    EXECUTE FUNCTION document_numbering.record_master_code('SERVICE_PRODUCT','object_id','draft');
