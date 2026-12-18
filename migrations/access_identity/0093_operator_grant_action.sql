-- 在线授权与其经办记录同事务追加。原始授予、撤销和生效区间保持不变，旧记录不推定操作人。
CREATE TABLE access_identity.operator_grant_action (
    tenant_id text NOT NULL,
    grant_id text NOT NULL,
    action_kind text NOT NULL,
    revision integer NOT NULL,
    actor_issuer text NOT NULL,
    actor_subject text NOT NULL,
    batch_id text NOT NULL,
    basis_ref text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    sequence_no bigint GENERATED ALWAYS AS IDENTITY,
    PRIMARY KEY (tenant_id, grant_id, action_kind, revision),
    UNIQUE (tenant_id, grant_id, action_kind, batch_id),
    FOREIGN KEY (tenant_id, grant_id)
        REFERENCES access_identity.operator_grant (tenant_id, grant_id),
    FOREIGN KEY (actor_issuer, actor_subject, tenant_id)
        REFERENCES access_identity.operator (issuer, subject, tenant_id),
    CHECK ((action_kind IN ('GRANT', 'REVOKE') AND revision = 0)
        OR (action_kind = 'CORRECT' AND revision > 0)),
    CHECK (btrim(basis_ref) <> '')
);
