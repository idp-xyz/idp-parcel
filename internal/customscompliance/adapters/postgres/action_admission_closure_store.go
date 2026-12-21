package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// ActionAdmissionClosures 实现 ports.ActionAdmissionClosureStore。只建立不更新：一份判断至多了结一次，撞主键即先到者已在册。
type ActionAdmissionClosures struct {
	db *bentopg.DB
}

func NewActionAdmissionClosures(db *bentopg.DB) (*ActionAdmissionClosures, error) {
	if db == nil {
		return nil, fmt.Errorf("customs compliance postgres: db is nil")
	}
	return &ActionAdmissionClosures{db: db}, nil
}

var _ ports.ActionAdmissionClosureStore = (*ActionAdmissionClosures)(nil)

func (store *ActionAdmissionClosures) FindActionAdmissionAnswer(
	ctx context.Context,
	tenant domain.TenantID,
	judgementID string,
) (domain.AdmissionAnswer, bool, error) {
	var none domain.AdmissionAnswer
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return none, false, fmt.Errorf("find action admission answer: %w", err)
	}
	var word string
	err = querier.QueryRow(ctx,
		`SELECT answer FROM customs_compliance.action_admission_judgement
		  WHERE tenant_id = $1 AND judgement_id = $2`,
		tenant.String(), judgementID,
	).Scan(&word)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, nil
	}
	if err != nil {
		return none, false, fmt.Errorf("find action admission answer: %w", err)
	}
	for _, answer := range domain.AdmissionAnswers() {
		if answer.String() == word {
			return answer, true, nil
		}
	}
	return none, false, fmt.Errorf("find action admission answer: %q is outside its vocabulary", word)
}

// SaveActionAdmissionClosure 走 RequireExecutor：本上下文的写口只在事务里写（PBC-08）。saved 为假即已有人了结过。
func (store *ActionAdmissionClosures) SaveActionAdmissionClosure(
	ctx context.Context,
	tenant domain.TenantID,
	judgementID string,
	closure domain.ActionAdmissionClosure,
) (bool, error) {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("save action admission closure: %w", err)
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO customs_compliance.action_admission_closure (tenant_id, judgement_id, reason, closed_by, closed_at)
		 VALUES ($1, $2, $3, $4, $5)
		 ON CONFLICT DO NOTHING`,
		tenant.String(), judgementID, closure.Reason(), closure.ClosedBy(), closure.ClosedAt(),
	)
	if err != nil {
		return false, fmt.Errorf("save action admission closure: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

func (store *ActionAdmissionClosures) FindActionAdmissionClosure(
	ctx context.Context,
	tenant domain.TenantID,
	judgementID string,
) (domain.ActionAdmissionClosure, bool, error) {
	fail := func(err error) (domain.ActionAdmissionClosure, bool, error) {
		return domain.ActionAdmissionClosure{}, false, fmt.Errorf("find action admission closure: %w", err)
	}
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var (
		reason, closedBy string
		closedAt         time.Time
	)
	err = querier.QueryRow(ctx,
		`SELECT reason, closed_by, closed_at FROM customs_compliance.action_admission_closure
		  WHERE tenant_id = $1 AND judgement_id = $2`,
		tenant.String(), judgementID,
	).Scan(&reason, &closedBy, &closedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ActionAdmissionClosure{}, false, nil
	}
	if err != nil {
		return fail(err)
	}
	closure, err := domain.NewActionAdmissionClosure(reason, closedBy, closedAt)
	if err != nil {
		return fail(err)
	}
	return closure, true, nil
}
