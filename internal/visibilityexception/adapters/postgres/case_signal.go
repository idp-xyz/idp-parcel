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

// CaseSignals 实现 ports.CaseSignalStore：信号与案件的对应，以及人立的案件。
type CaseSignals struct {
	db *bentopg.DB
}

func NewCaseSignals(db *bentopg.DB) (*CaseSignals, error) {
	if db == nil {
		return nil, fmt.Errorf("visibility exception postgres: db is nil")
	}
	return &CaseSignals{db: db}, nil
}

var _ ports.CaseSignalStore = (*CaseSignals)(nil)

func (store *CaseSignals) LockSignal(ctx context.Context, tenant domain.TenantID, episode domain.EpisodeID) error {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("lock signal: %w", err)
	}
	// FOR NO KEY UPDATE：挡住另一笔归案与结束，不挡别的表引用这一行。
	if _, err := executor.Exec(ctx,
		`SELECT 1 FROM visibility_exception.signal_episode
		  WHERE tenant_id = $1 AND episode_id = $2
		    FOR NO KEY UPDATE`,
		tenant.String(), episode.String()); err != nil {
		return fmt.Errorf("lock signal: %w", err)
	}
	return nil
}

func (store *CaseSignals) CaseOfSignal(
	ctx context.Context,
	tenant domain.TenantID,
	episode domain.EpisodeID,
) (domain.CaseSignal, bool, error) {
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return domain.CaseSignal{}, false, fmt.Errorf("case of signal: %w", err)
	}
	var (
		rawCase, linkage, grounds, linkedBy string
		linkedAt                            time.Time
	)
	err = querier.QueryRow(ctx,
		`SELECT case_id, linkage, COALESCE(grounds, ''), COALESCE(linked_by, ''), linked_at
		   FROM visibility_exception.case_signal
		  WHERE tenant_id = $1 AND episode_id = $2`,
		tenant.String(), episode.String()).Scan(&rawCase, &linkage, &grounds, &linkedBy, &linkedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.CaseSignal{}, false, nil
	}
	if err != nil {
		return domain.CaseSignal{}, false, fmt.Errorf("case of signal: %w", err)
	}
	caseID, err := domain.NewCaseID(rawCase)
	if err != nil {
		return domain.CaseSignal{}, false, fmt.Errorf("case of signal: %w", err)
	}
	var link domain.CaseSignal
	switch linkage {
	case domain.CaseAutoEstablishedForSignal.String():
		link, err = domain.AutoCaseSignal(episode, caseID, linkedAt)
	case domain.CaseEstablishedForSignal.String():
		link, err = domain.DecidedCaseSignal(episode, caseID, domain.CaseEstablishedForSignal, grounds, linkedBy, linkedAt)
	case domain.SignalAttachedToCase.String():
		link, err = domain.DecidedCaseSignal(episode, caseID, domain.SignalAttachedToCase, grounds, linkedBy, linkedAt)
	default:
		err = fmt.Errorf("linkage %q is not a case signal linkage word", linkage)
	}
	if err != nil {
		return domain.CaseSignal{}, false, fmt.Errorf("case of signal: %w", err)
	}
	return link, true, nil
}

func (store *CaseSignals) SaveEstablished(
	ctx context.Context,
	tenant domain.TenantID,
	exceptionCase *domain.ExceptionCase,
	link domain.CaseSignal,
) error {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("save established case: %w", err)
	}
	if exceptionCase == nil || link.Case() != exceptionCase.ID() || link.Linkage() != domain.CaseEstablishedForSignal {
		return fmt.Errorf("save established case: the case and the signal it was established for must come together")
	}
	if err := insertExceptionCase(ctx, executor, tenant, exceptionCase, link.LinkedBy()); err != nil {
		return fmt.Errorf("save established case: %w", err)
	}
	if err := insertCaseSignal(ctx, executor, tenant, link); err != nil {
		return fmt.Errorf("save established case: %w", err)
	}
	return nil
}

func (store *CaseSignals) SaveAttached(ctx context.Context, tenant domain.TenantID, link domain.CaseSignal) error {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("attach signal: %w", err)
	}
	if link.Linkage() != domain.SignalAttachedToCase {
		return fmt.Errorf("attach signal: linkage %q is not an attachment", link.Linkage())
	}
	if err := insertCaseSignal(ctx, executor, tenant, link); err != nil {
		return fmt.Errorf("attach signal: %w", err)
	}
	return nil
}

// insertExceptionCase 按聚合完整形状落一件新立的案件：接单、关闭与归并的列由各自的转移日后回填，立起就接了单的那一种随行带上
// 首次响应时刻与接单人。案件标识是新键新行，撞键让唯一约束如实报错。单据号随案件同一条 INSERT 落下：号是在本事务里取的，
// 与案件同生共死。
func insertExceptionCase(
	ctx context.Context,
	executor bentopg.Executor,
	tenant domain.TenantID,
	exceptionCase *domain.ExceptionCase,
	establishedBy string,
) error {
	snapshot := exceptionCase.Snapshot()
	documentNumber, _ := snapshot.DocumentNumber.Number()
	takenUpBy := ""
	if !snapshot.FirstResponse.IsZero() {
		takenUpBy = establishedBy
	}
	_, err := executor.Exec(ctx,
		`INSERT INTO visibility_exception.exception_case
			(tenant_id, case_id, root_parcel, impact_scope, responsible_team, phase,
			 established_at, first_response, closed_at, conclusion, merged_into,
			 document_number, document_number_absence, first_response_by)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
		tenant.String(),
		snapshot.ID.String(),
		snapshot.Root.String(),
		snapshot.Scope.String(),
		snapshot.Team.String(),
		snapshot.Phase.String(),
		snapshot.EstablishedAt,
		nullIfZeroTime(snapshot.FirstResponse),
		nullIfZeroTime(snapshot.ClosedAt),
		nullIfBlank(snapshot.Conclusion),
		nullIfBlank(snapshot.MergedInto.String()),
		nullIfBlank(documentNumber),
		nullIfBlank(snapshot.DocumentNumber.StoredAbsence()),
		nullIfBlank(takenUpBy),
	)
	return err
}

func insertCaseSignal(ctx context.Context, executor bentopg.Executor, tenant domain.TenantID, link domain.CaseSignal) error {
	_, err := executor.Exec(ctx,
		`INSERT INTO visibility_exception.case_signal
			(tenant_id, episode_id, case_id, linkage, grounds, linked_by, linked_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		tenant.String(), link.Episode().String(), link.Case().String(), link.Linkage().String(),
		nullIfBlank(link.Grounds()), nullIfBlank(link.LinkedBy()), link.LinkedAt())
	return err
}
