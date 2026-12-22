-- 协议与业务范围沿用编号规则。原有版本和审批稿只登记已占用编号，不改标识。
INSERT INTO document_numbering.master_kind(kind,space,prefix,width) VALUES
 ('SUPPLIER_AGREEMENT','SUPPLIER_AGREEMENT','SA',6),
 ('COMMERCIAL_SCOPE','COMMERCIAL_SCOPE','SC',6);

ALTER TABLE party_commercial.commercial_scope_name ADD COLUMN registered_by text;
INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT tenant_id,'COMMERCIAL_SCOPE',ref,'COMMERCIAL_SCOPE',statement_timestamp()
FROM (
 SELECT tenant_id,scope_ref AS ref FROM party_commercial.commercial_scope_name
 UNION
 SELECT tenant_id,scope_ref AS ref FROM party_commercial.commercial_version
 UNION
 SELECT tenant_id,scope_ref AS ref FROM party_commercial.publication_draft
 UNION
 SELECT tenant_id,agreement_scope_ref AS ref FROM party_commercial.supplier_agreement
 UNION
 SELECT tenant_id,policy_scope_ref AS ref FROM party_commercial.commercial_price_policy
 UNION
 SELECT tenant_id,pricing_scope_ref AS ref FROM party_commercial.customer_contract_sell_price_source
 UNION
 SELECT tenant_id,scope_ref AS ref FROM party_commercial.customer_service_rule
 UNION
 SELECT tenant_id,scope_ref AS ref FROM party_commercial.acceptance_rule_package
) AS scopes ON CONFLICT DO NOTHING;
-- 业务可先引用范围再补名称。批文、审批稿及正文中单独声明的范围同样占用编号。
CREATE TRIGGER track_commercial_scope AFTER INSERT ON party_commercial.commercial_scope_name
 FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('COMMERCIAL_SCOPE','scope_ref');
CREATE TRIGGER track_commercial_scope AFTER INSERT ON party_commercial.commercial_version
 FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('COMMERCIAL_SCOPE','scope_ref');
CREATE TRIGGER track_commercial_scope AFTER INSERT OR UPDATE OF scope_ref ON party_commercial.publication_draft
 FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('COMMERCIAL_SCOPE','scope_ref');
CREATE TRIGGER track_commercial_scope AFTER INSERT ON party_commercial.supplier_agreement
 FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('COMMERCIAL_SCOPE','agreement_scope_ref');
CREATE TRIGGER track_commercial_scope AFTER INSERT ON party_commercial.commercial_price_policy
 FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('COMMERCIAL_SCOPE','policy_scope_ref');
CREATE TRIGGER track_commercial_scope AFTER INSERT ON party_commercial.customer_contract_sell_price_source
 FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('COMMERCIAL_SCOPE','pricing_scope_ref');
CREATE TRIGGER track_commercial_scope AFTER INSERT ON party_commercial.customer_service_rule
 FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('COMMERCIAL_SCOPE','scope_ref');
CREATE TRIGGER track_commercial_scope AFTER INSERT ON party_commercial.acceptance_rule_package
 FOR EACH ROW EXECUTE FUNCTION document_numbering.record_master_code('COMMERCIAL_SCOPE','scope_ref');

ALTER TABLE party_commercial.supplier_agreement ADD COLUMN profile jsonb;
INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
SELECT DISTINCT tenant_id, 'SUPPLIER_AGREEMENT', object_id,
    document_numbering.master_series('SUPPLIER_AGREEMENT',object_id), statement_timestamp()
FROM party_commercial.commercial_version WHERE object_kind=3
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_agreement_code AFTER INSERT ON party_commercial.commercial_version
    FOR EACH ROW WHEN (NEW.object_kind=3) EXECUTE FUNCTION document_numbering.record_master_code('SUPPLIER_AGREEMENT','object_id');

-- 手填协议编号在提交审批时就占用，尚未发布的稿件也不能再次分配给新协议。
INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,drafted_at)
SELECT tenant_id, 'SUPPLIER_AGREEMENT', object_id, 'SUPPLIER_AGREEMENT', min(submitted_at)
FROM party_commercial.publication_draft WHERE object_kind=3
GROUP BY tenant_id,object_id
ON CONFLICT DO NOTHING;

CREATE TRIGGER track_agreement_code AFTER INSERT ON party_commercial.publication_draft
    FOR EACH ROW WHEN (NEW.object_kind=3)
    EXECUTE FUNCTION document_numbering.record_master_code('SUPPLIER_AGREEMENT','object_id','draft');
ALTER TABLE party_commercial.publication_draft ADD COLUMN publisher_ref text;

-- 退回不覆盖原提交或审批历史。更正后仍使用同一份待批准稿的编号与版本。
ALTER TABLE party_commercial.publication_draft
 ADD COLUMN return_reason text,
 ADD COLUMN returned_by text,
 ADD COLUMN returned_at timestamptz;
CREATE TABLE party_commercial.supplier_agreement_event (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL,
  object_id text NOT NULL,
  version_label text NOT NULL,
  action text NOT NULL,
  actor text NOT NULL,
  occurred_at timestamptz NOT NULL,
  reason text
);
CREATE INDEX supplier_agreement_event_history ON party_commercial.supplier_agreement_event(tenant_id,object_id,version_label,sequence);
CREATE FUNCTION party_commercial.note_supplier_decision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE act text; person text; stamp timestamptz;
BEGIN
 IF NEW.return_reason IS NOT NULL THEN
    act:='RETURNED'; person:=NEW.returned_by; stamp:=NEW.returned_at;
 ELSIF NEW.published_at IS NOT NULL THEN
    act:='PUBLISHED'; person:=NEW.publisher_ref; stamp:=NEW.published_at;
 ELSIF NEW.approved_at IS NOT NULL THEN
    act:='APPROVED'; person:=NEW.approver_ref; stamp:=NEW.approved_at;
 ELSE
    act:='SUBMITTED'; person:=NEW.submitter_ref; stamp:=NEW.submitted_at;
 END IF;
 INSERT INTO party_commercial.supplier_agreement_event (tenant_id,object_id,version_label,action,actor,occurred_at,reason)
 VALUES(NEW.tenant_id,NEW.object_id,NEW.version_label,act,coalesce(person,''),stamp,NEW.return_reason);
 RETURN NEW;
END $$;
CREATE TRIGGER supplier_decision AFTER INSERT OR UPDATE ON party_commercial.publication_draft
 FOR EACH ROW WHEN (NEW.object_kind=3) EXECUTE FUNCTION party_commercial.note_supplier_decision();
-- 同版本只能提前终止一次。保留原合同、审批、价格与履约事实。
CREATE UNIQUE INDEX one_agreement_termination ON party_commercial.supplier_agreement_event(tenant_id,object_id,version_label)
 WHERE action='TERMINATED';
