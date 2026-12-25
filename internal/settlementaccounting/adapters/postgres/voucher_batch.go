package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// VoucherBatches 是凭证批次册：抬头、经过、凭证与来源四张表，一批在一笔事务里落齐。
type VoucherBatches struct {
	db *bentopg.DB
}

func NewVoucherBatches(db *bentopg.DB) (*VoucherBatches, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &VoucherBatches{db: db}, nil
}

var _ ports.VoucherBatchStore = (*VoucherBatches)(nil)

func lockLedgerBook(ctx context.Context, executor bentopg.Executor, tenant domain.TenantID, entity domain.LegalEntityReference) error {
	_, err := executor.Exec(ctx,
		`SELECT pg_advisory_xact_lock(hashtext('settlement_accounting.ledger_book'), hashtext($1 || chr(31) || $2))`,
		tenant.String(), entity.String())
	return err
}

func (repository *VoucherBatches) LockLedgerBook(ctx context.Context, tenant domain.TenantID, entity domain.LegalEntityReference) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("lock ledger book: %w", err)
	}
	if err := lockLedgerBook(ctx, executor, tenant, entity); err != nil {
		return fmt.Errorf("lock ledger book: %w", err)
	}
	return nil
}

func (repository *VoucherBatches) NextVoucherNumber(
	ctx context.Context, tenant domain.TenantID, entity domain.LegalEntityReference, period domain.AccountingPeriod,
) (int, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return 0, fmt.Errorf("next voucher number: %w", err)
	}
	var next int
	if err := querier.QueryRow(ctx, `
		SELECT COALESCE(max(last_number), 0) + 1
		  FROM settlement_accounting.voucher_batch
		 WHERE tenant_id = $1 AND legal_entity_id = $2 AND period = $3 AND state <> 'VOIDED'`,
		tenant.String(), entity.String(), period.String()).Scan(&next); err != nil {
		return 0, fmt.Errorf("next voucher number: %w", err)
	}
	return next, nil
}

func (repository *VoucherBatches) HasVouchers(ctx context.Context, tenant domain.TenantID, entity domain.LegalEntityReference) (bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("has vouchers: %w", err)
	}
	var found bool
	if err := querier.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM settlement_accounting.voucher_batch
		                WHERE tenant_id = $1 AND legal_entity_id = $2 AND state <> 'VOIDED')`,
		tenant.String(), entity.String()).Scan(&found); err != nil {
		return false, fmt.Errorf("has vouchers: %w", err)
	}
	return found, nil
}

func (repository *VoucherBatches) SaveVoucherBatch(
	ctx context.Context, tenant domain.TenantID, batch ports.VoucherBatch, composition domain.VoucherComposition, event ports.VoucherBatchEvent,
) (ports.VoucherBatch, error) {
	fail := func(err error) (ports.VoucherBatch, error) {
		return ports.VoucherBatch{}, fmt.Errorf("save voucher batch: %w", err)
	}
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	if err := executor.QueryRow(ctx, `
		SELECT COALESCE(max(sequence), 0) + 1
		  FROM settlement_accounting.voucher_batch
		 WHERE tenant_id = $1 AND legal_entity_id = $2 AND period = $3`,
		tenant.String(), batch.LegalEntity, batch.Period).Scan(&batch.Sequence); err != nil {
		return fail(err)
	}
	batch.ID = fmt.Sprintf("%s/%s/%d", batch.LegalEntity, batch.Period, batch.Sequence)
	batch.State = ports.VoucherBatchGenerated
	if _, err := executor.Exec(ctx, `
		INSERT INTO settlement_accounting.voucher_batch
		       (tenant_id, batch_id, legal_entity_id, period, sequence, book_revision, book_currency, first_number, last_number,
		        voucher_count, source_count, book_minor, content_digest, state)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
		tenant.String(), batch.ID, batch.LegalEntity, batch.Period, batch.Sequence, batch.BookRevision, batch.BookCurrency,
		batch.FirstNumber, batch.LastNumber, batch.Vouchers, batch.Sources, batch.BookMinor, batch.Digest, string(batch.State)); err != nil {
		return fail(err)
	}
	if err := saveVoucherBatchEvent(ctx, executor, tenant, batch.ID, event); err != nil {
		return fail(err)
	}
	numbers, documents := make([]int32, 0, len(composition.Vouchers)), make([]string, 0, len(composition.Vouchers))
	for _, voucher := range composition.Vouchers {
		raw, err := json.Marshal(voucher)
		if err != nil {
			return fail(err)
		}
		numbers, documents = append(numbers, int32(voucher.Number)), append(documents, string(raw))
	}
	if _, err := executor.Exec(ctx, `
		INSERT INTO settlement_accounting.voucher (tenant_id, batch_id, voucher_number, document)
		SELECT $1, $2, line.number, line.document::jsonb FROM unnest($3::int[], $4::text[]) AS line(number, document)`,
		tenant.String(), batch.ID, numbers, documents); err != nil {
		return fail(err)
	}
	size := len(composition.Sources)
	keys, kinds, papers, dates := make([]string, 0, size), make([]string, 0, size), make([]string, 0, size), make([]string, 0, size)
	parties, currencies := make([]string, 0, size), make([]string, 0, size)
	minors, vouchers := make([]int64, 0, size), make([]int32, 0, size)
	for _, vouched := range composition.Sources {
		source := vouched.Source
		keys, kinds, papers = append(keys, source.Key()), append(kinds, string(source.Kind)), append(papers, source.Document)
		dates, parties, currencies = append(dates, source.Date), append(parties, source.Party), append(currencies, source.Currency)
		minors, vouchers = append(minors, source.Minor), append(vouchers, int32(vouched.Voucher))
	}
	if _, err := executor.Exec(ctx, `
		INSERT INTO settlement_accounting.voucher_source
		       (tenant_id, batch_id, source_key, source_kind, document, business_date, party, currency, amount_minor, voucher_number)
		SELECT $1, $2, line.source_key, line.source_kind, line.document, line.business_date::date, line.party, line.currency, line.minor, line.voucher
		  FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::bigint[], $10::int[])
		       AS line(source_key, source_kind, document, business_date, party, currency, minor, voucher)`,
		tenant.String(), batch.ID, keys, kinds, papers, dates, parties, currencies, minors, vouchers); err != nil {
		return fail(err)
	}
	batch.Events = []ports.VoucherBatchEvent{event}
	return batch, nil
}

func saveVoucherBatchEvent(ctx context.Context, executor bentopg.Executor, tenant domain.TenantID, batch string, event ports.VoucherBatchEvent) error {
	var reason *string
	if event.Reason != "" {
		reason = &event.Reason
	}
	_, err := executor.Exec(ctx, `
		INSERT INTO settlement_accounting.voucher_batch_event (tenant_id, batch_id, sequence, event, occurred_at, operator, reason)
		SELECT $1, $2, COALESCE(max(sequence), 0) + 1, $3, $4, $5, $6
		  FROM settlement_accounting.voucher_batch_event WHERE tenant_id = $1 AND batch_id = $2`,
		tenant.String(), batch, string(event.Kind), event.At.UTC(), event.Operator, reason)
	return err
}

func (repository *VoucherBatches) MoveVoucherBatch(
	ctx context.Context, tenant domain.TenantID, batch string, from, to ports.VoucherBatchState, event ports.VoucherBatchEvent,
) (bool, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("move voucher batch: %w", err)
	}
	tag, err := executor.Exec(ctx, `
		UPDATE settlement_accounting.voucher_batch SET state = $4
		 WHERE tenant_id = $1 AND batch_id = $2 AND state = $3`, tenant.String(), batch, string(from), string(to))
	if err != nil {
		return false, fmt.Errorf("move voucher batch: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return false, nil
	}
	if to == ports.VoucherBatchVoided {
		if _, err := executor.Exec(ctx, `
			UPDATE settlement_accounting.voucher_source SET released = true
			 WHERE tenant_id = $1 AND batch_id = $2 AND NOT released`, tenant.String(), batch); err != nil {
			return false, fmt.Errorf("move voucher batch: release sources: %w", err)
		}
	}
	if err := saveVoucherBatchEvent(ctx, executor, tenant, batch, event); err != nil {
		return false, fmt.Errorf("move voucher batch: %w", err)
	}
	return true, nil
}

const (
	voucherBatchSource  = "settlement_accounting.voucher_batch AS batch"
	voucherBatchColumns = `batch_id, legal_entity_id, period, sequence, book_revision, book_currency, first_number, last_number, voucher_count,
       source_count, book_minor, content_digest, state,
       (SELECT jsonb_agg(jsonb_build_object('kind', event.event, 'at', event.occurred_at, 'operator', event.operator, 'reason', event.reason)
                         ORDER BY event.sequence)
          FROM settlement_accounting.voucher_batch_event AS event
         WHERE event.tenant_id = batch.tenant_id AND event.batch_id = batch.batch_id)`
	voucherBatchSQL = `SELECT ` + voucherBatchColumns + ` FROM ` + voucherBatchSource + ` WHERE tenant_id = $1 AND batch_id = $2`
)

func scanVoucherBatch(row pgx.Row) (ports.VoucherBatch, error) {
	var batch ports.VoucherBatch
	var state string
	var raw []byte
	if err := row.Scan(&batch.ID, &batch.LegalEntity, &batch.Period, &batch.Sequence, &batch.BookRevision, &batch.BookCurrency,
		&batch.FirstNumber, &batch.LastNumber, &batch.Vouchers, &batch.Sources, &batch.BookMinor, &batch.Digest, &state, &raw); err != nil {
		return ports.VoucherBatch{}, err
	}
	batch.State = ports.VoucherBatchState(state)
	var events []struct {
		Kind     string    `json:"kind"`
		At       time.Time `json:"at"`
		Operator string    `json:"operator"`
		Reason   *string   `json:"reason"`
	}
	if err := json.Unmarshal(raw, &events); err != nil {
		return ports.VoucherBatch{}, fmt.Errorf("events of %s: %w", batch.ID, err)
	}
	for _, event := range events {
		entry := ports.VoucherBatchEvent{Kind: ports.VoucherBatchEventKind(event.Kind), At: event.At.UTC(), Operator: event.Operator}
		if event.Reason != nil {
			entry.Reason = *event.Reason
		}
		batch.Events = append(batch.Events, entry)
	}
	return batch, nil
}

func (repository *VoucherBatches) VoucherBatch(ctx context.Context, tenant domain.TenantID, batch string) (ports.VoucherBatch, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return ports.VoucherBatch{}, false, fmt.Errorf("voucher batch: %w", err)
	}
	found, err := scanVoucherBatch(querier.QueryRow(ctx, voucherBatchSQL, tenant.String(), batch))
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.VoucherBatch{}, false, nil
	}
	if err != nil {
		return ports.VoucherBatch{}, false, fmt.Errorf("voucher batch: %w", err)
	}
	return found, true, nil
}

var voucherBatchPages = ports.VoucherBatchPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"period": "period"},
	Identity: []string{"sequence", "legal_entity_id"},
	Filters:  map[string]string{"legalEntity": "legal_entity_id", "period": "period", "state": "state"},
	Keyword:  []string{"batch_id"},
})

func (repository *VoucherBatches) ListVoucherBatches(
	ctx context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.VoucherBatch], error) {
	fail := func(err error) (cataloguepage.Result[ports.VoucherBatch], error) {
		return cataloguepage.Result[ports.VoucherBatch]{}, fmt.Errorf("list voucher batches: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	const base = "tenant_id = $1"
	args := []any{tenant.String()}
	plan, err := voucherBatchPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(voucherBatchSource), plan.Args...).Scan(&total); err != nil {
		return fail(fmt.Errorf("count: %w", err))
	}
	rows, err := querier.Query(ctx, plan.PageSQL(voucherBatchColumns, voucherBatchSource), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()
	batches := make([]ports.VoucherBatch, 0, limit)
	for rows.Next() {
		batch, err := scanVoucherBatch(rows)
		if err != nil {
			return fail(err)
		}
		batches = append(batches, batch)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	rows.Close()
	page, err := cataloguepage.Finish(query, batches, limit, total, func(batch ports.VoucherBatch, _ string) cataloguepage.Position {
		return cataloguepage.Position{Value: batch.Period, Identity: []string{strconv.Itoa(batch.Sequence), batch.LegalEntity}}
	})
	if err != nil {
		return fail(err)
	}
	if page.Facets, err = countFacets(ctx, querier, voucherBatchPages, query, base, args, voucherBatchSource); err != nil {
		return fail(err)
	}
	return page, nil
}

func (repository *VoucherBatches) VoucherStandings(ctx context.Context, tenant domain.TenantID) ([]ports.VoucherEntityStanding, error) {
	fail := func(err error) ([]ports.VoucherEntityStanding, error) {
		return nil, fmt.Errorf("voucher standings: %w", err)
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	rows, err := querier.Query(ctx, `
		SELECT legal_entity_id, max(period), count(*) FILTER (WHERE state = 'GENERATED')
		  FROM settlement_accounting.voucher_batch
		 WHERE tenant_id = $1 AND state <> 'VOIDED'
		 GROUP BY legal_entity_id ORDER BY legal_entity_id`, tenant.String())
	if err != nil {
		return fail(err)
	}
	standings, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (ports.VoucherEntityStanding, error) {
		var standing ports.VoucherEntityStanding
		err := row.Scan(&standing.LegalEntity, &standing.LastPeriod, &standing.Waiting)
		return standing, err
	})
	if err != nil {
		return fail(err)
	}
	return standings, nil
}

func (repository *VoucherBatches) Vouchers(ctx context.Context, tenant domain.TenantID, batch string) ([]domain.Voucher, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("vouchers: %w", err)
	}
	rows, err := querier.Query(ctx, `
		SELECT document FROM settlement_accounting.voucher WHERE tenant_id = $1 AND batch_id = $2 ORDER BY voucher_number`,
		tenant.String(), batch)
	if err != nil {
		return nil, fmt.Errorf("vouchers: %w", err)
	}
	defer rows.Close()
	var vouchers []domain.Voucher
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return nil, fmt.Errorf("vouchers: %w", err)
		}
		var voucher domain.Voucher
		if err := json.Unmarshal(raw, &voucher); err != nil {
			return nil, fmt.Errorf("vouchers: %w", err)
		}
		vouchers = append(vouchers, voucher)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("vouchers: %w", err)
	}
	return vouchers, nil
}

func (repository *VoucherBatches) VoucherSources(
	ctx context.Context, tenant domain.TenantID, batch string, voucher, limit int,
) ([]ports.VouchedSourceRow, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("voucher sources: %w", err)
	}
	rows, err := querier.Query(ctx, `
		SELECT source_key, source_kind, document, business_date::text, party, currency, amount_minor, voucher_number
		  FROM settlement_accounting.voucher_source
		 WHERE tenant_id = $1 AND batch_id = $2 AND voucher_number = $3
		 ORDER BY business_date, source_key LIMIT $4`, tenant.String(), batch, voucher, limit)
	if err != nil {
		return nil, fmt.Errorf("voucher sources: %w", err)
	}
	defer rows.Close()
	var sources []ports.VouchedSourceRow
	for rows.Next() {
		var row ports.VouchedSourceRow
		var kind string
		if err := rows.Scan(&row.Key, &kind, &row.Document, &row.Date, &row.Party, &row.Currency, &row.AmountMinor, &row.Voucher); err != nil {
			return nil, fmt.Errorf("voucher sources: %w", err)
		}
		row.Kind = domain.VoucherSourceKind(kind)
		sources = append(sources, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("voucher sources: %w", err)
	}
	return sources, nil
}
