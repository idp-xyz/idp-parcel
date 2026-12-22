package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outboxintent"
)

var _ ports.FinalOutcomeRevocations = (*FinalOutcomes)(nil)

// RevokeCurrentFinal 把指名的那一版翻下当前位并留痕，两步同一事务。零行说明那一版已不是当前终局，什么都不写。
func (repository *FinalOutcomes) RevokeCurrentFinal(ctx context.Context, revocation ports.FinalOutcomeRevocation) (bool, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("revoke current final: %w", err)
	}
	key := revocation.Key
	tag, err := executor.Exec(ctx,
		`UPDATE parcel_shipment.final_outcome
		    SET is_current = false
		  WHERE tenant_id = $1 AND parcel_id = $2 AND outcome_kind = $3 AND outcome_version = $4 AND final_version = $5 AND is_current`,
		key.TenantID.String(), key.Parcel.String(), key.Kind.String(), key.Version.String(), revocation.FinalVersion.String())
	if err != nil {
		return false, fmt.Errorf("revoke current final: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return false, nil
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO parcel_shipment.final_outcome_revocation
		     (tenant_id, parcel_id, outcome_kind, outcome_version, final_version, reason, revoked_at, recorded_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		key.TenantID.String(), key.Parcel.String(), key.Kind.String(), key.Version.String(), revocation.FinalVersion.String(),
		revocation.Reason, revocation.RevokedAt.UTC(), revocation.RecordedAt.UTC()); err != nil {
		return false, fmt.Errorf("revoke current final: %w", err)
	}
	return true, nil
}

// MarkDeliveryFinalsRevoked 见端口。当前位的那一版由 RevokeCurrentFinal 记，不归这里。
func (repository *FinalOutcomes) MarkDeliveryFinalsRevoked(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.DeclaredParcelID,
	decision domain.ResponsibilityDecisionReference,
	reason string,
	revokedAt, recordedAt time.Time,
) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("mark delivery finals revoked: %w", err)
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO parcel_shipment.final_outcome_revocation
		     (tenant_id, parcel_id, outcome_kind, outcome_version, final_version, reason, revoked_at, recorded_at)
		 SELECT tenant_id, parcel_id, outcome_kind, outcome_version, final_version, $4, $5, $6
		   FROM parcel_shipment.final_outcome
		  WHERE tenant_id = $1 AND parcel_id = $2 AND outcome_kind = 'EFFECTIVE_DELIVERY' AND decision_ref = $3
		    AND finalized AND NOT is_current
		 ON CONFLICT DO NOTHING`,
		tenant.String(), parcel.String(), decision.String(), reason, revokedAt.UTC(), recordedAt.UTC()); err != nil {
		return fmt.Errorf("mark delivery finals revoked: %w", err)
	}
	return nil
}

// FindLatestStandingDeliveryFinal 见端口。
func (repository *FinalOutcomes) FindLatestStandingDeliveryFinal(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.DeclaredParcelID,
) (ports.FinalOutcomeRecord, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return ports.FinalOutcomeRecord{}, false, fmt.Errorf("find latest standing delivery final: %w", err)
	}
	return scanFinal(tenant, querier.QueryRow(ctx,
		findFinalSQL+` AS final
		 WHERE tenant_id = $1 AND parcel_id = $2 AND outcome_kind = 'EFFECTIVE_DELIVERY' AND finalized
		   AND NOT EXISTS (
		       SELECT 1 FROM parcel_shipment.final_outcome_revocation AS revoked
		        WHERE revoked.tenant_id = final.tenant_id AND revoked.parcel_id = final.parcel_id
		          AND revoked.outcome_kind = final.outcome_kind AND revoked.outcome_version = final.outcome_version)
		 ORDER BY adopted_at DESC
		 LIMIT 1`, tenant.String(), parcel.String()))
}

// FindFinalOutcomeRevocation 按终局采用键取回失效记录；没失效过答 false。
func (repository *FinalOutcomes) FindFinalOutcomeRevocation(ctx context.Context, key ports.FinalAdoptionKey) (ports.FinalOutcomeRevocation, bool, error) {
	none := ports.FinalOutcomeRevocation{}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return none, false, fmt.Errorf("find final outcome revocation: %w", err)
	}
	var finalVersion, reason string
	var revokedAt, recordedAt time.Time
	err = querier.QueryRow(ctx,
		`SELECT final_version, reason, revoked_at, recorded_at
		   FROM parcel_shipment.final_outcome_revocation
		  WHERE tenant_id = $1 AND parcel_id = $2 AND outcome_kind = $3 AND outcome_version = $4`,
		key.TenantID.String(), key.Parcel.String(), key.Kind.String(), key.Version.String()).
		Scan(&finalVersion, &reason, &revokedAt, &recordedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, nil
	}
	if err != nil {
		return none, false, fmt.Errorf("find final outcome revocation: %w", err)
	}
	version, err := domain.NewFinalOutcomeVersionID(finalVersion)
	if err != nil {
		return none, false, fmt.Errorf("find final outcome revocation: %w", err)
	}
	return ports.FinalOutcomeRevocation{
		Key: key, FinalVersion: version, Reason: reason, RevokedAt: revokedAt.UTC(), RecordedAt: recordedAt.UTC(),
	}, true, nil
}

const (
	finalOutcomeRevokedEventType = "parcel-shipment.final-outcome.revoked"
	finalOutcomeRevocationPort   = "final-outcome-revocation"
)

var _ ports.FinalOutcomeRevocationHandoff = (*OutboxFinalOutcomeHandoff)(nil)

// HandOffFinalOutcomeRevocation 把终局失效入队。载荷与分区键同终局信封：同一包裹的「形成」与「失效」在一条队里按先后送达，下游不会先收到
// 失效、再把已失效的那一版当成新终局。
func (handoff *OutboxFinalOutcomeHandoff) HandOffFinalOutcomeRevocation(ctx context.Context, revocation ports.FinalOutcomeRevocation) error {
	key := revocation.Key
	generation, err := handoff.voidGeneration(ctx, key)
	if err != nil {
		return fmt.Errorf("hand off final outcome revocation: read void generation: %w", err)
	}
	payload, err := json.Marshal(finalOutcomePayload{
		TenantID: key.TenantID.String(), Parcel: key.Parcel.String(), Kind: key.Kind.String(), Version: key.Version.String(),
		VoidGeneration: generation,
	})
	if err != nil {
		return fmt.Errorf("hand off final outcome revocation: %w", err)
	}
	if err := outboxintent.EnqueueOnce(ctx, handoff.db, handoff.store, eventing.Envelope{
		SpecVersion: eventing.SpecVersion,
		ID: outboxintent.FingerprintEventID(finalOutcomeRevocationPort,
			key.TenantID.String(), key.Parcel.String(), key.Kind.String(), key.Version.String()),
		Source:       eventSource,
		Type:         finalOutcomeRevokedEventType,
		Version:      1,
		Scope:        key.TenantID.String(),
		Subject:      key.Parcel.String(),
		PartitionKey: key.TenantID.String() + "/" + key.Parcel.String(),
		OccurredAt:   revocation.RevokedAt.UTC(),
		RecordedAt:   handoff.clock.Now().UTC(),
		ContentType:  eventing.JSONContentType,
		Payload:      payload,
	}); err != nil {
		return fmt.Errorf("hand off final outcome revocation: %w", err)
	}
	return nil
}

// PostIntakeCompletions 实现 ports.PostIntakeCompletions：处置办完的登记留痕。
type PostIntakeCompletions struct{ db *bentopg.DB }

func NewPostIntakeCompletions(db *bentopg.DB) (*PostIntakeCompletions, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel shipment postgres: db is nil")
	}
	return &PostIntakeCompletions{db: db}, nil
}

var _ ports.PostIntakeCompletions = (*PostIntakeCompletions)(nil)

func (completions *PostIntakeCompletions) RecordPostIntakeCompletion(ctx context.Context, completion ports.PostIntakeCompletion) error {
	executor, err := completions.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("record post-intake completion: %w", err)
	}
	key := completion.Key
	if _, err := executor.Exec(ctx,
		`INSERT INTO parcel_shipment.post_intake_disposition_completion
		     (tenant_id, parcel_id, decision_version, outcome_kind, outcome_version, evidence_ref, occurred_at, registered_by, registered_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
		key.TenantID.String(), key.Parcel.String(), completion.DecisionVersion, key.Kind.String(), key.Version.String(),
		completion.Evidence, completion.OccurredAt.UTC(), completion.RegisteredBy.String(), completion.RegisteredAt.UTC()); err != nil {
		return fmt.Errorf("record post-intake completion: %w", err)
	}
	return nil
}

// ListVisiblePostIntakeCompletions 按登记先后列一件包裹的收尾登记，按操作者看得见的客户账户收住，同处置决定链。
func (dispositions *PostIntakeDispositions) ListVisiblePostIntakeCompletions(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	parcel domain.DeclaredParcelID,
) ([]ports.PostIntakeCompletion, error) {
	fail := func(err error) ([]ports.PostIntakeCompletion, error) {
		return nil, fmt.Errorf("list post-intake completions: %w", err)
	}
	querier, err := dispositions.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	where, args := "c.tenant_id = $1 AND c.parcel_id = $2", []any{scope.TenantID().String(), parcel.String()}
	if accounts, restricted := visibleAccountValues(scope); restricted {
		where, args = where+" AND "+parcelOfVisibleCustomer("c", "$3"), append(args, accounts)
	}
	rows, err := querier.Query(ctx,
		`SELECT decision_version, outcome_kind, outcome_version, evidence_ref, occurred_at, registered_by, registered_at
		   FROM parcel_shipment.post_intake_disposition_completion c
		  WHERE `+where+`
		  ORDER BY c.registered_at, c.outcome_version`, args...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()
	completions := []ports.PostIntakeCompletion{}
	for rows.Next() {
		var kind, version, registeredBy string
		completion := ports.PostIntakeCompletion{Key: ports.FinalAdoptionKey{TenantID: scope.TenantID(), Parcel: parcel}}
		if err := rows.Scan(&completion.DecisionVersion, &kind, &version, &completion.Evidence,
			&completion.OccurredAt, &registeredBy, &completion.RegisteredAt); err != nil {
			return fail(err)
		}
		if completion.Key.Kind, err = domain.NewResponsibilityOutcomeKind(kind); err != nil {
			return fail(err)
		}
		if completion.Key.Version, err = domain.NewResponsibilityOutcomeVersion(version); err != nil {
			return fail(err)
		}
		if completion.RegisteredBy, err = domain.NewPostIntakeDispositionDeciderReference(registeredBy); err != nil {
			return fail(err)
		}
		completions = append(completions, completion)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	return completions, nil
}
