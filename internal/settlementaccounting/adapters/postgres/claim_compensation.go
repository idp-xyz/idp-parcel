package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/compensationjson"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ClaimCompensations 是赔付核定册：写核定、截单时取还没上单的、上列，行模型只有一份。进展不落列，从对账单行与资金核销现算——
// 存一份就要在作废、撤销核销时逐处改回来。
type ClaimCompensations struct {
	db *bentopg.DB
}

func NewClaimCompensations(db *bentopg.DB) (*ClaimCompensations, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &ClaimCompensations{db: db}, nil
}

var (
	_ ports.ClaimCompensationStore     = (*ClaimCompensations)(nil)
	_ ports.UnbilledCompensations      = (*ClaimCompensations)(nil)
	_ ports.ClaimCompensationCatalogue = (*ClaimCompensations)(nil)
)

// claimCompensationSource 把每次核定接上它的去向：带它的那张未作废对账单、指着它的付款映射、已核到它身上的付款净额。
const claimCompensationSource = `settlement_accounting.claim_compensation AS c
	LEFT JOIN LATERAL (
	    SELECT s.statement_number
	      FROM settlement_accounting.customer_statement AS s
	     WHERE c.method = 'OFFSET'
	       AND s.tenant_id = c.tenant_id
	       AND s.account_id = c.account_id
	       AND s.voided_at IS NULL
	       AND s.compensation_lines @> jsonb_build_array(jsonb_build_object('compensation', c.compensation_id))
	     LIMIT 1) AS carried ON true
	LEFT JOIN LATERAL (
	    SELECT EXISTS (
	               SELECT 1
	                 FROM settlement_accounting.funds_mapping AS m
	                WHERE c.method = 'PAYOUT'
	                  AND m.tenant_id = c.tenant_id
	                  AND m.target_kind = 'CUSTOMER_COMPENSATION'
	                  AND m.target_ref = c.compensation_id) AS mapped) AS payment ON true
	LEFT JOIN LATERAL (
	    SELECT COALESCE(SUM(
	               CASE elem->>'direction'
	                   WHEN 'DEBIT' THEN (elem->>'amountMinor')::bigint
	                   WHEN 'CREDIT' THEN -(elem->>'amountMinor')::bigint
	                   ELSE 0
	               END), 0)::bigint AS minor
	      FROM settlement_accounting.settlement_application AS app
	     CROSS JOIN LATERAL jsonb_array_elements(app.allocations) AS elem
	     WHERE c.method = 'PAYOUT'
	       AND app.tenant_id = c.tenant_id
	       AND app.reversal_basis IS NULL
	       AND elem->>'targetKind' = 'CUSTOMER_COMPENSATION'
	       AND elem->>'target' = c.compensation_id) AS paid ON true`

const claimCompensationProgress = `(CASE
	WHEN c.superseded_at IS NOT NULL THEN 'SUPERSEDED'
	WHEN c.entry_minor = 0 THEN 'NOTHING_TO_GIVE'
	WHEN c.method = 'OFFSET' AND carried.statement_number IS NOT NULL THEN 'ON_STATEMENT'
	WHEN c.method = 'OFFSET' THEN 'AWAITING_STATEMENT'
	WHEN paid.minor >= c.entry_minor THEN 'PAID'
	WHEN paid.minor > 0 THEN 'PARTLY_PAID'
	ELSE 'AWAITING_PAYMENT' END)`

const claimCompensationColumns = `c.compensation_id, c.claim_batch, c.claim_item, c.claim_reference, c.customer_id, c.sequence, c.parcel_id, c.conclusion_version,
	c.legal_entity_id, c.account_id, c.currency, c.goods_minor, c.freight_minor, c.entry_minor, c.method,
	c.computation, COALESCE(c.reason, ''), c.decided_by, c.decided_at,
	COALESCE(c.superseded_by, ''), COALESCE(carried.statement_number, ''), payment.mapped, paid.minor, ` + claimCompensationProgress

func scanClaimCompensation(row pgx.Row) (ports.ClaimCompensationStanding, error) {
	var (
		id, batch, item, parcel, legalEntity, account, currency, method string
		computation                                                     []byte
		mapped                                                          bool
		spec                                                            domain.RehydrateClaimCompensationSpec
		standing                                                        ports.ClaimCompensationStanding
	)
	if err := row.Scan(&id, &batch, &item, &spec.Reference, &spec.Customer, &spec.Sequence, &parcel, &spec.ConclusionVersion,
		&legalEntity, &account, &currency, &spec.GoodsMinor, &spec.FreightMinor, &spec.EntryMinor, &method,
		&computation, &spec.Reason, &spec.DecidedBy, &spec.DecidedAt,
		&standing.SupersededBy, &standing.Statement, &mapped, &standing.PaidMinor, &standing.Progress); err != nil {
		return ports.ClaimCompensationStanding{}, err
	}
	var err error
	if spec.ID, err = domain.NewClaimCompensationID(id); err != nil {
		return ports.ClaimCompensationStanding{}, err
	}
	if spec.Claim, err = domain.NewCompensatedClaim(batch, item); err != nil {
		return ports.ClaimCompensationStanding{}, err
	}
	if spec.Parcel, err = domain.NewParcelReference(parcel); err != nil {
		return ports.ClaimCompensationStanding{}, err
	}
	if spec.Scope, err = settlementScopeFrom(legalEntity, account, currency); err != nil {
		return ports.ClaimCompensationStanding{}, err
	}
	spec.Method, _ = domain.CompensationMethodNamed(method)
	if spec.Computation, err = compensationjson.Unmarshal(computation); err != nil {
		return ports.ClaimCompensationStanding{}, err
	}
	if standing.Compensation, err = domain.RehydrateClaimCompensation(spec); err != nil {
		return ports.ClaimCompensationStanding{}, fmt.Errorf("claim compensation %s: %w", id, err)
	}
	standing.Superseded = standing.SupersededBy != ""
	// 映射上了就算给出去了，不等核销：银行流水已经指明付的是这一笔，再改定只能记差额。
	standing.Delivered = standing.Statement != "" || mapped || standing.PaidMinor != 0
	return standing, nil
}

func settlementScopeFrom(legalEntity, account, currency string) (domain.SettlementScope, error) {
	entity, err := domain.NewLegalEntityReference(legalEntity)
	if err != nil {
		return domain.SettlementScope{}, err
	}
	accountID, err := domain.NewSettlementAccountID(account)
	if err != nil {
		return domain.SettlementScope{}, err
	}
	code, err := domain.NewCurrencyCode(currency)
	if err != nil {
		return domain.SettlementScope{}, err
	}
	return domain.NewSettlementScope(entity, accountID, code)
}

func (repository *ClaimCompensations) ListForClaim(
	ctx context.Context,
	tenant domain.TenantID,
	claim domain.CompensatedClaim,
) ([]ports.ClaimCompensationStanding, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list claim compensations: %w", err)
	}
	return queryClaimCompensations(ctx, querier,
		`c.tenant_id = $1 AND c.claim_batch = $2 AND c.claim_item = $3 ORDER BY c.sequence`,
		tenant.String(), claim.Batch(), claim.Item())
}

// LockForClaim 分两句：先锁行，再另起一句读去向。并成一句时，等锁的那一路在锁放开后去向仍是它开始等之前的快照，读不到先到
// 那张刚发布的对账单（同 ClaimSettlementTargets.LockClaimTarget）。
func (repository *ClaimCompensations) LockForClaim(
	ctx context.Context,
	tenant domain.TenantID,
	claim domain.CompensatedClaim,
) ([]ports.ClaimCompensationStanding, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("lock claim compensations: %w", err)
	}
	if _, err := executor.Exec(ctx,
		`SELECT 1
		   FROM settlement_accounting.claim_compensation
		  WHERE tenant_id = $1 AND claim_batch = $2 AND claim_item = $3
		  ORDER BY compensation_id
		    FOR UPDATE`,
		tenant.String(), claim.Batch(), claim.Item()); err != nil {
		return nil, fmt.Errorf("lock claim compensations: %w", err)
	}
	return repository.ListForClaim(ctx, tenant, claim)
}

// ListUnbilledCompensations 同样先锁再读，理由同 LockForClaim：两张单同时截，后到的那张要读到先到那张已经带走了哪几笔。
func (repository *ClaimCompensations) ListUnbilledCompensations(
	ctx context.Context,
	tenant domain.TenantID,
	account domain.SettlementAccountID,
	currency domain.CurrencyCode,
) ([]domain.ClaimCompensation, error) {
	const unbilled = `c.tenant_id = $1 AND c.account_id = $2 AND c.currency = $3
		   AND c.method = 'OFFSET' AND c.superseded_at IS NULL AND c.entry_minor <> 0`
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list unbilled compensations: %w", err)
	}
	if _, err := executor.Exec(ctx,
		`SELECT 1
		   FROM settlement_accounting.claim_compensation AS c
		  WHERE `+unbilled+`
		    AND NOT EXISTS (
		        SELECT 1
		          FROM settlement_accounting.customer_statement AS s
		         WHERE s.tenant_id = c.tenant_id
		           AND s.account_id = c.account_id
		           AND s.voided_at IS NULL
		           AND s.compensation_lines @> jsonb_build_array(jsonb_build_object('compensation', c.compensation_id)))
		  ORDER BY c.compensation_id
		    FOR UPDATE OF c`,
		tenant.String(), account.String(), currency.String()); err != nil {
		return nil, fmt.Errorf("list unbilled compensations: %w", err)
	}
	standings, err := queryClaimCompensations(ctx, executor,
		unbilled+` AND carried.statement_number IS NULL ORDER BY c.decided_at, c.compensation_id`,
		tenant.String(), account.String(), currency.String())
	if err != nil {
		return nil, fmt.Errorf("list unbilled compensations: %w", err)
	}
	compensations := make([]domain.ClaimCompensation, 0, len(standings))
	for _, standing := range standings {
		compensations = append(compensations, standing.Compensation)
	}
	return compensations, nil
}

func queryClaimCompensations(
	ctx context.Context,
	querier bentopg.Querier,
	condition string,
	args ...any,
) ([]ports.ClaimCompensationStanding, error) {
	rows, err := querier.Query(ctx,
		`SELECT `+claimCompensationColumns+` FROM `+claimCompensationSource+` WHERE `+condition, args...)
	if err != nil {
		return nil, fmt.Errorf("read claim compensations: %w", err)
	}
	defer rows.Close()
	standings := []ports.ClaimCompensationStanding{}
	for rows.Next() {
		standing, err := scanClaimCompensation(rows)
		if err != nil {
			return nil, fmt.Errorf("read claim compensations: %w", err)
		}
		standings = append(standings, standing)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read claim compensations: %w", err)
	}
	return standings, nil
}

func (repository *ClaimCompensations) Save(
	ctx context.Context,
	tenant domain.TenantID,
	compensation domain.ClaimCompensation,
	superseded []domain.ClaimCompensationID,
	recordedAt time.Time,
) (ports.ClaimCompensationSaveOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return ports.ClaimCompensationSaveOutcomeInvalid, fmt.Errorf("save claim compensation: %w", err)
	}
	computation, err := compensationjson.Marshal(compensation.Computation())
	if err != nil {
		return ports.ClaimCompensationSaveOutcomeInvalid, fmt.Errorf("save claim compensation: %w", err)
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO settlement_accounting.claim_compensation
			(tenant_id, compensation_id, claim_batch, claim_item, sequence, parcel_id, conclusion_version,
			 legal_entity_id, account_id, currency, goods_minor, freight_minor, entry_minor, method,
			 computation, reason, decided_by, decided_at, recorded_at, claim_reference, customer_id)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NULLIF($16, ''), $17, $18, $19, $20, $21)
		 ON CONFLICT (tenant_id, claim_batch, claim_item, sequence) DO NOTHING`,
		tenant.String(), compensation.ID().String(), compensation.Claim().Batch(), compensation.Claim().Item(),
		compensation.Sequence(), compensation.Parcel().String(), compensation.ConclusionVersion(),
		compensation.Scope().LegalEntity().String(), compensation.Scope().Account().String(),
		compensation.Scope().Currency().String(),
		compensation.GoodsMinor(), compensation.FreightMinor(), compensation.EntryMinor(), compensation.Method().String(),
		computation, compensation.Reason(), compensation.DecidedBy(), compensation.DecidedAt(), recordedAt.UTC(),
		compensation.Reference(), compensation.Customer())
	if err != nil {
		return ports.ClaimCompensationSaveOutcomeInvalid, fmt.Errorf("save claim compensation: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ports.ClaimCompensationSequenceTaken, nil
	}
	if len(superseded) == 0 {
		return ports.ClaimCompensationSaved, nil
	}
	ids := make([]string, 0, len(superseded))
	for _, id := range superseded {
		ids = append(ids, id.String())
	}
	tag, err = executor.Exec(ctx,
		`UPDATE settlement_accounting.claim_compensation
		    SET superseded_by = $3, superseded_at = $4
		  WHERE tenant_id = $1 AND compensation_id = ANY($2::text[]) AND superseded_at IS NULL`,
		tenant.String(), ids, compensation.ID().String(), compensation.DecidedAt())
	if err != nil {
		return ports.ClaimCompensationSaveOutcomeInvalid, fmt.Errorf("supersede claim compensations: %w", err)
	}
	if tag.RowsAffected() != int64(len(ids)) {
		return ports.ClaimCompensationSaveOutcomeInvalid, fmt.Errorf(
			"supersede claim compensations: %d of %d were still standing", tag.RowsAffected(), len(ids))
	}
	return ports.ClaimCompensationSaved, nil
}

var claimCompensationPages = ports.ClaimCompensationPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"decidedAt": "c.decided_at"},
	Identity: []string{"c.compensation_id"},
	Filters: map[string]string{
		"progress": claimCompensationProgress, "method": "c.method",
		"parcel": "c.parcel_id", "customer": "c.customer_id", "compensation": "c.compensation_id",
	},
	Keyword:   []string{"c.compensation_id", "c.claim_reference", "c.claim_item", "c.customer_id", "c.parcel_id", "c.account_id"},
	KeywordOr: "parcel",
})

func (repository *ClaimCompensations) ListClaimCompensations(
	ctx context.Context,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ClaimCompensationStanding], error) {
	fail := func(err error) (cataloguepage.Result[ports.ClaimCompensationStanding], error) {
		return cataloguepage.Result[ports.ClaimCompensationStanding]{}, fmt.Errorf("list claim compensations: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := cutToVisible("c.tenant_id = $1", []any{tenant.String()}, visible, visibleCompensationCondition)
	plan, err := claimCompensationPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(claimCompensationSource), plan.Args...).Scan(&total); err != nil {
		return fail(fmt.Errorf("count: %w", err))
	}
	rows, err := querier.Query(ctx, plan.PageSQL(claimCompensationColumns, claimCompensationSource), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()
	var standings []ports.ClaimCompensationStanding
	for rows.Next() {
		standing, err := scanClaimCompensation(rows)
		if err != nil {
			return fail(err)
		}
		standings = append(standings, standing)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	rows.Close()
	page, err := cataloguepage.Finish(query, standings, limit, total, claimCompensationPosition)
	if err != nil {
		return fail(err)
	}
	facets, err := claimCompensationPages.FacetPlans(query, base, args)
	if err != nil {
		return fail(err)
	}
	page.Facets = make(cataloguepage.Facets, len(facets))
	for _, facet := range facets {
		rows, err := querier.Query(ctx, facet.SQL(claimCompensationSource), facet.Args...)
		if err != nil {
			return fail(fmt.Errorf("count %s: %w", facet.Dimension, err))
		}
		found := make(map[string]int64)
		var value string
		var count int64
		if _, err := pgx.ForEachRow(rows, []any{&value, &count}, func() error {
			found[value] = count
			return nil
		}); err != nil {
			return fail(fmt.Errorf("count %s: %w", facet.Dimension, err))
		}
		page.Facets[facet.Dimension] = facet.Counts(found)
	}
	return page, nil
}

func claimCompensationPosition(row ports.ClaimCompensationStanding, _ string) cataloguepage.Position {
	return cataloguepage.Position{
		Value:    cataloguepage.FormatInstant(row.Compensation.DecidedAt()),
		Identity: []string{row.Compensation.ID().String()},
	}
}
