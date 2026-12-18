package postgres

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	ai "go.idp.xyz/idp-parcel/internal/accessidentity"
)

var _ ai.MemberInvitations = (*OperatorRegistry)(nil)

func (r *OperatorRegistry) IssueInvitation(ctx context.Context, v ai.MemberInvitation) (bool, error) {
	db, err := r.db.RequireExecutor(ctx)
	if err != nil {
		return false, err
	}
	if _, err = db.Exec(ctx, `UPDATE access_identity.member_invitation SET closed_at=now(),disposition='EXPIRED',grant_plan=NULL,display_name=NULL,basis_ref=NULL,mailbox_digest=NULL,secret_digest=NULL,provider_invitation=NULL
 WHERE tenant_id=$1 AND issuer=$2 AND closed_at IS NULL AND expires_at<=now()`, v.Tenant, v.Issuer); err != nil {
		return false, err
	}
	tag, err := db.Exec(ctx, `INSERT INTO access_identity.member_invitation
 (invitation_id,tenant_id,issuer,invited_by,display_name,basis_ref,secret_digest,mailbox_digest,provider_invitation,expires_at,grant_plan)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
		v.ID, v.Tenant, v.Issuer, v.Inviter, v.Name, v.Basis, v.SecretDigest, v.MailboxDigest, v.ProviderInvitation, v.ExpiresAt, v.Plan)
	return tag.RowsAffected() == 1, err
}

func (r *OperatorRegistry) PendingInvitations(ctx context.Context, tenant, issuer string) ([]ai.MemberInvitation, error) {
	db, err := r.db.ReadExecutor(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := db.Query(ctx, `SELECT invitation_id,display_name,expires_at,provider_invitation
 FROM access_identity.member_invitation WHERE tenant_id=$1 AND issuer=$2 AND closed_at IS NULL AND expires_at>now()
 ORDER BY created_at DESC`, tenant, issuer)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []ai.MemberInvitation
	for rows.Next() {
		var v ai.MemberInvitation
		if err = rows.Scan(&v.ID, &v.Name, &v.ExpiresAt, &v.ProviderInvitation); err != nil {
			return nil, err
		}
		result = append(result, v)
	}
	return result, rows.Err()
}

func (r *OperatorRegistry) LockInvitation(ctx context.Context, digest string) (ai.MemberInvitation, bool, error) {
	var v ai.MemberInvitation
	db, err := r.db.RequireExecutor(ctx)
	if err != nil {
		return v, false, err
	}
	err = db.QueryRow(ctx, `SELECT invitation_id,tenant_id,issuer,invited_by,display_name,basis_ref,secret_digest,mailbox_digest,provider_invitation,expires_at,grant_plan
 FROM access_identity.member_invitation WHERE secret_digest=$1 AND closed_at IS NULL AND expires_at>now() FOR UPDATE`, digest).Scan(
		&v.ID, &v.Tenant, &v.Issuer, &v.Inviter, &v.Name, &v.Basis, &v.SecretDigest, &v.MailboxDigest, &v.ProviderInvitation, &v.ExpiresAt, &v.Plan)
	if errors.Is(err, pgx.ErrNoRows) {
		return v, false, nil
	}
	return v, err == nil, err
}

func (r *OperatorRegistry) CloseInvitation(ctx context.Context, tenant, id, by, disposition string) (bool, error) {
	db, err := r.db.RequireExecutor(ctx)
	if err != nil {
		return false, err
	}
	tag, err := db.Exec(ctx, `UPDATE access_identity.member_invitation SET closed_at=now(),closed_by=$3,disposition=$4,grant_plan=NULL,display_name=NULL,basis_ref=NULL,mailbox_digest=NULL,secret_digest=NULL,provider_invitation=NULL
 WHERE tenant_id=$1 AND invitation_id=$2 AND closed_at IS NULL AND expires_at>now()`, tenant, id, by, disposition)
	return tag.RowsAffected() == 1, err
}
