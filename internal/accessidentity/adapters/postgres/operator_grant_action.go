package postgres

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	ai "go.idp.xyz/idp-parcel/internal/accessidentity"
)

func (registry *OperatorRegistry) recordGrantAction(ctx context.Context, tenant, id, kind, basis string, attribution ai.GrantAttribution, revision int) (ai.OperatorRegistrationOutcome, error) {
	if attribution.Actor.Subject() == "" && kind != "CORRECT" {
		// 受控命令行没有在线操作者，姓名和批次留空。
		return ai.OperatorRegistrationRecorded, nil
	}
	executor, err := registry.db.RequireExecutor(ctx)
	if err != nil {
		return "", err
	}
	_, err = executor.Exec(ctx, `INSERT INTO access_identity.operator_grant_action
 (tenant_id,grant_id,action_kind,revision,actor_issuer,actor_subject,batch_id,basis_ref)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, tenant, id, kind, revision, attribution.Actor.Issuer(), attribution.Actor.Subject(), attribution.BatchID, basis)
	if err != nil {
		return "", fmt.Errorf("record grant action: %w", err)
	}
	return ai.OperatorRegistrationRecorded, nil
}

func (registry *OperatorRegistry) CorrectGrantBasis(ctx context.Context, correction ai.GrantBasisCorrection) (ai.OperatorRegistrationOutcome, error) {
	executor, err := registry.db.RequireExecutor(ctx)
	if err != nil {
		return "", err
	}
	// 同一授予上的原因更正按版本串行追加。租户和操作人由信封给出，不能按单独的授权编号定位。
	var bounded bool
	err = executor.QueryRow(ctx, `SELECT effective_ends_at IS NOT NULL FROM access_identity.operator_grant
  WHERE tenant_id=$1 AND grant_id=$2 FOR UPDATE`, correction.TenantID, correction.GrantID).Scan(&bounded)
	if errors.Is(err, pgx.ErrNoRows) {
		return ai.OperatorGrantNotRegistered, nil
	}
	if err != nil {
		return "", err
	}
	if !ai.ValidGrantBasisPeriod(correction.Basis, bounded) {
		return ai.OperatorGrantInvalidPeriod, nil
	}
	var last int
	var replay, conflict bool
	err = executor.QueryRow(ctx, `SELECT COALESCE(max(revision),0),
  count(*) FILTER (WHERE batch_id=$3 AND revision=$4 AND basis_ref=$5 AND actor_issuer=$6 AND actor_subject=$7)>0,
  count(*) FILTER (WHERE batch_id=$3)>0
  FROM access_identity.operator_grant_action WHERE tenant_id=$1 AND grant_id=$2 AND action_kind='CORRECT'`,
		correction.TenantID, correction.GrantID, correction.BatchID, correction.ExpectedRevision+1, correction.Basis, correction.Actor.Issuer(), correction.Actor.Subject()).Scan(&last, &replay, &conflict)
	if err != nil {
		return "", err
	}
	if replay {
		return ai.OperatorRegistrationAlreadyRegistered, nil
	}
	if conflict || last != correction.ExpectedRevision {
		return ai.OperatorRegistrationContentConflict, nil
	}
	return registry.recordGrantAction(ctx, correction.TenantID, correction.GrantID, "CORRECT", correction.Basis, ai.GrantAttribution{Actor: correction.Actor, BatchID: correction.BatchID}, last+1)
}
