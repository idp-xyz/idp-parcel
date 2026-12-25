package postgres

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// openStatementMembers 是没作废的单上某一种行指着的标识，一次收成一个集合再比：逐笔去对账单里找，几万笔要把对账单册扫那么多遍。
// DISTINCT 让规划器估得出行数、用哈希（同 customerChargeProgress）。
func openStatementMembers(lines, member string) string {
	return `(SELECT DISTINCT line->>'` + member + `'
		   FROM settlement_accounting.customer_statement AS open
		  CROSS JOIN LATERAL jsonb_array_elements(open.` + lines + `) AS line
		 WHERE open.tenant_id = $1 AND open.voided_at IS NULL)`
}

// unbilledAccountTable 是还有钱没出账的应收账户。三种钱的「没出账」与截单各自的判据同一条：ListCycleCutCandidates、
// ListUnbilledForCutoff、ListUnbilledCompensations；只收账户自己币种的。三份都按账户聚好再连，互不相乘。
var unbilledAccountTable = `(
	SELECT account.tenant_id, account.account_id, account.legal_entity_id, account.counterparty_id, account.currency,
	       COALESCE(charges.held, 0) AS charge_count, COALESCE(charges.minor, 0) AS charge_minor,
	       charges.earliest, charges.latest, COALESCE(charges.unattributed, 0) AS unattributed_count,
	       COALESCE(adjusted.held, 0) AS adjustment_count, COALESCE(adjusted.minor, 0) AS adjustment_minor,
	       COALESCE(owed.held, 0) AS compensation_count, COALESCE(owed.minor, 0) AS compensation_minor
	  FROM settlement_accounting.settlement_account AS account
	  LEFT JOIN (
	       SELECT c.settlement_account_id AS account_id, c.settlement_currency AS currency, count(*) AS held, sum(c.settlement_minor)::bigint AS minor,
	              min(c.attribution_date) AS earliest, max(c.attribution_date) AS latest, count(*) FILTER (WHERE c.attribution_date IS NULL) AS unattributed
	         FROM settlement_accounting.customer_charge AS c
	        WHERE c.tenant_id = $1 AND c.stage = 'CONFIRMED'
	          AND c.charge_id NOT IN ` + openStatementMembers("lines", "charge") + `
	        GROUP BY 1, 2) AS charges
	    ON charges.account_id = account.account_id AND charges.currency = account.currency
	  LEFT JOIN (
	       SELECT c.settlement_account_id AS account_id, a.settlement_currency AS currency, count(*) AS held,
	              sum(CASE a.direction WHEN 'DEBIT' THEN a.settlement_minor ELSE -a.settlement_minor END)::bigint AS minor
	         FROM settlement_accounting.charge_adjustment AS a
	         JOIN settlement_accounting.customer_charge AS c ON c.tenant_id = a.tenant_id AND c.charge_id = a.charge_id AND c.stage = 'CONFIRMED'
	        WHERE a.tenant_id = $1
	          AND a.adjustment_id NOT IN ` + openStatementMembers("adjustment_lines", "adjustment") + `
	          AND NOT EXISTS (
	              SELECT 1 FROM settlement_accounting.subsequent_inclusion AS i
	               WHERE i.tenant_id = a.tenant_id AND i.adjustment_id = a.adjustment_id AND i.withdrawn_at IS NULL)
	        GROUP BY 1, 2) AS adjusted
	    ON adjusted.account_id = account.account_id AND adjusted.currency = account.currency
	  LEFT JOIN (
	       SELECT c.account_id, c.currency, count(*) AS held, sum(c.entry_minor)::bigint AS minor
	         FROM settlement_accounting.claim_compensation AS c
	        WHERE c.tenant_id = $1 AND c.method = 'OFFSET' AND c.superseded_at IS NULL AND c.entry_minor <> 0
	          AND c.compensation_id NOT IN ` + openStatementMembers("compensation_lines", "compensation") + `
	        GROUP BY 1, 2) AS owed
	    ON owed.account_id = account.account_id AND owed.currency = account.currency
	 WHERE account.tenant_id = $1 AND account.direction = 'RECEIVABLE'
	   AND (charges.held IS NOT NULL OR adjusted.held IS NOT NULL OR owed.held IS NOT NULL)
) AS u`

// unbilledAccountSchedule 接上算下一次出单要的几样：这一户的周期、最近一版对账安排、截到了哪一天，与租户登没登截单时点。
const unbilledAccountSchedule = `
	LEFT JOIN settlement_accounting.statement_cycle AS cycle ON cycle.tenant_id = u.tenant_id AND cycle.account_id = u.account_id
	LEFT JOIN LATERAL (
	     SELECT arranged.timezone_name, arranged.cutoff_minute
	       FROM settlement_accounting.statement_arrangement AS arranged
	      WHERE arranged.tenant_id = u.tenant_id AND arranged.account_id = u.account_id
	      ORDER BY arranged.revision DESC LIMIT 1) AS arrangement ON true`

const unbilledAccountColumns = `u.account_id, u.legal_entity_id, u.counterparty_id, u.currency, u.charge_count, u.charge_minor,
	to_char(u.earliest, 'YYYY-MM-DD'), to_char(u.latest, 'YYYY-MM-DD'), u.unattributed_count, u.adjustment_count, u.adjustment_minor,
	u.compensation_count, u.compensation_minor,
	cycle.tenant_id, cycle.account_id, cycle.cycle_kind, cycle.closing_weekday, cycle.closing_month_day, to_char(cycle.since_date, 'YYYY-MM-DD'),
	arrangement.timezone_name, arrangement.cutoff_minute,
	(SELECT to_char(max(cut.closing_date), 'YYYY-MM-DD')
	   FROM settlement_accounting.statement_cycle_cut AS cut
	  WHERE cut.tenant_id = u.tenant_id AND cut.account_id = u.account_id),
	EXISTS (SELECT 1 FROM settlement_accounting.settlement_moment AS adopted
	         WHERE adopted.tenant_id = u.tenant_id AND adopted.moment = 'CUT_OFF')`

var unbilledAccountPages = ports.UnbilledAccountPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"account": "u.account_id"},
	Identity: []string{"u.account_id"},
	Filters:  map[string]string{"account": "u.account_id", "customer": "u.counterparty_id"},
	Keyword:  []string{"u.account_id", "u.counterparty_id"},
})

func (catalogue *StatementCatalogue) ListUnbilledAccounts(
	ctx context.Context,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.UnbilledAccountRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.UnbilledAccountRow], error) {
		return cataloguepage.Result[ports.UnbilledAccountRow]{}, fmt.Errorf("list unbilled accounts: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := cutToVisible("u.tenant_id = $1", []any{tenant.String()}, visible, "u.account_id IN "+visibleAccountsSQL)
	plan, err := unbilledAccountPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(unbilledAccountTable), plan.Args...).Scan(&total); err != nil {
		return fail(fmt.Errorf("count: %w", err))
	}
	rows, err := querier.Query(ctx, plan.PageSQL(unbilledAccountColumns, unbilledAccountTable+unbilledAccountSchedule), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()
	entries := make([]ports.UnbilledAccountRow, 0, limit)
	for rows.Next() {
		var (
			row                   ports.UnbilledAccountRow
			earliest, latest      *string
			schedule              accountScheduleColumns
			adoptedCutOffInTenant bool
		)
		if err := rows.Scan(&row.Account, &row.LegalEntity, &row.Counterparty, &row.Currency, &row.ChargeCount, &row.ChargeMinor,
			&earliest, &latest, &row.UnattributedCount, &row.AdjustmentCount, &row.AdjustmentMinor, &row.CompensationCount, &row.CompensationMinor,
			&schedule.tenant, &schedule.account, &schedule.kind, &schedule.weekday, &schedule.monthDay, &schedule.since,
			&schedule.zone, &schedule.minute, &schedule.lastCut, &adoptedCutOffInTenant); err != nil {
			return fail(err)
		}
		row.EarliestAttribution, row.LatestAttribution = catalogueText(earliest), catalogueText(latest)
		if err := schedule.next(&row, adoptedCutOffInTenant); err != nil {
			return fail(fmt.Errorf("account %s: %w", row.Account, err))
		}
		entries = append(entries, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	page, err := cataloguepage.Finish(query, entries, limit, total, func(row ports.UnbilledAccountRow, _ string) cataloguepage.Position {
		return cataloguepage.Position{Value: row.Account, Identity: []string{row.Account}}
	})
	if err != nil {
		return fail(err)
	}
	return page, nil
}

// accountScheduleColumns 是一户的周期、对账安排与截到哪一天，没登的那几格为空。
type accountScheduleColumns struct {
	tenant, account, kind, since, zone, lastCut *string
	weekday, monthDay, minute                   *int
}

// next 照到点截单的走法求下一个还没截的截止日与它能截的那一刻。
func (schedule accountScheduleColumns) next(row *ports.UnbilledAccountRow, adopted bool) error {
	switch {
	case !adopted:
		row.AutoCut = ports.StatementAutoCutNoMoment
		return nil
	case schedule.kind == nil:
		row.AutoCut = ports.StatementAutoCutNoCycle
		return nil
	case schedule.zone == nil || schedule.minute == nil:
		row.AutoCut = ports.StatementAutoCutNoArrangement
		return nil
	}
	record, err := cycleFrom(*schedule.tenant, *schedule.account, *schedule.kind, *schedule.since, schedule.weekday, schedule.monthDay)
	if err != nil {
		return err
	}
	arrangement, err := domain.NewStatementArrangement(record.Cycle.Account(), *schedule.zone, *schedule.minute)
	if err != nil {
		return err
	}
	var last domain.AttributionDate
	if schedule.lastCut != nil {
		if last, err = domain.ParseAttributionDate(*schedule.lastCut); err != nil {
			return err
		}
	}
	closing, found := record.Cycle.NextClosing(last)
	if !found {
		return fmt.Errorf("the cycle names no closing after %s", last)
	}
	at, err := arrangement.ClosingInstant(closing)
	if err != nil {
		return err
	}
	at = at.UTC()
	row.AutoCut, row.NextClosing, row.NextCutAt = ports.StatementAutoCutScheduled, closing.String(), &at
	return nil
}
