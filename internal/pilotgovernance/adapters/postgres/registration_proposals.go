package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/pilotgovernance/domain"
)

// ErrProposalNotPending 表示要关上的那一条已经不是待确认：别人先一步关上了它。
var ErrProposalNotPending = errors.New("pilot governance postgres: registration proposal is no longer pending")

// RegistrationProposals 是治理提议册（domain.RegistrationProposal）。写口都走 RequireExecutor：确认要把「锁住这一条、交登记
// 用例、关上这一条」放进同一笔，由调用方开。
type RegistrationProposals struct {
	db *bentopg.DB
}

func NewRegistrationProposals(db *bentopg.DB) (*RegistrationProposals, error) {
	if db == nil {
		return nil, fmt.Errorf("pilot governance postgres: db is nil")
	}
	return &RegistrationProposals{db: db}, nil
}

const proposalColumns = `proposal_id, command, payload, proposed_by, proposed_at, state,
	coalesce(closed_by, ''), closed_at, coalesce(outcome, ''), outcome_detail`

// Propose 落一条待确认的提议。同一份内容（种类加输入摘要）已有一条待确认时不另落，交回那一条与 created=false。
func (repository *RegistrationProposals) Propose(
	ctx context.Context,
	proposal domain.RegistrationProposal,
	digest string,
) (domain.RegistrationProposal, bool, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return domain.RegistrationProposal{}, false, fmt.Errorf("propose registration: %w", err)
	}
	tag, err := executor.Exec(ctx, `INSERT INTO pilot_governance.registration_proposal
		(proposal_id, command, payload, payload_digest, proposed_by, proposed_at, state)
		VALUES ($1, $2, $3, $4, $5, $6, 'PENDING')
		ON CONFLICT (command, payload_digest) WHERE state = 'PENDING' DO NOTHING`,
		proposal.ID, proposal.Command.String(), proposal.Payload, digest, proposal.ProposedBy, proposal.ProposedAt.UTC())
	if err != nil {
		return domain.RegistrationProposal{}, false, fmt.Errorf("propose registration: %w", err)
	}
	if tag.RowsAffected() == 1 {
		return proposal, true, nil
	}
	existing, err := scanProposal(executor.QueryRow(ctx, `SELECT `+proposalColumns+`
		FROM pilot_governance.registration_proposal
		WHERE command = $1 AND payload_digest = $2 AND state = 'PENDING'`, proposal.Command.String(), digest))
	if err != nil {
		return domain.RegistrationProposal{}, false, fmt.Errorf("propose registration: read the pending one: %w", err)
	}
	return existing, false, nil
}

// Lock 取一条提议并锁住它到本笔事务结束：两位确认人同时点，第二位等第一位关上之后看到的是已关的那一条。
func (repository *RegistrationProposals) Lock(ctx context.Context, proposalID string) (domain.RegistrationProposal, bool, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return domain.RegistrationProposal{}, false, fmt.Errorf("lock registration proposal: %w", err)
	}
	proposal, err := scanProposal(executor.QueryRow(ctx, `SELECT `+proposalColumns+`
		FROM pilot_governance.registration_proposal WHERE proposal_id = $1 FOR UPDATE`, proposalID))
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.RegistrationProposal{}, false, nil
	}
	if err != nil {
		return domain.RegistrationProposal{}, false, fmt.Errorf("lock registration proposal: %w", err)
	}
	return proposal, true, nil
}

// Close 关上一条待确认的提议：确认落册、撤回或被拒。已经不是待确认的答 ErrProposalNotPending，不覆盖先关上的那一次。
func (repository *RegistrationProposals) Close(
	ctx context.Context,
	proposalID string,
	state domain.ProposalState,
	closedBy string,
	closedAt time.Time,
	outcome string,
	detail string,
) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("close registration proposal: %w", err)
	}
	tag, err := executor.Exec(ctx, `UPDATE pilot_governance.registration_proposal
		SET state = $2, closed_by = $3, closed_at = $4, outcome = NULLIF($5, ''), outcome_detail = $6
		WHERE proposal_id = $1 AND state = 'PENDING'`,
		proposalID, string(state), closedBy, closedAt.UTC(), outcome, detail)
	if err != nil {
		return fmt.Errorf("close registration proposal: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return ErrProposalNotPending
	}
	return nil
}

// List 交回最近的提议，待确认的在前，各自按提议时刻新的在前。
func (repository *RegistrationProposals) List(ctx context.Context, limit int) ([]domain.RegistrationProposal, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list registration proposals: %w", err)
	}
	rows, err := querier.Query(ctx, `SELECT `+proposalColumns+`
		FROM pilot_governance.registration_proposal
		ORDER BY (state = 'PENDING') DESC, proposed_at DESC, proposal_id
		LIMIT $1`, limit)
	if err != nil {
		return nil, fmt.Errorf("list registration proposals: %w", err)
	}
	defer rows.Close()
	var proposals []domain.RegistrationProposal
	for rows.Next() {
		proposal, err := scanProposal(rows)
		if err != nil {
			return nil, fmt.Errorf("list registration proposals: %w", err)
		}
		proposals = append(proposals, proposal)
	}
	return proposals, rows.Err()
}

func scanProposal(row pgx.Row) (domain.RegistrationProposal, error) {
	var proposal domain.RegistrationProposal
	var command, state string
	var closedAt *time.Time
	if err := row.Scan(&proposal.ID, &command, &proposal.Payload, &proposal.ProposedBy, &proposal.ProposedAt, &state,
		&proposal.ClosedBy, &closedAt, &proposal.Outcome, &proposal.OutcomeDetail); err != nil {
		return domain.RegistrationProposal{}, err
	}
	parsed, known := domain.ParseChannelCommand(command)
	if !known {
		return domain.RegistrationProposal{}, fmt.Errorf("registration proposal %s has an unknown command %q", proposal.ID, command)
	}
	proposal.Command = parsed
	proposal.State = domain.ProposalState(state)
	if closedAt != nil {
		proposal.ClosedAt = *closedAt
	}
	return proposal, nil
}
