-- 客户合同与各类商业规则的编号由系统排，做法同服务产品与供应商协议。原有版本和审批稿只登记已占用编号，不改标识。
-- 接受前财务控制声明与判断时点没有自己的编号（随合同、随规则包），不在其中。
INSERT INTO document_numbering.master_kind(kind,space,prefix,width) VALUES
 ('CUSTOMER_CONTRACT','CUSTOMER_CONTRACT','CC',6),
 ('ACCEPTANCE_RULE_PACKAGE','ACCEPTANCE_RULE_PACKAGE','RP',6),
 ('PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY','PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY','FC',6),
 ('PRICE_RULE','PRICE_RULE','PP',6),
 ('SETTLEMENT_POLICY','SETTLEMENT_POLICY','ST',6),
 ('CREDIT_POLICY','CREDIT_POLICY','CR',6),
 ('AUTHORIZATION_RULE','AUTHORIZATION_RULE','AU',6),
 ('CUSTOMER_SERVICE_RULE','CUSTOMER_SERVICE_RULE','SR',6);

-- 左列是 object_kind 的取值。手填的编号在提交审批时就占用，尚未发布的稿件也不能再分配给别的对象。
DO $$
DECLARE item record;
BEGIN
 FOR item IN SELECT * FROM (VALUES
   (2,'CUSTOMER_CONTRACT'),
   (4,'ACCEPTANCE_RULE_PACKAGE'),
   (5,'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY'),
   (6,'PRICE_RULE'),
   (7,'SETTLEMENT_POLICY'),
   (8,'CREDIT_POLICY'),
   (9,'AUTHORIZATION_RULE'),
   (10,'CUSTOMER_SERVICE_RULE')) AS kinds(number,name)
 LOOP
   INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at)
   SELECT DISTINCT tenant_id,item.name,object_id,item.name,statement_timestamp()
     FROM party_commercial.commercial_version WHERE object_kind=item.number
   ON CONFLICT DO NOTHING;
   INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,drafted_at)
   SELECT tenant_id,item.name,object_id,item.name,min(submitted_at)
     FROM party_commercial.publication_draft WHERE object_kind=item.number
    GROUP BY tenant_id,object_id
   ON CONFLICT DO NOTHING;
   EXECUTE format('CREATE TRIGGER track_kind_%1$s_code AFTER INSERT ON party_commercial.commercial_version
     FOR EACH ROW WHEN (NEW.object_kind=%1$s) EXECUTE FUNCTION document_numbering.record_master_code(%2$L,''object_id'')', item.number, item.name);
   EXECUTE format('CREATE TRIGGER track_kind_%1$s_code AFTER INSERT ON party_commercial.publication_draft
     FOR EACH ROW WHEN (NEW.object_kind=%1$s) EXECUTE FUNCTION document_numbering.record_master_code(%2$L,''object_id'',''draft'')', item.number, item.name);
 END LOOP;
END $$;
