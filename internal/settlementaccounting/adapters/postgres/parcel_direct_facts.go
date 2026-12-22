package postgres

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ParcelDirectFacts 从本上下文的费用与成本册，以及服务形态、发生项成员、集运与按票请求，读一件包裹的直接成本选料。
// 结算应用不 import party-commercial 的领域包；形态只取形态册上的词。
//
// 一笔供应商金额落到哪几件包裹，照它所依发生项的成员在发生那一刻展开集运单元来定：单元里装着什么由节点作业答（units），
// 本适配器只拿候选——曾经装过这件包裹的单元——去找可能载有它的发生项，载没载以展开的答复为准。没装 units 时成员一律
// 当包裹看。
type ParcelDirectFacts struct {
	db    *bentopg.DB
	units ports.UnitParcelsView
}

func NewParcelDirectFacts(db *bentopg.DB) (*ParcelDirectFacts, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &ParcelDirectFacts{db: db}, nil
}

// WithUnits 装上集运单元的按时刻展开。生产装配必须装上；不装，挂在集运单元上的发生项展开不到包裹，它的成本落不到任何一件。
func (reader *ParcelDirectFacts) WithUnits(units ports.UnitParcelsView) *ParcelDirectFacts {
	reader.units = units
	return reader
}

var _ ports.ParcelDirectFactsView = (*ParcelDirectFacts)(nil)

// occurrenceKey 是一版发生项。
type occurrenceKey struct {
	id      string
	version string
}

// occurrenceParcels 是一版发生项展开到的包裹（升序）与展开时有没有认不出的实物。
type occurrenceParcels struct {
	parcels    []string
	unresolved bool
}

func (reader *ParcelDirectFacts) LoadParcelDirectFacts(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
) (ports.ParcelDirectFacts, error) {
	querier, err := reader.db.ReadExecutor(ctx)
	if err != nil {
		return ports.ParcelDirectFacts{}, fmt.Errorf("load parcel direct facts: %w", err)
	}
	var facts ports.ParcelDirectFacts
	if err := querier.QueryRow(ctx, serviceFormSQL, tenant.String(), parcel.String()).Scan(&facts.ServiceForm); err != nil {
		return ports.ParcelDirectFacts{}, fmt.Errorf("load parcel direct facts: service form: %w", err)
	}
	if err := querier.QueryRow(ctx, finalizedSQL, tenant.String(), parcel.String()).Scan(&facts.Finalized); err != nil {
		return ports.ParcelDirectFacts{}, fmt.Errorf("load parcel direct facts: final outcome: %w", err)
	}
	occurrences, err := reader.occurrencesCarrying(ctx, querier, candidateOccurrencesSQL, tenant, parcel.String())
	if err != nil {
		return ports.ParcelDirectFacts{}, fmt.Errorf("load parcel direct facts: occurrences: %w", err)
	}
	ids, versions := make([]string, 0, len(occurrences)), make([]string, 0, len(occurrences))
	for key := range occurrences {
		ids, versions = append(ids, key.id), append(versions, key.version)
	}
	if facts.UnformedSupplierCosts, err = unformedSupplierCosts(ctx, querier, tenant.String(), ids, versions); err != nil {
		return ports.ParcelDirectFacts{}, fmt.Errorf("load parcel direct facts: unformed supplier cost: %w", err)
	}
	if facts.UnsettledCustomsCharges, err = unsettledCustomsCharges(ctx, querier, tenant.String(), parcel.String()); err != nil {
		return ports.ParcelDirectFacts{}, fmt.Errorf("load parcel direct facts: unsettled customs charges: %w", err)
	}
	if err := querier.QueryRow(ctx, unauditedSupplierCostSQL, tenant.String(), ids, versions, parcel.String()).Scan(&facts.UnauditedSupplierCost); err != nil {
		return ports.ParcelDirectFacts{}, fmt.Errorf("load parcel direct facts: unaudited supplier cost: %w", err)
	}

	for _, confirmed := range []bool{false, true} {
		direct, err := directAmounts(ctx, querier, customerAmountSQL, tenant.String(), parcel.String(), confirmed)
		if err != nil {
			return ports.ParcelDirectFacts{}, fmt.Errorf("load parcel direct facts: customer charges: %w", err)
		}
		side := ports.SharedEstimate
		if confirmed {
			facts.Receivables, side = direct, ports.SharedReceivable
		} else {
			facts.Estimates = direct
		}
		shipment, err := reader.shipmentCharges(ctx, querier, tenant.String(), parcel.String(), confirmed)
		if err != nil {
			return ports.ParcelDirectFacts{}, fmt.Errorf("load parcel direct facts: shipment charges: %w", err)
		}
		for _, charge := range shipment {
			if len(charge.Members) == 1 {
				amount := ports.DirectAmount{Source: charge.Source, Currency: charge.Currency, AmountMinor: charge.AmountMinor, At: charge.At}
				if confirmed {
					facts.Receivables = append(facts.Receivables, amount)
				} else {
					facts.Estimates = append(facts.Estimates, amount)
				}
				continue
			}
			charge.Side = side
			facts.Shared = append(facts.Shared, charge)
		}
	}

	split := func(rows []occurrenceAmount, side ports.SharedSide, direct *[]ports.DirectAmount) {
		for _, row := range rows {
			members, carried := occurrences[row.occurrence]
			if !carried {
				continue
			}
			if len(members.parcels) == 1 && !members.unresolved {
				*direct = append(*direct, row.amount)
				continue
			}
			facts.Shared = append(facts.Shared, ports.SharedAmount{
				Side: side, Source: row.amount.Source, Currency: row.amount.Currency, AmountMinor: row.amount.AmountMinor,
				At: row.amount.At, FeeItem: row.feeItem, Members: members.parcels, UnresolvedMembers: members.unresolved,
			})
		}
	}
	for _, step := range []struct {
		name     string
		query    string
		side     ports.SharedSide
		direct   *[]ports.DirectAmount
		adjusted string
	}{
		{"expected costs", expectedCostSQL, ports.SharedExpectedCost, &facts.ExpectedCosts, adjustmentCostSQL},
		{"payables", payableSQL, ports.SharedPayable, &facts.Payables, adjustmentPayableSQL},
		{"credits", creditSQL, ports.SharedCredit, &facts.Credits, adjustmentCreditSQL},
	} {
		rows, err := occurrenceAmounts(ctx, querier, step.query, tenant.String(), ids, versions)
		if err != nil {
			return ports.ParcelDirectFacts{}, fmt.Errorf("load parcel direct facts: %s: %w", step.name, err)
		}
		split(rows, step.side, step.direct)
		// 人工登记的只落在这一件上就是直接金额，落在几件上就与按票、按发生项的共享金额同一条路分。
		adjusted, err := manualAmounts(ctx, querier, step.adjusted, tenant.String(), parcel.String())
		if err != nil {
			return ports.ParcelDirectFacts{}, fmt.Errorf("load parcel direct facts: %s on adjustments: %w", step.name, err)
		}
		for _, row := range adjusted {
			if len(row.parcels) == 1 {
				*step.direct = append(*step.direct, row.amount)
				continue
			}
			facts.Shared = append(facts.Shared, ports.SharedAmount{
				Side: step.side, Source: row.amount.Source, Currency: row.amount.Currency, AmountMinor: row.amount.AmountMinor,
				At: row.amount.At, FeeItem: row.feeItem, Members: row.parcels,
			})
		}
	}
	return facts, nil
}

// occurrencesCarrying 找载有这件包裹的每一版发生项：候选是成员里直接有它、或有曾经装过它的集运单元的那几版；每一版再按它
// 发生那一刻展开成员，展开里确有这一件才算。
func (reader *ParcelDirectFacts) occurrencesCarrying(
	ctx context.Context,
	querier directAmountQuery,
	candidatesSQL string,
	tenant domain.TenantID,
	parcel string,
) (map[occurrenceKey]occurrenceParcels, error) {
	rows, err := querier.Query(ctx, candidatesSQL, tenant.String(), parcel)
	if err != nil {
		return nil, err
	}
	type candidate struct {
		key     occurrenceKey
		at      time.Time
		members []string
	}
	candidates := []candidate{}
	for rows.Next() {
		var row candidate
		if err := rows.Scan(&row.key.id, &row.key.version, &row.at, &row.members); err != nil {
			rows.Close()
			return nil, err
		}
		candidates = append(candidates, row)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	carrying := map[occurrenceKey]occurrenceParcels{}
	for _, row := range candidates {
		expanded, err := reader.expand(ctx, tenant, row.members, row.at)
		if err != nil {
			return nil, err
		}
		for _, member := range expanded.parcels {
			if member == parcel {
				carrying[row.key] = expanded
				break
			}
		}
	}
	return carrying, nil
}

// HolderUnits 交回曾经装过这件包裹的集运单元（逐层往上），升序。按段判成本到没到齐时，经单元走过的段要连同单元一起问。
func (reader *ParcelDirectFacts) HolderUnits(ctx context.Context, tenant domain.TenantID, parcel domain.ParcelReference) ([]string, error) {
	querier, err := reader.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("holder units: %w", err)
	}
	rows, err := querier.Query(ctx, holderUnitsCTE+`
SELECT unit_id FROM holder ORDER BY unit_id`, tenant.String(), parcel.String())
	if err != nil {
		return nil, fmt.Errorf("holder units: %w", err)
	}
	defer rows.Close()
	units := []string{}
	for rows.Next() {
		var unit string
		if err := rows.Scan(&unit); err != nil {
			return nil, fmt.Errorf("holder units: %w", err)
		}
		units = append(units, unit)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("holder units: %w", err)
	}
	return units, nil
}

// expand 把发生项的成员按那一刻展开成包裹：是集运单元的问节点作业那一刻装着哪几件（套着的袋逐层展开），其余就是包裹。
func (reader *ParcelDirectFacts) expand(ctx context.Context, tenant domain.TenantID, members []string, at time.Time) (occurrenceParcels, error) {
	seen := map[string]bool{}
	expanded := occurrenceParcels{}
	add := func(parcel string) {
		if !seen[parcel] {
			seen[parcel] = true
			expanded.parcels = append(expanded.parcels, parcel)
		}
	}
	for _, member := range members {
		if reader.units == nil {
			add(member)
			continue
		}
		unit, parcels, unresolved, err := reader.units.ParcelsInUnitAt(ctx, tenant, member, at)
		if err != nil {
			return occurrenceParcels{}, fmt.Errorf("expand %s at %s: %w", member, at, err)
		}
		if !unit {
			add(member)
			continue
		}
		expanded.unresolved = expanded.unresolved || unresolved
		for _, parcel := range parcels {
			add(parcel)
		}
	}
	sort.Strings(expanded.parcels)
	return expanded, nil
}

// shipmentCharges 是按票（委托）计、成员里有这一件的客户费用；成员取请求上冻结的那一份。
func (reader *ParcelDirectFacts) shipmentCharges(
	ctx context.Context,
	querier directAmountQuery,
	tenant, parcel string,
	confirmed bool,
) ([]ports.SharedAmount, error) {
	rows, err := querier.Query(ctx, shipmentChargeSQL, tenant, parcel, confirmed)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	charges := []ports.SharedAmount{}
	for rows.Next() {
		var charge ports.SharedAmount
		if err := rows.Scan(&charge.Source, &charge.Currency, &charge.AmountMinor, &charge.At, &charge.FeeItem, &charge.Members); err != nil {
			return nil, err
		}
		charge.At = charge.At.UTC()
		sort.Strings(charge.Members)
		charges = append(charges, charge)
	}
	return charges, rows.Err()
}

// CustomerAmounts 只供按收入分摊取权重，用费用原额：一件按终局收零的货若以零作权重，同袋各件的成本就都分不出来。
func (reader *ParcelDirectFacts) CustomerAmounts(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
	confirmed bool,
) ([]ports.DirectAmount, error) {
	querier, err := reader.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("customer amounts: %w", err)
	}
	amounts, err := directAmounts(ctx, querier, customerOriginalAmountSQL, tenant.String(), parcel.String(), confirmed)
	if err != nil {
		return nil, fmt.Errorf("customer amounts: %w", err)
	}
	return amounts, nil
}

// ChargeEvaluations 交回每件包裹当前（预估口径）或已确认（已确认口径）客户费用所依的评价引用；按重分摊据以取计价重量。
func (reader *ParcelDirectFacts) ChargeEvaluations(
	ctx context.Context,
	tenant domain.TenantID,
	parcels []string,
	confirmed bool,
) (map[string][]string, error) {
	querier, err := reader.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("charge evaluations: %w", err)
	}
	rows, err := querier.Query(ctx, chargeEvaluationsSQL, tenant.String(), parcels, confirmed)
	if err != nil {
		return nil, fmt.Errorf("charge evaluations: %w", err)
	}
	defer rows.Close()
	evaluations := map[string][]string{}
	for rows.Next() {
		var parcel, evaluation string
		if err := rows.Scan(&parcel, &evaluation); err != nil {
			return nil, fmt.Errorf("charge evaluations: %w", err)
		}
		evaluations[parcel] = append(evaluations[parcel], evaluation)
	}
	return evaluations, rows.Err()
}

func (reader *ParcelDirectFacts) ParcelsOfCharge(
	ctx context.Context,
	tenant domain.TenantID,
	charge domain.CustomerChargeID,
) ([]domain.ParcelReference, error) {
	return reader.parcels(ctx,
		`SELECT parcel_id FROM (
		     SELECT request.parcel_id
		       FROM settlement_accounting.sell_request_charge AS formed
		       JOIN settlement_accounting.sell_evaluation_request AS request USING (tenant_id, request_id)
		      WHERE tenant_id = $1 AND formed.charge_id = $2
		     UNION
		     SELECT unnest(request.member_ids)
		       FROM settlement_accounting.shipment_sell_request_charge AS formed
		       JOIN settlement_accounting.shipment_sell_evaluation_request AS request USING (tenant_id, request_id)
		      WHERE tenant_id = $1 AND formed.charge_id = $2
		 ) AS touched
		 ORDER BY parcel_id`,
		tenant.String(), charge.String())
}

func (reader *ParcelDirectFacts) ParcelsOfOccurrence(
	ctx context.Context,
	tenant domain.TenantID,
	occurrence domain.ChargeOccurrenceID,
	version domain.OccurrenceVersion,
) ([]domain.ParcelReference, error) {
	return reader.parcelsOfOccurrence(ctx, tenant, occurrenceKey{id: occurrence.String(), version: version.String()})
}

func (reader *ParcelDirectFacts) parcelsOfOccurrence(ctx context.Context, tenant domain.TenantID, key occurrenceKey) ([]domain.ParcelReference, error) {
	querier, err := reader.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("parcels of occurrence: %w", err)
	}
	var at time.Time
	var members []string
	err = querier.QueryRow(ctx,
		`SELECT occurrence.occurred_at,
		        COALESCE(array_agg(member.object_ref ORDER BY member.object_ref) FILTER (WHERE member.object_ref IS NOT NULL), '{}')
		   FROM `+chargeOccurrenceSource+` AS occurrence
		   LEFT JOIN `+chargeOccurrenceMemberSource+` AS member
		     ON member.tenant_id = occurrence.tenant_id
		    AND member.occurrence_ref = occurrence.occurrence_ref
		    AND member.validity_version = occurrence.validity_version
		  WHERE occurrence.tenant_id = $1 AND occurrence.occurrence_ref = $2 AND occurrence.validity_version = $3
		  GROUP BY occurrence.occurred_at`,
		tenant.String(), key.id, key.version,
	).Scan(&at, &members)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("parcels of occurrence: %w", err)
	}
	expanded, err := reader.expand(ctx, tenant, members, at)
	if err != nil {
		return nil, fmt.Errorf("parcels of occurrence: %w", err)
	}
	parcels := make([]domain.ParcelReference, 0, len(expanded.parcels))
	for _, raw := range expanded.parcels {
		parcel, err := domain.NewParcelReference(raw)
		if err != nil {
			return nil, fmt.Errorf("parcels of occurrence: %w", err)
		}
		parcels = append(parcels, parcel)
	}
	return parcels, nil
}

func (reader *ParcelDirectFacts) ParcelsOfPayable(
	ctx context.Context,
	tenant domain.TenantID,
	payable domain.PayableID,
) ([]domain.ParcelReference, error) {
	querier, err := reader.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("parcels of payable: %w", err)
	}
	var occurrence, version string
	err = querier.QueryRow(ctx,
		`SELECT cost.occurrence_id, cost.occurrence_version
		   FROM settlement_accounting.audited_payable AS payable
		   JOIN settlement_accounting.supplier_expected_cost AS cost
		     ON cost.tenant_id = payable.tenant_id
		    AND cost.version = payable.expected_version
		  WHERE payable.tenant_id = $1 AND payable.payable_id = $2`,
		tenant.String(), payable.String(),
	).Scan(&occurrence, &version)
	if errors.Is(err, pgx.ErrNoRows) {
		// 不是评价形成的成本：这笔应付依的若是一笔人工登记的成本，它直接指着包裹。
		return reader.parcels(ctx,
			`SELECT unnest(adjustment.parcel_ids)
			   FROM settlement_accounting.audited_payable AS payable
			   JOIN settlement_accounting.supplier_cost_adjustment AS adjustment
			     ON adjustment.tenant_id = payable.tenant_id
			    AND adjustment.version = payable.expected_version
			  WHERE payable.tenant_id = $1 AND payable.payable_id = $2`,
			tenant.String(), payable.String())
	}
	if err != nil {
		return nil, fmt.Errorf("parcels of payable: %w", err)
	}
	return reader.parcelsOfOccurrence(ctx, tenant, occurrenceKey{id: occurrence, version: version})
}

func (reader *ParcelDirectFacts) parcels(ctx context.Context, query string, args ...any) ([]domain.ParcelReference, error) {
	querier, err := reader.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("parcel refs: %w", err)
	}
	rows, err := querier.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("parcel refs: %w", err)
	}
	defer rows.Close()
	var parcels []domain.ParcelReference
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return nil, fmt.Errorf("parcel refs: %w", err)
		}
		parcel, err := domain.NewParcelReference(raw)
		if err != nil {
			return nil, fmt.Errorf("parcel refs: %w", err)
		}
		parcels = append(parcels, parcel)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("parcel refs: %w", err)
	}
	return parcels, nil
}

type directAmountQuery interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

func directAmounts(ctx context.Context, querier directAmountQuery, query, tenant, parcel string, confirmed bool) ([]ports.DirectAmount, error) {
	rows, err := querier.Query(ctx, query, tenant, parcel, confirmed)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var amounts []ports.DirectAmount
	for rows.Next() {
		var amount ports.DirectAmount
		if err := rows.Scan(&amount.Source, &amount.Currency, &amount.AmountMinor, &amount.At); err != nil {
			return nil, err
		}
		amount.At = amount.At.UTC()
		amounts = append(amounts, amount)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return amounts, nil
}

// manualAmount 是一笔人工登记的供应商金额，连同它的费用项目与落在的那几件（升序）。
type manualAmount struct {
	amount  ports.DirectAmount
	feeItem string
	parcels []string
}

func manualAmounts(ctx context.Context, querier directAmountQuery, query, tenant, parcel string) ([]manualAmount, error) {
	rows, err := querier.Query(ctx, query, tenant, parcel)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	amounts := []manualAmount{}
	for rows.Next() {
		var row manualAmount
		if err := rows.Scan(&row.amount.Source, &row.amount.Currency, &row.amount.AmountMinor, &row.amount.At, &row.feeItem, &row.parcels); err != nil {
			return nil, err
		}
		row.amount.At = row.amount.At.UTC()
		amounts = append(amounts, row)
	}
	return amounts, rows.Err()
}

// occurrenceAmount 是一笔依发生项的供应商金额，连同它的费用项目与所依那一版发生项。
type occurrenceAmount struct {
	amount     ports.DirectAmount
	feeItem    string
	occurrence occurrenceKey
}

func occurrenceAmounts(ctx context.Context, querier directAmountQuery, query, tenant string, ids, versions []string) ([]occurrenceAmount, error) {
	rows, err := querier.Query(ctx, query, tenant, ids, versions)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	amounts := []occurrenceAmount{}
	for rows.Next() {
		var row occurrenceAmount
		if err := rows.Scan(&row.amount.Source, &row.amount.Currency, &row.amount.AmountMinor, &row.amount.At,
			&row.feeItem, &row.occurrence.id, &row.occurrence.version); err != nil {
			return nil, err
		}
		row.amount.At = row.amount.At.UTC()
		amounts = append(amounts, row)
	}
	return amounts, rows.Err()
}

// adjustedChargeSQL 是一笔费用算进毛利的金额：已确认口径连同调整，预估口径照原额。
const adjustedChargeSQL = `CASE WHEN $3::boolean THEN (charge.settlement_minor + COALESCE((
                 SELECT SUM(CASE adjustment.direction WHEN 'DEBIT' THEN adjustment.settlement_minor ELSE -adjustment.settlement_minor END)
                   FROM settlement_accounting.charge_adjustment AS adjustment
                  WHERE adjustment.tenant_id = charge.tenant_id AND adjustment.charge_id = charge.charge_id
                    AND adjustment.settlement_currency = charge.settlement_currency), 0))::bigint
            ELSE charge.settlement_minor END`

// 直接记在这一件上的客户费用（逐件评价的请求）；confirmed 为真时只取已确认行，金额连同调整。重新称重后只结差额的，前后两代请求指着同一笔费用，
// 只算一次。
const customerAmountSQL = `
SELECT DISTINCT charge.charge_id,
       charge.settlement_currency,
       ` + adjustedChargeSQL + `,
       CASE WHEN $3::boolean THEN COALESCE(charge.confirmed_at, charge.formed_at)
            ELSE COALESCE(charge.source_occurred_at, charge.formed_at) END
  FROM settlement_accounting.sell_evaluation_request AS request
  JOIN settlement_accounting.sell_request_charge AS formed
    ON formed.tenant_id = request.tenant_id
   AND formed.request_id = request.request_id
  JOIN settlement_accounting.customer_charge AS charge
    ON charge.tenant_id = formed.tenant_id
   AND charge.charge_id = formed.charge_id
 WHERE request.tenant_id = $1
   AND request.parcel_id = $2
   AND request.state = 'FORMED'
   AND NOT EXISTS (
        SELECT 1
          FROM settlement_accounting.customer_charge_supersession AS superseded
         WHERE superseded.tenant_id = charge.tenant_id
           AND superseded.charge_id = charge.charge_id
   )
   AND ($3::boolean IS FALSE OR charge.stage = 'CONFIRMED')`

var customerOriginalAmountSQL = strings.Replace(customerAmountSQL, adjustedChargeSQL, "charge.settlement_minor", 1)

// 按票（委托）计、请求冻结的成员里有这一件的客户费用；时刻的取法与逐件的相同。
const shipmentChargeSQL = `
SELECT charge.charge_id,
       charge.settlement_currency,
       ` + adjustedChargeSQL + `,
       CASE WHEN $3::boolean THEN COALESCE(charge.confirmed_at, charge.formed_at)
            ELSE COALESCE(charge.source_occurred_at, charge.formed_at) END,
       charge.fee_item,
       request.member_ids
  FROM settlement_accounting.shipment_sell_evaluation_request AS request
  JOIN settlement_accounting.shipment_sell_request_charge AS formed
    ON formed.tenant_id = request.tenant_id
   AND formed.request_id = request.request_id
  JOIN settlement_accounting.customer_charge AS charge
    ON charge.tenant_id = formed.tenant_id
   AND charge.charge_id = formed.charge_id
 WHERE request.tenant_id = $1
   AND request.member_ids @> ARRAY[$2]::text[]
   AND request.state = 'FORMED'
   AND NOT EXISTS (
        SELECT 1
          FROM settlement_accounting.customer_charge_supersession AS superseded
         WHERE superseded.tenant_id = charge.tenant_id
           AND superseded.charge_id = charge.charge_id
   )
   AND ($3::boolean IS FALSE OR charge.stage = 'CONFIRMED')`

// 各件客户费用所依的评价（逐件请求），按重分摊取计价重量用。重新称重后几笔费用可以依着不同代的评价：已确认的只结差额、仍指着旧的，
// 新出现的项目依着新的。同一计费时点只取最晚形成的那笔所依的，重量以最近一次为准。
const chargeEvaluationsSQL = `
SELECT DISTINCT ON (request.parcel_id, request.billing_moment) request.parcel_id, charge.evaluation_ref
  FROM settlement_accounting.sell_evaluation_request AS request
  JOIN settlement_accounting.sell_request_charge AS formed
    ON formed.tenant_id = request.tenant_id
   AND formed.request_id = request.request_id
  JOIN settlement_accounting.customer_charge AS charge
    ON charge.tenant_id = formed.tenant_id
   AND charge.charge_id = formed.charge_id
 WHERE request.tenant_id = $1
   AND request.parcel_id = ANY($2::text[])
   AND request.state = 'FORMED'
   AND NOT EXISTS (
        SELECT 1
          FROM settlement_accounting.customer_charge_supersession AS superseded
         WHERE superseded.tenant_id = charge.tenant_id
           AND superseded.charge_id = charge.charge_id
   )
   AND ($3::boolean IS FALSE OR charge.stage = 'CONFIRMED')
 ORDER BY request.parcel_id, request.billing_moment, charge.formed_at DESC, charge.charge_id`

// holderUnitsCTE 是曾经装过这件包裹（$2）的集运单元，逐层往上找套着它的袋。只用来缩小范围，装没装由按时刻展开答。
// 实物认成哪件包裹看收寄记录上的关联；这里只拿它找候选，不替节点作业判身份。
const holderUnitsCTE = `
WITH RECURSIVE holder(unit_id) AS (
    SELECT fact.unit_id
      FROM node_operations.consolidation_fact AS fact
     WHERE fact.tenant_id = $1
       AND fact.action = 'ADD_MEMBER'
       AND (fact.member_id = $2
            OR fact.member_id IN (SELECT reception.intake ->> 'unit'
                                    FROM node_operations.reception AS reception
                                   WHERE reception.tenant_id = $1
                                     AND reception.intake ->> 'association' = $2))
    UNION
    SELECT fact.unit_id
      FROM node_operations.consolidation_fact AS fact
      JOIN holder ON fact.member_id = holder.unit_id
     WHERE fact.tenant_id = $1
       AND fact.action = 'ADD_MEMBER'
)`

// 候选发生项：成员里直接有这一件，或有曾经装过它的集运单元。
const everyCandidateOccurrenceSQL = candidateOccurrenceHead + candidateOccurrenceTail

// 算钱时用的候选。有人凭原件登了一个报关批次的报关费，就认那一笔，按协议算的那几条不再算进来，免得同一件事减两次；已经有审核应付
// 依着的照算——那是真要付的钱。
const candidateOccurrencesSQL = candidateOccurrenceHead + notReplacedByManualFee + candidateOccurrenceTail

const candidateOccurrenceHead = holderUnitsCTE + `
SELECT occurrence.occurrence_ref,
       occurrence.validity_version,
       occurrence.occurred_at,
       array_agg(member.object_ref ORDER BY member.object_ref)
  FROM ` + chargeOccurrenceSource + ` AS occurrence
  JOIN ` + chargeOccurrenceMemberSource + ` AS member
    ON member.tenant_id = occurrence.tenant_id
   AND member.occurrence_ref = occurrence.occurrence_ref
   AND member.validity_version = occurrence.validity_version
 WHERE occurrence.tenant_id = $1
   AND EXISTS (
        SELECT 1
          FROM ` + chargeOccurrenceMemberSource + ` AS mine
         WHERE mine.tenant_id = occurrence.tenant_id
           AND mine.occurrence_ref = occurrence.occurrence_ref
           AND mine.validity_version = occurrence.validity_version
           AND (mine.object_ref = $2 OR mine.object_ref IN (SELECT unit_id FROM holder))
   )`

const notReplacedByManualFee = `
   AND NOT (
        EXISTS (
            SELECT 1
              FROM settlement_accounting.supplier_cost_adjustment AS manual
             WHERE occurrence.reason = 'CUSTOMS_CLEARANCE'
               AND manual.tenant_id = occurrence.tenant_id
               AND manual.declaration_ref = occurrence.scope_ref
               AND manual.kind = 'CUSTOMS_FEE'
               AND manual.withdrawn_at IS NULL
        )
        AND NOT EXISTS (
            SELECT 1
              FROM settlement_accounting.supplier_expected_cost AS cost
              JOIN settlement_accounting.audited_payable AS payable
                ON payable.tenant_id = cost.tenant_id AND payable.expected_version = cost.version
             WHERE cost.tenant_id = occurrence.tenant_id
               AND cost.occurrence_id = occurrence.occurrence_ref
               AND cost.occurrence_version = occurrence.validity_version
        )
   )`

const candidateOccurrenceTail = `
 GROUP BY occurrence.occurrence_ref, occurrence.validity_version, occurrence.occurred_at`

// 载有这一件的那几版发生项（$2、$3 两列成对）上的当前链头预期成本。
const expectedCostSQL = `
SELECT cost.version,
       cost.settlement_currency,
       cost.settlement_minor,
       cost.occurred_at,
       cost.fee_item,
       cost.occurrence_id,
       cost.occurrence_version
  FROM settlement_accounting.supplier_expected_cost AS cost
  JOIN unnest($2::text[], $3::text[]) AS touched(occurrence_id, occurrence_version)
    ON touched.occurrence_id = cost.occurrence_id
   AND touched.occurrence_version = cost.occurrence_version
 WHERE cost.tenant_id = $1
   AND NOT cost.withdrawn
   AND NOT EXISTS (
        SELECT 1
          FROM settlement_accounting.supplier_expected_cost AS later
         WHERE later.tenant_id = cost.tenant_id
           AND later.prior_version = cost.version
   )`

// 落在这件包裹上、没撤下的人工登记成本：它直接指着包裹，不经发生项。折本位币按服务发生那一刻，没有这一格的按登记时刻。
const adjustmentCostSQL = `
SELECT adjustment.version,
       adjustment.currency,
       adjustment.amount_minor,
       COALESCE(adjustment.incurred_at, adjustment.registered_at),
       adjustment.fee_item,
       adjustment.parcel_ids
  FROM settlement_accounting.supplier_cost_adjustment AS adjustment
 WHERE adjustment.tenant_id = $1
   AND adjustment.parcel_ids @> ARRAY[$2]::text[]
   AND adjustment.withdrawn_at IS NULL`

// 依着那几版发生项上预期成本的每一笔应付，不看它在哪一期账单上。
const payableSQL = `
SELECT payable.payable_id,
       payable.currency,
       payable.amount_minor,
       payable.audited_at,
       cost.fee_item,
       cost.occurrence_id,
       cost.occurrence_version
  FROM settlement_accounting.audited_payable AS payable
  JOIN settlement_accounting.supplier_expected_cost AS cost
    ON cost.tenant_id = payable.tenant_id
   AND cost.version = payable.expected_version
  JOIN unnest($2::text[], $3::text[]) AS touched(occurrence_id, occurrence_version)
    ON touched.occurrence_id = cost.occurrence_id
   AND touched.occurrence_version = cost.occurrence_version
 WHERE payable.tenant_id = $1`

// 依着人工登记成本的应付：它经那一笔直接指到包裹。
const adjustmentPayableSQL = `
SELECT payable.payable_id,
       payable.currency,
       payable.amount_minor,
       payable.audited_at,
       adjustment.fee_item,
       adjustment.parcel_ids
  FROM settlement_accounting.audited_payable AS payable
  JOIN settlement_accounting.supplier_cost_adjustment AS adjustment
    ON adjustment.tenant_id = payable.tenant_id
   AND adjustment.version = payable.expected_version
 WHERE payable.tenant_id = $1
   AND adjustment.parcel_ids @> ARRAY[$2]::text[]`

// 贷项经它回指的应付指到那几版发生项；每笔贷项只取它最新的那一版。
const creditSQL = `
SELECT note.note_id || '@' || note.note_version,
       note.currency,
       note.amount_minor,
       COALESCE(note.issued_at, note.recorded_at),
       cost.fee_item,
       cost.occurrence_id,
       cost.occurrence_version
  FROM settlement_accounting.supplier_credit_note AS note
  JOIN settlement_accounting.audited_payable AS payable
    ON payable.tenant_id = note.tenant_id
   AND payable.payable_id = note.payable_id
  JOIN settlement_accounting.supplier_expected_cost AS cost
    ON cost.tenant_id = payable.tenant_id
   AND cost.version = payable.expected_version
  JOIN unnest($2::text[], $3::text[]) AS touched(occurrence_id, occurrence_version)
    ON touched.occurrence_id = cost.occurrence_id
   AND touched.occurrence_version = cost.occurrence_version
 WHERE note.tenant_id = $1
   AND note.recorded_at = (
        SELECT max(current_note.recorded_at)
          FROM settlement_accounting.supplier_credit_note AS current_note
         WHERE current_note.tenant_id = note.tenant_id
           AND current_note.note_id = note.note_id
   )`

// 依着人工登记成本的应付上的贷项。
const adjustmentCreditSQL = `
SELECT note.note_id || '@' || note.note_version,
       note.currency,
       note.amount_minor,
       COALESCE(note.issued_at, note.recorded_at),
       adjustment.fee_item,
       adjustment.parcel_ids
  FROM settlement_accounting.supplier_credit_note AS note
  JOIN settlement_accounting.audited_payable AS payable
    ON payable.tenant_id = note.tenant_id
   AND payable.payable_id = note.payable_id
  JOIN settlement_accounting.supplier_cost_adjustment AS adjustment
    ON adjustment.tenant_id = payable.tenant_id
   AND adjustment.version = payable.expected_version
 WHERE note.tenant_id = $1
   AND note.recorded_at = (
        SELECT max(current_note.recorded_at)
          FROM settlement_accounting.supplier_credit_note AS current_note
         WHERE current_note.tenant_id = note.tenant_id
           AND current_note.note_id = note.note_id
   )
   AND adjustment.parcel_ids @> ARRAY[$2]::text[]`

// 取已接受委托上、接受基线那一版提交申报的服务产品，再取它当前生效版本的形态。
// 处理尝试上的服务产品只在停顿时写下，接受之后认的是基线那一版，不是最近一次停顿。
// 两份已接受委托同时盖住这件包裹时不挑一份，交空串。申报值两侧空白不是另一个产品。
// 不可观察时交空串，不把空当成面单渠道。
const serviceFormSQL = `
SELECT COALESCE((
    SELECT form.form
      FROM parcel_shipment.shipment_request AS request
      JOIN LATERAL (
            SELECT CASE
                     WHEN request.snapshot #>> '{currentVersion,versionId}'
                          = request.snapshot #>> '{baseline,submissionVersion}'
                     THEN request.snapshot #>> '{currentVersion,requestedProduct}'
                     ELSE (
                         SELECT prior #>> '{requestedProduct}'
                           FROM jsonb_array_elements(
                                  COALESCE(request.snapshot -> 'priorVersions', '[]'::jsonb)
                                ) AS prior
                          WHERE prior #>> '{versionId}'
                                = request.snapshot #>> '{baseline,submissionVersion}'
                          LIMIT 1
                     )
                   END AS product
      ) AS declared ON TRUE
      JOIN party_commercial.service_product_form AS form
        ON form.tenant_id = request.tenant_id
       AND form.object_kind = 1
       AND form.object_id = btrim(declared.product)
      JOIN party_commercial.commercial_version AS version
        ON version.tenant_id = form.tenant_id
       AND version.object_kind = form.object_kind
       AND version.object_id = form.object_id
       AND version.version_label = form.version_label
       AND version.status = 3
     WHERE request.tenant_id = $1
       AND request.state = 2
       AND request.declared_parcel_ids @> ARRAY[$2]::text[]
       AND request.snapshot -> 'baseline' -> 'declaredParcelIds' ? $2
       AND declared.product IS NOT NULL
       AND btrim(declared.product) <> ''
       AND (
            SELECT count(*)
              FROM parcel_shipment.shipment_request AS other
             WHERE other.tenant_id = request.tenant_id
               AND other.state = 2
               AND other.declared_parcel_ids @> ARRAY[$2]::text[]
       ) = 1
     ORDER BY version.published_at DESC
     LIMIT 1
), '')`

// 小包托运给这一件的当前终局已终局（任何种类）：之后不会再有新的一段。
const finalizedSQL = `
SELECT EXISTS (
    SELECT 1
      FROM parcel_shipment.final_outcome
     WHERE tenant_id = $1
       AND parcel_id = $2
       AND is_current
       AND finalized
)`

// unformedSupplierCosts 交回预期成本还没形成的那几版发生项，按发生项与版本排；实际履约发生项带上它计的段。
func unformedSupplierCosts(ctx context.Context, querier directAmountQuery, tenant string, ids, versions []string) ([]ports.UnformedOccurrence, error) {
	rows, err := querier.Query(ctx, unformedSupplierCostSQL, tenant, ids, versions)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	unformed := []ports.UnformedOccurrence{}
	for rows.Next() {
		var row ports.UnformedOccurrence
		if err := rows.Scan(&row.Occurrence, &row.Version, &row.Segment, &row.Declaration); err != nil {
			return nil, err
		}
		unformed = append(unformed, row)
	}
	return unformed, rows.Err()
}

// 载有这一件、没有失效的某一版发生项（$2、$3 两列成对），采购评价已经发起，却还没有当前预期成本：代次链头停着或还在算，
// 或发起就停了。负向结束（零额）的那一段不该有成本，不算。没发起过评价的发生项不在此列：BUY 触发册上没有那个原因，结算
// 不给它算成本。
// 实际履约发生项的范围就是它计的那一段（transport-fulfillment 的 SegmentOccurrenceScope），照它点名段；别的原因没有段。
// 报关收费发生项的范围是申报单元，同样点名出来，财务据它找到是哪一批。
const unformedSupplierCostSQL = `
SELECT unformed.occurrence_id,
       unformed.occurrence_version,
       coalesce((SELECT occurrence.scope_ref
                   FROM transport_fulfillment.transport_charge_occurrence AS occurrence
                  WHERE occurrence.tenant_id = $1
                    AND occurrence.occurrence_ref = unformed.occurrence_id
                    AND occurrence.validity_version = unformed.occurrence_version
                    AND occurrence.reason = 'ACTUAL_FULFILLMENT'), ''),
       coalesce((SELECT charge.scope_ref
                   FROM customs_compliance.customs_charge_occurrence AS charge
                  WHERE charge.tenant_id = $1
                    AND charge.occurrence_ref = unformed.occurrence_id
                    AND charge.validity_version = unformed.occurrence_version), '')
  FROM (
    SELECT request.occurrence_id, request.occurrence_version
      FROM settlement_accounting.evaluation_request AS request
      JOIN unnest($2::text[], $3::text[]) AS touched(occurrence_id, occurrence_version)
        ON touched.occurrence_id = request.occurrence_id
       AND touched.occurrence_version = request.occurrence_version
     WHERE request.tenant_id = $1
       AND request.negative_end IS NULL
       AND NOT EXISTS (SELECT 1 FROM settlement_accounting.evaluation_request AS next
                        WHERE next.tenant_id = request.tenant_id AND next.previous_request_id = request.request_id)
       AND NOT EXISTS (SELECT 1 FROM settlement_accounting.supplier_cost_occurrence_invalidation AS invalidation
                        WHERE invalidation.tenant_id = request.tenant_id
                          AND invalidation.occurrence_id = request.occurrence_id
                          AND invalidation.invalidated_version = request.occurrence_version)
       AND NOT EXISTS (SELECT 1 FROM settlement_accounting.supplier_expected_cost AS cost
                        WHERE cost.tenant_id = request.tenant_id
                          AND cost.occurrence_id = request.occurrence_id
                          AND cost.occurrence_version = request.occurrence_version
                          AND NOT cost.withdrawn)
    UNION
    SELECT stall.occurrence_id, stall.occurrence_version
      FROM settlement_accounting.buy_evaluation_initiation_stall AS stall
      JOIN unnest($2::text[], $3::text[]) AS touched(occurrence_id, occurrence_version)
        ON touched.occurrence_id = stall.occurrence_id
       AND touched.occurrence_version = stall.occurrence_version
     WHERE stall.tenant_id = $1
       AND NOT EXISTS (SELECT 1 FROM settlement_accounting.evaluation_request AS request
                        WHERE request.tenant_id = stall.tenant_id
                          AND request.occurrence_id = stall.occurrence_id
                          AND request.occurrence_version = stall.occurrence_version)
       AND NOT EXISTS (SELECT 1 FROM settlement_accounting.supplier_cost_occurrence_invalidation AS invalidation
                        WHERE invalidation.tenant_id = stall.tenant_id
                          AND invalidation.occurrence_id = stall.occurrence_id
                          AND invalidation.invalidated_version = stall.occurrence_version)
  ) AS unformed
 ORDER BY unformed.occurrence_id, unformed.occurrence_version`

// unsettledCustomsCharges 交回载着这一件、已经全部放行、报关费却还说不清的申报单元，按单元排。
func unsettledCustomsCharges(ctx context.Context, querier directAmountQuery, tenant, parcel string) ([]ports.UnsettledCustomsCharge, error) {
	rows, err := querier.Query(ctx, unsettledCustomsChargeSQL, tenant, parcel)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	unsettled := []ports.UnsettledCustomsCharge{}
	for rows.Next() {
		var row ports.UnsettledCustomsCharge
		if err := rows.Scan(&row.Declaration, &row.HandlerStated); err != nil {
			return nil, err
		}
		unsettled = append(unsettled, row)
	}
	return unsettled, rows.Err()
}

// 判断册上说得清的几格不在此列：自己报、写明不收费、已记下发生项（成本到没到由发生项那一支答）；有人凭原件手登了这一批的报关费，
// 也算说清了。还没放行的也不在：报关行的活还没做完，账还没到时候。
const unsettledCustomsChargeSQL = `
SELECT unit.unit_id, judgement.standing <> 'HANDLER_NOT_STATED'
  FROM customs_compliance.declaration_unit AS unit
  JOIN customs_compliance.customs_charge_judgement AS judgement
    ON judgement.tenant_id = unit.tenant_id AND judgement.unit_id = unit.unit_id
 WHERE unit.tenant_id = $1
   AND unit.members @> jsonb_build_array($2::text)
   AND judgement.release_ref IS NOT NULL
   AND judgement.standing IN ('HANDLER_NOT_STATED', 'AGREEMENT_NOT_IN_FORCE', 'AGREEMENT_CONFLICTING', 'CHARGE_NOT_DECLARED')
   AND NOT EXISTS (SELECT 1 FROM settlement_accounting.supplier_cost_adjustment AS manual
                    WHERE manual.tenant_id = unit.tenant_id
                      AND manual.declaration_ref = unit.unit_id
                      AND manual.kind = 'CUSTOMS_FEE'
                      AND manual.withdrawn_at IS NULL)
 ORDER BY unit.unit_id`

// 载有这一件、没有失效的某一版发生项，有当前预期成本，这一版发生项上却还没有一笔审核应付：供应商账单还没来，或来了还没审过。
// 人工登记的同样要等审出应付（$4 是这一件）。
const unauditedSupplierCostSQL = `
SELECT EXISTS (
    SELECT 1
      FROM settlement_accounting.supplier_expected_cost AS cost
      JOIN unnest($2::text[], $3::text[]) AS touched(occurrence_id, occurrence_version)
        ON touched.occurrence_id = cost.occurrence_id
       AND touched.occurrence_version = cost.occurrence_version
     WHERE cost.tenant_id = $1
       AND NOT cost.withdrawn
       AND NOT EXISTS (SELECT 1 FROM settlement_accounting.supplier_expected_cost AS later
                        WHERE later.tenant_id = cost.tenant_id AND later.prior_version = cost.version)
       AND NOT EXISTS (SELECT 1 FROM settlement_accounting.supplier_cost_occurrence_invalidation AS invalidation
                        WHERE invalidation.tenant_id = cost.tenant_id
                          AND invalidation.occurrence_id = cost.occurrence_id
                          AND invalidation.invalidated_version = cost.occurrence_version)
       AND NOT EXISTS (SELECT 1
                         FROM settlement_accounting.audited_payable AS payable
                         JOIN settlement_accounting.supplier_expected_cost AS paid
                           ON paid.tenant_id = payable.tenant_id
                          AND paid.version = payable.expected_version
                        WHERE payable.tenant_id = cost.tenant_id
                          AND paid.occurrence_id = cost.occurrence_id
                          AND paid.occurrence_version = cost.occurrence_version)
) OR EXISTS (
    SELECT 1
      FROM settlement_accounting.supplier_cost_adjustment AS manual
     WHERE manual.tenant_id = $1
       AND manual.parcel_ids @> ARRAY[$4]::text[]
       AND manual.withdrawn_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM settlement_accounting.audited_payable AS payable
                        WHERE payable.tenant_id = manual.tenant_id AND payable.expected_version = manual.version)
)`
