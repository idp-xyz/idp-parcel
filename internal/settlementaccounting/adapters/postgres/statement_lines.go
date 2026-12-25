package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// FindStatementLines 读一张已发布对账单自己的费用行、调整行与赔付行（单上的不可覆盖快照），连同单上各笔费用在这张单之外的调整；
// 单不在册或看不见答 false。费用是哪几件货的、哪个项目，另从费用册取：那几格形成之后不变，不与单面同一快照也对得上。
func (catalogue *StatementCatalogue) FindStatementLines(
	ctx context.Context,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	number string,
) (ports.StatementLines, bool, error) {
	fail := func(err error) (ports.StatementLines, bool, error) {
		return ports.StatementLines{}, false, fmt.Errorf("find statement lines: %w", err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var (
		found             ports.StatementLines
		publishedAt       time.Time
		voidedAt          *time.Time
		linesJSON         []byte
		adjustmentsJSON   []byte
		compensationsJSON []byte
		claimsJSON        []byte
	)
	condition, args := cutToVisible(`s.tenant_id = $1 AND s.statement_number = $2`, []any{tenant.String(), number}, visible, visibleStatementCondition)
	err = querier.QueryRow(ctx,
		`SELECT statement_number, currency, published_at, voided_at, lines, adjustment_lines, compensation_lines,
		        (SELECT COALESCE(jsonb_object_agg(c.compensation_id, c.claim_reference), '{}'::jsonb)
		           FROM settlement_accounting.claim_compensation AS c
		          WHERE c.tenant_id = s.tenant_id
		            AND s.compensation_lines @> jsonb_build_array(jsonb_build_object('compensation', c.compensation_id)))
		   FROM settlement_accounting.customer_statement AS s
		  WHERE `+condition,
		args...,
	).Scan(&found.StatementNumber, &found.Currency, &publishedAt, &voidedAt, &linesJSON, &adjustmentsJSON, &compensationsJSON, &claimsJSON)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.StatementLines{}, false, nil
	}
	if err != nil {
		return fail(err)
	}
	found.PublishedAt = publishedAt.UTC()
	found.VoidedAt = catalogueInstant(voidedAt)

	// 行模型与写侧同一份（customer_statement.go）：写侧改键名，这里跟着改，不会静默读空。
	var (
		lines         []statementLineRow
		adjustments   []statementAdjustmentRow
		compensations []statementCompensationRow
		claims        map[string]string
	)
	for _, document := range []struct {
		what string
		raw  []byte
		into any
	}{{"费用行", linesJSON, &lines}, {"调整行", adjustmentsJSON, &adjustments}, {"赔付行", compensationsJSON, &compensations}, {"索赔称呼", claimsJSON, &claims}} {
		if err := json.Unmarshal(document.raw, document.into); err != nil {
			return fail(fmt.Errorf("%s解码：%w", document.what, err))
		}
	}
	billed := make([]string, 0, len(lines))
	charges := make([]string, 0, len(lines)+len(adjustments))
	for _, line := range lines {
		billed = append(billed, line.Charge)
	}
	charges = append(charges, billed...)
	for _, line := range adjustments {
		charges = append(charges, line.Charge)
	}
	facts, err := readChargeFacts(ctx, querier, tenant, charges)
	if err != nil {
		return fail(err)
	}
	found.Lines = make([]ports.StatementLineEntry, 0, len(lines))
	for _, line := range lines {
		fact := facts[line.Charge]
		found.Lines = append(found.Lines, ports.StatementLineEntry{
			Charge: line.Charge, AmountMinor: line.AmountMinor, FeeItem: fact.feeItem, AttributionDate: fact.attributionDate, Parcels: fact.parcels,
		})
	}

	carried := make(map[string]statementAdjustmentRow, len(adjustments))
	named := make([]string, 0, len(adjustments))
	for _, line := range adjustments {
		carried[line.Adjustment] = line
		named = append(named, line.Adjustment)
	}
	standing, err := readAdjustmentStandings(ctx, querier, tenant, billed, named)
	if err != nil {
		return fail(err)
	}
	for _, entry := range standing {
		fact := facts[entry.Charge]
		entry.FeeItem, entry.Parcels = fact.feeItem, fact.parcels
		line, onThis := carried[entry.Adjustment]
		if !onThis {
			found.LaterAdjustments = append(found.LaterAdjustments, entry)
			continue
		}
		entry.Direction, entry.AmountMinor, entry.OriginalStatement = line.Direction, line.AmountMinor, line.OriginalStatement
		entry.CarriedOn, entry.SubsequentPeriod = found.StatementNumber, ""
		found.Adjustments = append(found.Adjustments, entry)
	}
	for _, line := range compensations {
		found.Compensations = append(found.Compensations, ports.StatementCompensationEntry{
			Compensation: line.Compensation, Claim: claims[line.Compensation], Parcel: line.Parcel, AmountMinor: line.EntryMinor,
		})
	}
	return found, true, nil
}

type chargeFacts struct {
	feeItem         string
	attributionDate string
	parcels         []string
}

func readChargeFacts(ctx context.Context, querier bentopg.Querier, tenant domain.TenantID, charges []string) (map[string]chargeFacts, error) {
	facts := make(map[string]chargeFacts, len(charges))
	if len(charges) == 0 {
		return facts, nil
	}
	rows, err := querier.Query(ctx,
		`SELECT c.charge_id, c.fee_item, to_char(c.attribution_date, 'YYYY-MM-DD'),
		        ARRAY(SELECT parcel FROM unnest(`+customerChargeParcels+`) AS parcel ORDER BY parcel)
		   FROM settlement_accounting.customer_charge AS c
		  WHERE c.tenant_id = $1 AND c.charge_id = ANY($2::text[])`, tenant.String(), charges)
	if err != nil {
		return nil, fmt.Errorf("charge facts: %w", err)
	}
	var (
		charge string
		fact   chargeFacts
		date   *string
	)
	_, err = pgx.ForEachRow(rows, []any{&charge, &fact.feeItem, &date, &fact.parcels}, func() error {
		fact.attributionDate = catalogueText(date)
		facts[charge] = fact
		fact.parcels = nil
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("charge facts: %w", err)
	}
	return facts, nil
}

// readAdjustmentStandings 读挂在 charges 上的、与 named 点名的各笔调整，连同它此刻在哪张没作废的单上、有没有登过后续纳入。
func readAdjustmentStandings(ctx context.Context, querier bentopg.Querier, tenant domain.TenantID, charges, named []string) ([]ports.StatementAdjustmentEntry, error) {
	if len(charges) == 0 && len(named) == 0 {
		return nil, nil
	}
	rows, err := querier.Query(ctx,
		`SELECT a.adjustment_id, a.charge_id, a.kind, a.direction, a.settlement_minor, a.formed_at, COALESCE(onto.statement_number, ''),
		        CASE WHEN onto.statement_number IS NULL THEN COALESCE((
		            SELECT i.subsequent_period
		              FROM settlement_accounting.subsequent_inclusion AS i
		             WHERE i.tenant_id = a.tenant_id AND i.adjustment_id = a.adjustment_id AND i.withdrawn_at IS NULL
		             LIMIT 1), '') ELSE '' END
		   FROM settlement_accounting.charge_adjustment AS a
		   LEFT JOIN LATERAL (
		        SELECT s.statement_number
		          FROM settlement_accounting.customer_statement AS s
		         WHERE s.tenant_id = a.tenant_id AND s.voided_at IS NULL
		           AND s.adjustment_lines @> jsonb_build_array(jsonb_build_object('adjustment', a.adjustment_id))
		         ORDER BY s.published_at, s.statement_number LIMIT 1) AS onto ON true
		  WHERE a.tenant_id = $1 AND (a.charge_id = ANY($2::text[]) OR a.adjustment_id = ANY($3::text[]))
		  ORDER BY a.formed_at, a.adjustment_id`, tenant.String(), charges, named)
	if err != nil {
		return nil, fmt.Errorf("adjustments: %w", err)
	}
	var (
		entries []ports.StatementAdjustmentEntry
		entry   ports.StatementAdjustmentEntry
	)
	_, err = pgx.ForEachRow(rows, []any{&entry.Adjustment, &entry.Charge, &entry.Kind, &entry.Direction, &entry.AmountMinor, &entry.FormedAt, &entry.CarriedOn, &entry.SubsequentPeriod}, func() error {
		entry.FormedAt = entry.FormedAt.UTC()
		entries = append(entries, entry)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("adjustments: %w", err)
	}
	return entries, nil
}
