-- 邀请未被接受前不建操作者、不发权限。链接和收件邮箱只存摘要，结束后清掉待授予清单。
CREATE TABLE access_identity.member_invitation (
    invitation_id text PRIMARY KEY,
    tenant_id text NOT NULL,
    issuer text NOT NULL,
    invited_by text NOT NULL,
    display_name text,
    basis_ref text,
    secret_digest text UNIQUE,
    mailbox_digest text,
    provider_invitation text,
    grant_plan jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    closed_at timestamptz,
    closed_by text,
    disposition text CHECK (disposition IN ('ACCEPTED', 'CANCELLED', 'EXPIRED')),
    FOREIGN KEY (issuer, invited_by, tenant_id) REFERENCES access_identity.operator (issuer, subject, tenant_id),
    CHECK ((closed_at IS NULL AND disposition IS NULL AND grant_plan IS NOT NULL
            AND display_name IS NOT NULL AND basis_ref IS NOT NULL AND secret_digest IS NOT NULL
            AND mailbox_digest IS NOT NULL AND provider_invitation IS NOT NULL)
        OR (closed_at IS NOT NULL AND disposition IS NOT NULL AND grant_plan IS NULL
            AND display_name IS NULL AND basis_ref IS NULL AND secret_digest IS NULL
            AND mailbox_digest IS NULL AND provider_invitation IS NULL))
);

CREATE UNIQUE INDEX member_invitation_pending ON access_identity.member_invitation
    (tenant_id, issuer, mailbox_digest) WHERE closed_at IS NULL;
