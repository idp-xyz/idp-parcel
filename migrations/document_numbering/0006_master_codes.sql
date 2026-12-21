-- 这里仅登记编码占用，不保存业务资料。往来单位的角色共用一个编码空间，后续变更角色不换码。
CREATE TABLE document_numbering.master_kind (
    kind text PRIMARY KEY,
    space text NOT NULL,
    prefix text NOT NULL UNIQUE,
    width integer NOT NULL
);
INSERT INTO document_numbering.master_kind VALUES
    ('LEGAL_ENTITY','LEGAL_ENTITY','LE',4),
    ('BUSINESS_PARTY','BUSINESS_PARTY','BP',6),
    ('CUSTOMER','BUSINESS_PARTY','CUS',6),
    ('SUPPLIER','BUSINESS_PARTY','SUP',6),
    ('CUSTOMER_ACCOUNT','CUSTOMER_ACCOUNT','ACC',6),
    ('WAREHOUSE','WAREHOUSE','WH',4),
    ('SERVICE_PRODUCT','SERVICE_PRODUCT','PRD',6),
    ('CHANNEL_PRODUCT','CHANNEL_PRODUCT','CH',6),
    ('LOGISTICS_NODE','LOGISTICS_NODE','ND',4),
    ('NETWORK_CONNECTION','NETWORK_CONNECTION','CON',4),
    ('NETWORK_LINE','NETWORK_LINE','LN',4),
    ('SERVICE_AREA','SERVICE_AREA','AREA',4),
    ('ROUTE_STRATEGY','ROUTE_STRATEGY','RT',4),
    ('LOCATION_TYPE','LOCATION_TYPE','LT',4),
    ('PACKAGING_MATERIAL','PACKAGING_MATERIAL','PKG',4);

CREATE TABLE document_numbering.master_rule (
    tenant_id text NOT NULL,
    kind text NOT NULL REFERENCES document_numbering.master_kind,
    revision integer NOT NULL CHECK (revision > 0),
    prefix text NOT NULL CHECK (prefix ~ '^[A-Z][A-Z0-9]{0,11}$'),
    width integer NOT NULL CHECK (width BETWEEN 1 AND 12),
    start_sequence bigint NOT NULL CHECK (start_sequence BETWEEN 1 AND 999999999999),
    allow_manual boolean NOT NULL,
    reason text NOT NULL CHECK (btrim(reason) <> ''),
    registered_by text NOT NULL,
    registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id,kind,revision)
);
CREATE INDEX master_rule_prefix ON document_numbering.master_rule(tenant_id,prefix);

CREATE TABLE document_numbering.master_code (
    tenant_id text NOT NULL,
    space text NOT NULL,
    code text NOT NULL,
    kind text NOT NULL REFERENCES document_numbering.master_kind,
    request_id text,
    issued_by text,
    issued_at timestamptz,
    registered_at timestamptz,
    drafted_at timestamptz,
    serial_value bigint GENERATED ALWAYS AS (
        CASE WHEN code ~ '^[A-Z][A-Z0-9]{0,11}-[0-9]{1,12}$' THEN split_part(code,'-',2)::bigint END
    ) STORED,
    PRIMARY KEY (tenant_id,space,code),
    UNIQUE (tenant_id, request_id),
    CHECK ((request_id IS NULL) = (issued_at IS NULL) AND (issued_by IS NULL) = (issued_at IS NULL)),
    CHECK (registered_at IS NOT NULL OR issued_at IS NOT NULL OR drafted_at IS NOT NULL)
);
CREATE INDEX master_code_high ON document_numbering.master_code(tenant_id,(split_part(code,'-',1)),serial_value DESC)
    WHERE serial_value IS NOT NULL;
CREATE INDEX master_code_usage ON document_numbering.master_code(tenant_id,kind,issued_at DESC);

-- 取号、首次手工建档和改规则按同一租户串行。只锁编码登记，不在填写表单期间持锁。
CREATE FUNCTION document_numbering.lock_master_codes(t text) RETURNS void LANGUAGE sql AS $$
    SELECT pg_advisory_xact_lock(hashtextextended('parcel.master-code/' || t, 0))
$$;

-- 已有的客户与供应商编码按旧编码系列统计，身份和角色仍由业务登记册解释。
CREATE FUNCTION document_numbering.master_series(s text, c text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN s='BUSINESS_PARTY' AND c ~ '^CUS-[0-9]+$' THEN 'CUSTOMER'
                WHEN s='BUSINESS_PARTY' AND c ~ '^SUP-[0-9]+$' THEN 'SUPPLIER'
                ELSE s END
$$;

-- 业务册只在实际新增成功时确认占用，包括批量导入与受控命令。更正、重放和停用沿用原码。
CREATE FUNCTION document_numbering.record_master_code() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    t text := NEW.tenant_id;
    s text := TG_ARGV[0];
    fields jsonb := to_jsonb(NEW);
    c text := fields->>TG_ARGV[1];
    draft boolean := TG_NARGS = 3 AND TG_ARGV[2] = 'draft';
    k text;
    registrant text := coalesce(fields->>'registered_by', fields->>'registrant', fields->>'submitter_ref',
        nullif(current_setting('parcel.master_registrant',true),''));
BEGIN
    IF EXISTS (SELECT 1 FROM document_numbering.master_code
        WHERE tenant_id=t AND space=s AND code=c AND registered_at IS NOT NULL) THEN
        RETURN NEW;
    END IF;
    PERFORM document_numbering.lock_master_codes(t);
    -- 身份登记的配套步骤由同一操作者完成，不能用手填方式领走别人的待登记号。
    -- 发布类对象的起草人与发布人可能不同，确认以正式版本为准。
    IF EXISTS (
          SELECT 1 FROM document_numbering.master_code
          WHERE tenant_id=t AND code=c AND (space=s OR (s='BUSINESS_PARTY' AND space='LEGAL_ENTITY'))
            AND registered_at IS NULL AND drafted_at IS NULL AND issued_by IS DISTINCT FROM ('OPERATOR/' || registrant)) THEN
        RAISE EXCEPTION 'master code is reserved' USING ERRCODE='23514', CONSTRAINT='master_code_reserved';
    END IF;
    UPDATE document_numbering.master_code
       SET registered_at=CASE WHEN NOT draft THEN coalesce(registered_at,clock_timestamp()) ELSE registered_at END,
           drafted_at=CASE WHEN draft THEN coalesce(drafted_at,clock_timestamp()) ELSE drafted_at END
        WHERE tenant_id=t AND space=s AND code=c;
    IF FOUND THEN RETURN NEW; END IF;

    -- 自动创建的配套往来单位允许沿用公司已领的编码。
    IF (SELECT allow_manual FROM document_numbering.master_rule
          WHERE tenant_id=t AND kind=s ORDER BY revision DESC LIMIT 1) IS FALSE
       AND NOT (s='BUSINESS_PARTY' AND EXISTS (
           SELECT 1 FROM document_numbering.master_code
           WHERE tenant_id=t AND space='LEGAL_ENTITY' AND code=c AND issued_at IS NOT NULL)) THEN
        RAISE EXCEPTION 'master code must be allocated for %',s USING ERRCODE='23514', CONSTRAINT='master_code_auto_only';
    END IF;
    SELECT d.kind INTO k FROM document_numbering.master_kind d
        LEFT JOIN LATERAL (SELECT prefix FROM document_numbering.master_rule r
            WHERE r.tenant_id=t AND r.kind=d.kind ORDER BY revision DESC LIMIT 1) v ON true
        WHERE d.space=s AND coalesce(v.prefix,d.prefix)=split_part(c,'-',1);
    INSERT INTO document_numbering.master_code(tenant_id,space,code,kind,registered_at,drafted_at)
        VALUES (t,s,c,coalesce(k,document_numbering.master_series(s,c)),
             CASE WHEN NOT draft THEN clock_timestamp() END, CASE WHEN draft THEN clock_timestamp() END);
    RETURN NEW;
END $$;
