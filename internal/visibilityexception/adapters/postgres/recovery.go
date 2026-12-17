package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// Recoveries 实现 ports.RecoveryStore。事项一行，期限、动作与答复各自只增；保存时把领域推出来的几格（走到哪一步、下一个期限、认可
// 多少）一并写在事项行上，列表照行筛选。
type Recoveries struct {
	db *bentopg.DB
}

func NewRecoveries(db *bentopg.DB) (*Recoveries, error) {
	if db == nil {
		return nil, fmt.Errorf("visibility exception postgres: db is nil")
	}
	return &Recoveries{db: db}, nil
}

var _ ports.RecoveryStore = (*Recoveries)(nil)

type recoveryQuerier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

const recoveryMatterColumns = `matter_id, parcel_ref, claim_kind_ref, counterparty_ref, COALESCE(agreement_ref, ''),
	COALESCE(grounds, ''), legal_entity_ref, COALESCE(case_id, ''), COALESCE(claim_batch_ref, ''), COALESCE(claim_item_id, ''),
	opened_by, opened_at, COALESCE(amount_sequence, 0), COALESCE(amount_currency, ''), COALESCE(amount_minor, 0), amount_decided_at,
	collected_minor, collected_as_of, COALESCE(closed_reason, ''), COALESCE(closed_by, ''), closed_at`

func (store *Recoveries) Find(
	ctx context.Context,
	tenant domain.TenantID,
	id domain.RecoveryMatterID,
) (*domain.RecoveryMatter, bool, error) {
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return nil, false, fmt.Errorf("find recovery: %w", err)
	}
	matter, found, err := loadRecovery(ctx, querier, tenant, id, "")
	if err != nil {
		return nil, false, fmt.Errorf("find recovery: %w", err)
	}
	return matter, found, nil
}

func (store *Recoveries) Lock(
	ctx context.Context,
	tenant domain.TenantID,
	id domain.RecoveryMatterID,
) (*domain.RecoveryMatter, bool, error) {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return nil, false, fmt.Errorf("lock recovery: %w", err)
	}
	matter, found, err := loadRecovery(ctx, executor, tenant, id, " FOR UPDATE")
	if err != nil {
		return nil, false, fmt.Errorf("lock recovery: %w", err)
	}
	return matter, found, nil
}

func (store *Recoveries) ListOfParcel(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.TrackedParcelReference,
) ([]*domain.RecoveryMatter, error) {
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list recoveries of parcel: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT matter_id FROM visibility_exception.recovery_matter
		  WHERE tenant_id = $1 AND parcel_ref = $2 ORDER BY opened_at, matter_id`,
		tenant.String(), parcel.String())
	if err != nil {
		return nil, fmt.Errorf("list recoveries of parcel: %w", err)
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, fmt.Errorf("list recoveries of parcel: %w", err)
	}
	matters := make([]*domain.RecoveryMatter, 0, len(ids))
	for _, value := range ids {
		id, err := domain.NewRecoveryMatterID(value)
		if err != nil {
			return nil, fmt.Errorf("list recoveries of parcel: %w", err)
		}
		matter, found, err := loadRecovery(ctx, querier, tenant, id, "")
		if err != nil {
			return nil, fmt.Errorf("list recoveries of parcel: %w", err)
		}
		if found {
			matters = append(matters, matter)
		}
	}
	return matters, nil
}

func loadRecovery(
	ctx context.Context,
	querier recoveryQuerier,
	tenant domain.TenantID,
	id domain.RecoveryMatterID,
	lock string,
) (*domain.RecoveryMatter, bool, error) {
	var (
		matter, parcel, kind, counterparty, agreement, legalEntity, caseID, batch, item string
		amountDecidedAt, collectedAsOf, closedAt                                        *time.Time
		spec                                                                            domain.RehydrateRecoveryMatterSpec
	)
	err := querier.QueryRow(ctx,
		`SELECT `+recoveryMatterColumns+` FROM visibility_exception.recovery_matter WHERE tenant_id = $1 AND matter_id = $2`+lock,
		tenant.String(), id.String(),
	).Scan(&matter, &parcel, &kind, &counterparty, &agreement, &spec.Grounds, &legalEntity, &caseID, &batch, &item,
		&spec.OpenedBy, &spec.OpenedAt, &spec.Amount.Sequence, &spec.Amount.Currency, &spec.Amount.TotalMinor, &amountDecidedAt,
		&spec.Collected.AmountMinor, &collectedAsOf, &spec.Closure.Reason, &spec.Closure.ClosedBy, &closedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	spec.Amount.DecidedAt, spec.Collected.AsOf, spec.Closure.ClosedAt = utcOrZero(amountDecidedAt), utcOrZero(collectedAsOf), utcOrZero(closedAt)
	if spec.ID, err = domain.NewRecoveryMatterID(matter); err != nil {
		return nil, false, err
	}
	if spec.Parcel, err = domain.NewTrackedParcelReference(parcel); err != nil {
		return nil, false, err
	}
	if spec.Kind, err = domain.NewClaimKindReference(kind); err != nil {
		return nil, false, err
	}
	if spec.Counterparty, err = domain.NewCounterpartyReference(counterparty); err != nil {
		return nil, false, err
	}
	if spec.LegalEntity, err = domain.NewLegalEntityReference(legalEntity); err != nil {
		return nil, false, err
	}
	if agreement != "" {
		if spec.Agreement, err = domain.NewLiabilityBasisReference(agreement); err != nil {
			return nil, false, err
		}
	}
	if caseID != "" {
		if spec.Case, err = domain.NewCaseID(caseID); err != nil {
			return nil, false, err
		}
	}
	if batch != "" {
		if spec.Claim, err = claimReferenceFrom(batch, item); err != nil {
			return nil, false, err
		}
	}
	if spec.Deadlines, err = loadRecoveryDeadlines(ctx, querier, tenant, id); err != nil {
		return nil, false, err
	}
	if spec.Actions, err = loadRecoveryActions(ctx, querier, tenant, id); err != nil {
		return nil, false, err
	}
	if spec.Responses, err = loadRecoveryResponses(ctx, querier, tenant, id); err != nil {
		return nil, false, err
	}
	rebuilt, err := domain.RehydrateRecoveryMatter(spec)
	if err != nil {
		return nil, false, fmt.Errorf("rebuild recovery matter %s: %w", id, err)
	}
	return rebuilt, true, nil
}

func utcOrZero(value *time.Time) time.Time {
	if value == nil {
		return time.Time{}
	}
	return value.UTC()
}

func loadRecoveryDeadlines(ctx context.Context, querier recoveryQuerier, tenant domain.TenantID, id domain.RecoveryMatterID) ([]domain.RecoveryDeadline, error) {
	rows, err := querier.Query(ctx,
		`SELECT kind, due_at, met_by, source, basis, COALESCE(starts_from, ''), started_at, COALESCE(days, 0), recorded_by, recorded_at
		   FROM visibility_exception.recovery_deadline WHERE tenant_id = $1 AND matter_id = $2 ORDER BY number`,
		tenant.String(), id.String())
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.RecoveryDeadline, error) {
		var (
			deadline                  domain.RecoveryDeadline
			kind, metBy, source, from string
			startedAt                 *time.Time
			known                     bool
		)
		if err := row.Scan(&kind, &deadline.At, &metBy, &source, &deadline.Basis, &from, &startedAt, &deadline.Days,
			&deadline.RecordedBy, &deadline.RecordedAt); err != nil {
			return domain.RecoveryDeadline{}, err
		}
		if deadline.Kind, known = domain.ParseRecoveryStepKind(kind); !known {
			return domain.RecoveryDeadline{}, fmt.Errorf("未知追偿步骤 %q", kind)
		}
		if deadline.MetBy, known = domain.ParseRecoveryReceipt(metBy); !known {
			return domain.RecoveryDeadline{}, fmt.Errorf("未知期限算数方式 %q", metBy)
		}
		if deadline.Source, known = domain.ParseRecoveryDeadlineSource(source); !known {
			return domain.RecoveryDeadline{}, fmt.Errorf("未知期限来源 %q", source)
		}
		if from != "" {
			if deadline.Start, known = domain.ParseRecoveryDeadlineStart(from); !known {
				return domain.RecoveryDeadline{}, fmt.Errorf("未知期限起算 %q", from)
			}
		}
		deadline.At, deadline.RecordedAt, deadline.StartedAt = deadline.At.UTC(), deadline.RecordedAt.UTC(), utcOrZero(startedAt)
		return deadline, nil
	})
}

func loadRecoveryActions(ctx context.Context, querier recoveryQuerier, tenant domain.TenantID, id domain.RecoveryMatterID) ([]domain.RecoveryAction, error) {
	rows, err := querier.Query(ctx,
		`SELECT kind, attempt, milestone, COALESCE(channel, ''), COALESCE(reference, ''), COALESCE(content, ''), occurred_at, recorded_by, recorded_at
		   FROM visibility_exception.recovery_action WHERE tenant_id = $1 AND matter_id = $2 ORDER BY number`,
		tenant.String(), id.String())
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.RecoveryAction, error) {
		var (
			action          domain.RecoveryAction
			kind, milestone string
			known           bool
		)
		if err := row.Scan(&kind, &action.Attempt, &milestone, &action.Channel, &action.Reference, &action.Content,
			&action.OccurredAt, &action.RecordedBy, &action.RecordedAt); err != nil {
			return domain.RecoveryAction{}, err
		}
		if action.Kind, known = domain.ParseRecoveryStepKind(kind); !known {
			return domain.RecoveryAction{}, fmt.Errorf("未知追偿步骤 %q", kind)
		}
		if action.Milestone, known = domain.ParseRecoveryMilestone(milestone); !known {
			return domain.RecoveryAction{}, fmt.Errorf("未知追偿节点 %q", milestone)
		}
		action.OccurredAt, action.RecordedAt = action.OccurredAt.UTC(), action.RecordedAt.UTC()
		return action, nil
	})
}

func loadRecoveryResponses(ctx context.Context, querier recoveryQuerier, tenant domain.TenantID, id domain.RecoveryMatterID) ([]domain.RecoveryResponse, error) {
	rows, err := querier.Query(ctx,
		`SELECT answer, reference, COALESCE(note, ''), COALESCE(currency, ''), accepted_minor, COALESCE(amount_sequence, 0), reply_by,
		        responded_at, recorded_by, recorded_at
		   FROM visibility_exception.recovery_response WHERE tenant_id = $1 AND matter_id = $2 ORDER BY number`,
		tenant.String(), id.String())
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.RecoveryResponse, error) {
		var (
			response domain.RecoveryResponse
			answer   string
			replyBy  *time.Time
			known    bool
		)
		if err := row.Scan(&answer, &response.Reference, &response.Note, &response.Currency, &response.AcceptedMinor,
			&response.AmountSequence, &replyBy, &response.RespondedAt, &response.RecordedBy, &response.RecordedAt); err != nil {
			return domain.RecoveryResponse{}, err
		}
		if response.Answer, known = domain.ParseRecoveryAnswer(answer); !known {
			return domain.RecoveryResponse{}, fmt.Errorf("未知对方答复 %q", answer)
		}
		response.ReplyBy, response.RespondedAt, response.RecordedAt = utcOrZero(replyBy), response.RespondedAt.UTC(), response.RecordedAt.UTC()
		return response, nil
	})
}

// Open 落下新的一项。撞上同一件包裹、同一个相对方、同一种损失还没结束的那一项时答已有，事务照样可用。
func (store *Recoveries) Open(
	ctx context.Context,
	tenant domain.TenantID,
	matter *domain.RecoveryMatter,
) (ports.RecoverySaveOutcome, error) {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return ports.RecoverySaveOutcomeInvalid, fmt.Errorf("open recovery: %w", err)
	}
	agreement, _ := matter.Agreement()
	caseID, _ := matter.Case()
	claim, _ := matter.Claim()
	tag, err := executor.Exec(ctx,
		`INSERT INTO visibility_exception.recovery_matter
			(tenant_id, matter_id, parcel_ref, claim_kind_ref, counterparty_ref, agreement_ref, grounds, legal_entity_ref,
			 case_id, claim_batch_ref, claim_item_id, opened_by, opened_at, stage, stage_since, revision)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
		 ON CONFLICT (tenant_id, parcel_ref, counterparty_ref, claim_kind_ref) WHERE closed_at IS NULL DO NOTHING`,
		tenant.String(), matter.ID().String(), matter.Parcel().String(), matter.Kind().String(), matter.Counterparty().String(),
		nullIfBlank(agreement.String()), nullIfBlank(matter.Grounds()), matter.LegalEntity().String(),
		nullIfBlank(caseID.String()), nullIfBlank(claim.Batch.String()), nullIfBlank(claim.Item.String()),
		matter.OpenedBy(), matter.OpenedAt(), matter.Stage().String(), matter.StageSince(), matter.Revision())
	if err != nil {
		return ports.RecoverySaveOutcomeInvalid, fmt.Errorf("open recovery: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ports.RecoveryAlreadyOpen, nil
	}
	if err := store.Save(ctx, tenant, matter); err != nil {
		return ports.RecoverySaveOutcomeInvalid, err
	}
	return ports.RecoverySaved, nil
}

// Save 写下新加的几笔，并把事项行上会动的几格写成领域此刻推出来的。先前各笔按序号跳过，不改写。
func (store *Recoveries) Save(ctx context.Context, tenant domain.TenantID, matter *domain.RecoveryMatter) error {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("save recovery: %w", err)
	}
	for index, deadline := range matter.Deadlines() {
		if _, err := executor.Exec(ctx,
			`INSERT INTO visibility_exception.recovery_deadline
				(tenant_id, matter_id, number, kind, due_at, met_by, source, basis, starts_from, started_at, days, recorded_by, recorded_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
			 ON CONFLICT (tenant_id, matter_id, number) DO NOTHING`,
			tenant.String(), matter.ID().String(), index+1, deadline.Kind.String(), deadline.At, deadline.MetBy.String(),
			deadline.Source.String(), deadline.Basis, nullIfBlank(deadline.Start.String()), nullIfZeroTime(deadline.StartedAt),
			nullIfZeroCount(deadline.Days), deadline.RecordedBy, deadline.RecordedAt); err != nil {
			return fmt.Errorf("save recovery deadline: %w", err)
		}
	}
	for index, action := range matter.Actions() {
		if _, err := executor.Exec(ctx,
			`INSERT INTO visibility_exception.recovery_action
				(tenant_id, matter_id, number, kind, attempt, milestone, channel, reference, content, occurred_at, recorded_by, recorded_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
			 ON CONFLICT (tenant_id, matter_id, number) DO NOTHING`,
			tenant.String(), matter.ID().String(), index+1, action.Kind.String(), action.Attempt, action.Milestone.String(),
			nullIfBlank(action.Channel), nullIfBlank(action.Reference), nullIfBlank(action.Content), action.OccurredAt,
			action.RecordedBy, action.RecordedAt); err != nil {
			return fmt.Errorf("save recovery action: %w", err)
		}
	}
	for index, response := range matter.Responses() {
		if _, err := executor.Exec(ctx,
			`INSERT INTO visibility_exception.recovery_response
				(tenant_id, matter_id, number, answer, reference, note, currency, accepted_minor, amount_sequence, reply_by,
				 responded_at, recorded_by, recorded_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
			 ON CONFLICT (tenant_id, matter_id, number) DO NOTHING`,
			tenant.String(), matter.ID().String(), index+1, response.Answer.String(), response.Reference, nullIfBlank(response.Note),
			nullIfBlank(response.Currency), response.AcceptedMinor, nullIfZeroCount(response.AmountSequence),
			nullIfZeroTime(response.ReplyBy), response.RespondedAt, response.RecordedBy, response.RecordedAt); err != nil {
			return fmt.Errorf("save recovery response: %w", err)
		}
	}

	var (
		amountSequence          *int
		amountCurrency          *string
		amountMinor, accepted   *int64
		amountDecidedAt, nextAt *time.Time
		nextKind                *string
	)
	if amount, decided := matter.Amount(); decided {
		amountSequence, amountCurrency, amountMinor, amountDecidedAt = &amount.Sequence, &amount.Currency, &amount.TotalMinor, &amount.DecidedAt
	}
	if verdict, decided := matter.Verdict(); decided && verdict.Answer != domain.RecoveryRejected {
		accepted = &verdict.AcceptedMinor
	}
	if next, due := matter.NextDeadline(); due {
		word := next.Kind.String()
		nextKind, nextAt = &word, &next.At
	}
	closure, _ := matter.Closure()
	tag, err := executor.Exec(ctx,
		`UPDATE visibility_exception.recovery_matter
		    SET amount_sequence = $3, amount_currency = $4, amount_minor = $5, amount_decided_at = $6,
		        collected_minor = $7, collected_as_of = $8, closed_reason = $9, closed_by = $10, closed_at = $11,
		        stage = $12, next_deadline_kind = $13, next_deadline_at = $14, accepted_minor = $15, revision = $16,
		        stage_since = $17
		  WHERE tenant_id = $1 AND matter_id = $2`,
		tenant.String(), matter.ID().String(), amountSequence, amountCurrency, amountMinor, amountDecidedAt,
		matter.Collected().AmountMinor, nullIfZeroTime(matter.Collected().AsOf),
		nullIfBlank(closure.Reason), nullIfBlank(closure.ClosedBy), nullIfZeroTime(closure.ClosedAt),
		matter.Stage().String(), nextKind, nextAt, accepted, matter.Revision(), matter.StageSince())
	if err != nil {
		return fmt.Errorf("save recovery: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("save recovery: matter %s is not on file", matter.ID())
	}
	return nil
}

func nullIfZeroCount(value int) *int {
	if value == 0 {
		return nil
	}
	return &value
}
