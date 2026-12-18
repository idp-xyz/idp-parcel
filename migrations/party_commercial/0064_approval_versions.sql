-- 原始记录保留为第一版。旧登记口只能尝试写第一版。新版本在获准且到达生效时刻后接替。
ALTER TABLE party_commercial.publication_approval_duty_rule
    DROP CONSTRAINT publication_approval_duty_rule_pkey,
    ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    ADD COLUMN state text NOT NULL DEFAULT 'APPROVED' CHECK (state IN ('APPROVED','PENDING','REJECTED','CANCELLED')),
    ADD COLUMN effective_at timestamptz NOT NULL DEFAULT '-infinity',
    ADD COLUMN events jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(events) = 'array'),
    ADD PRIMARY KEY (tenant_id, revision);

CREATE VIEW party_commercial.active_publication_approval_duty_rule AS
    SELECT DISTINCT ON (tenant_id) *
      FROM party_commercial.publication_approval_duty_rule
     WHERE state = 'APPROVED' AND effective_at <= statement_timestamp()
     ORDER BY tenant_id, revision DESC;

ALTER TABLE party_commercial.publication_draft ADD COLUMN approval_revision integer CHECK (approval_revision > 0);
