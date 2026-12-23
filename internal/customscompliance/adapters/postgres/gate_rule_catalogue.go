package postgres

import (
	"context"
	"fmt"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// GateRuleCatalogue 实现 ports.GateRuleCatalogueRead：「税费付款」与「毛重差异」两张规则表（0019、0039）的列表读面。点读
// GateConditionView 按三维键伺候门禁编排（批次另登的一份顶替程序那一份），这里按租户把登过的行原样上列，不做那道顶替：哪一份
// 管哪一批次是编排的判断，查阅面转述登记册本身。规则行每把键至多一行，没有版本。
type GateRuleCatalogue struct {
	db *bentopg.DB
}

func NewGateRuleCatalogue(db *bentopg.DB) (*GateRuleCatalogue, error) {
	if db == nil {
		return nil, fmt.Errorf("customs compliance postgres: db is nil")
	}
	return &GateRuleCatalogue{db: db}, nil
}

var _ ports.GateRuleCatalogueRead = (*GateRuleCatalogue)(nil)

// gateRuleColumns 是两张规则表共用的列绑定：同一把三维键、同一个登记时刻列。q 在范围与边界引用上做字面包含。
var gateRuleColumns = cataloguepage.Columns{
	Sorts:    map[string]string{"scope": "scope_ref", "registeredAt": "registered_at"},
	Identity: []string{"scope_ref", "action", "boundary_ref"},
	Filters:  map[string]string{"action": "action"},
	Keyword:  []string{"scope_ref", "boundary_ref"},
}

var (
	dutyPaymentGateRulePages       = ports.DutyPaymentGateRulePages.MustBind(gateRuleColumns)
	weightDiscrepancyGateRulePages = ports.WeightDiscrepancyGateRulePages.MustBind(gateRuleColumns)
)

// scannedGateRule 留着三维键与登记时刻的原值：游标位置取自 ORDER BY 用的列，不取重建后的领域对象。
type scannedGateRule[Entry any] struct {
	entry                   Entry
	scope, action, boundary string
	registeredAt            time.Time
}

func gateRulePosition[Entry any](row scannedGateRule[Entry], sortField string) cataloguepage.Position {
	value := row.scope
	if sortField == "registeredAt" {
		value = cataloguepage.FormatInstant(row.registeredAt)
	}
	return cataloguepage.Position{Value: value, Identity: []string{row.scope, row.action, row.boundary}}
}

// gateRuleKey 把三维键的原值立回领域引用；坏行走构造门拦下上抛，不进查阅答案。
func gateRuleKey(scope, action, boundary string) (domain.DecisionScopeReference, domain.GuardedAction, domain.CustomsProcedureReference, error) {
	builtScope, err := domain.NewDecisionScopeReference(scope)
	if err != nil {
		return domain.DecisionScopeReference{}, 0, domain.CustomsProcedureReference{}, err
	}
	builtAction, err := guardedActionFrom(action)
	if err != nil {
		return domain.DecisionScopeReference{}, 0, domain.CustomsProcedureReference{}, err
	}
	builtBoundary, err := domain.NewCustomsProcedureReference(boundary)
	if err != nil {
		return domain.DecisionScopeReference{}, 0, domain.CustomsProcedureReference{}, err
	}
	return builtScope, builtAction, builtBoundary, nil
}

func registrantOf(registeredBy *string) string {
	if registeredBy == nil {
		return ""
	}
	return *registeredBy
}

func (catalogue *GateRuleCatalogue) ListDutyPaymentGateRules(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.DutyPaymentGateRuleEntry], error) {
	fail := func(err error) (cataloguepage.Result[ports.DutyPaymentGateRuleEntry], error) {
		return cataloguepage.Result[ports.DutyPaymentGateRuleEntry]{}, fmt.Errorf("list duty payment gate rules: %w", err)
	}
	const source = "customs_compliance.gate_condition_duty_payment_rule"
	page, err := openPage(ctx, catalogue.db, dutyPaymentGateRulePages, query, limit, source, "tenant_id = $1", tenant.String())
	if err != nil {
		return fail(err)
	}
	rows, err := page.rows(ctx,
		`scope_ref, action, boundary_ref, registered_at, registered_by,
		 not_a_precondition, accept_coverage, accept_delta, accept_validity`, source)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	fetched := make([]scannedGateRule[ports.DutyPaymentGateRuleEntry], 0, limit+1)
	for rows.Next() {
		var (
			row                                   scannedGateRule[ports.DutyPaymentGateRuleEntry]
			registeredBy                          *string
			notAPrecondition                      bool
			coverageJSON, deltaJSON, validityJSON []byte
		)
		if err := rows.Scan(&row.scope, &row.action, &row.boundary, &row.registeredAt, &registeredBy,
			&notAPrecondition, &coverageJSON, &deltaJSON, &validityJSON); err != nil {
			return fail(err)
		}
		scope, action, boundary, err := gateRuleKey(row.scope, row.action, row.boundary)
		if err != nil {
			return fail(fmt.Errorf("rebuild duty payment gate rule: %w", err))
		}
		rule, err := rebuildDutyPaymentGateRule(notAPrecondition, coverageJSON, deltaJSON, validityJSON)
		if err != nil {
			return fail(fmt.Errorf("rebuild duty payment gate rule: %w", err))
		}
		row.entry = ports.DutyPaymentGateRuleEntry{
			Scope: scope, Action: action, Boundary: boundary, Rule: rule,
			RegisteredAt: row.registeredAt.UTC(), RegisteredBy: registrantOf(registeredBy),
		}
		fetched = append(fetched, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	result, err := cataloguepage.Finish(query, fetched, limit, page.total, gateRulePosition[ports.DutyPaymentGateRuleEntry])
	if err != nil {
		return fail(err)
	}
	return pageEntries(result,
		func(row scannedGateRule[ports.DutyPaymentGateRuleEntry]) ports.DutyPaymentGateRuleEntry {
			return row.entry
		}), nil
}

func (catalogue *GateRuleCatalogue) ListWeightDiscrepancyGateRules(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.WeightDiscrepancyGateRuleEntry], error) {
	fail := func(err error) (cataloguepage.Result[ports.WeightDiscrepancyGateRuleEntry], error) {
		return cataloguepage.Result[ports.WeightDiscrepancyGateRuleEntry]{}, fmt.Errorf("list weight discrepancy gate rules: %w", err)
	}
	const source = "customs_compliance.gate_condition_weight_discrepancy_rule"
	page, err := openPage(ctx, catalogue.db, weightDiscrepancyGateRulePages, query, limit, source, "tenant_id = $1", tenant.String())
	if err != nil {
		return fail(err)
	}
	rows, err := page.rows(ctx,
		`scope_ref, action, boundary_ref, registered_at, registered_by, not_a_precondition, max_delta, weight_unit`, source)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	fetched := make([]scannedGateRule[ports.WeightDiscrepancyGateRuleEntry], 0, limit+1)
	for rows.Next() {
		var (
			row                                scannedGateRule[ports.WeightDiscrepancyGateRuleEntry]
			registeredBy, maxDelta, weightUnit *string
			notAPrecondition                   bool
		)
		if err := rows.Scan(&row.scope, &row.action, &row.boundary, &row.registeredAt, &registeredBy,
			&notAPrecondition, &maxDelta, &weightUnit); err != nil {
			return fail(err)
		}
		scope, action, boundary, err := gateRuleKey(row.scope, row.action, row.boundary)
		if err != nil {
			return fail(fmt.Errorf("rebuild weight discrepancy gate rule: %w", err))
		}
		rule, err := rebuildWeightDiscrepancyGateRule(notAPrecondition, maxDelta, weightUnit)
		if err != nil {
			return fail(fmt.Errorf("rebuild weight discrepancy gate rule: %w", err))
		}
		row.entry = ports.WeightDiscrepancyGateRuleEntry{
			Scope: scope, Action: action, Boundary: boundary, Rule: rule,
			RegisteredAt: row.registeredAt.UTC(), RegisteredBy: registrantOf(registeredBy),
		}
		fetched = append(fetched, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	result, err := cataloguepage.Finish(query, fetched, limit, page.total, gateRulePosition[ports.WeightDiscrepancyGateRuleEntry])
	if err != nil {
		return fail(err)
	}
	return pageEntries(result,
		func(row scannedGateRule[ports.WeightDiscrepancyGateRuleEntry]) ports.WeightDiscrepancyGateRuleEntry {
			return row.entry
		}), nil
}

// payerRequirementPages 把付款人要求册落到列上（迁移 0020）：一个监管程序至多一行。
var payerRequirementPages = ports.PayerRequirementPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"procedure": "procedure_ref", "registeredAt": "registered_at"},
	Identity: []string{"procedure_ref"},
	Keyword:  []string{"procedure_ref"},
})

func (catalogue *GateRuleCatalogue) ListPayerRequirements(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.PayerRequirementEntry], error) {
	fail := func(err error) (cataloguepage.Result[ports.PayerRequirementEntry], error) {
		return cataloguepage.Result[ports.PayerRequirementEntry]{}, fmt.Errorf("list payer requirements: %w", err)
	}
	const source = "customs_compliance.duty_payment_payer_rule"
	page, err := openPage(ctx, catalogue.db, payerRequirementPages, query, limit, source, "tenant_id = $1", tenant.String())
	if err != nil {
		return fail(err)
	}
	rows, err := page.rows(ctx, "procedure_ref, payer_requirement, registered_at", source)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	fetched := make([]ports.PayerRequirementEntry, 0, limit+1)
	for rows.Next() {
		var (
			procedure, word string
			entry           ports.PayerRequirementEntry
		)
		if err := rows.Scan(&procedure, &word, &entry.RegisteredAt); err != nil {
			return fail(err)
		}
		if entry.Procedure, err = domain.NewCustomsProcedureReference(procedure); err != nil {
			return fail(fmt.Errorf("rebuild payer requirement: %w", err))
		}
		if entry.Requirement, err = closedWord(word, domain.PayerRequired, domain.PayerNotRequired); err != nil {
			return fail(fmt.Errorf("rebuild payer requirement: %w", err))
		}
		entry.RegisteredAt = entry.RegisteredAt.UTC()
		fetched = append(fetched, entry)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	result, err := cataloguepage.Finish(query, fetched, limit, page.total,
		func(row ports.PayerRequirementEntry, sortField string) cataloguepage.Position {
			value := row.Procedure.String()
			if sortField == "registeredAt" {
				value = cataloguepage.FormatInstant(row.RegisteredAt)
			}
			return cataloguepage.Position{Value: value, Identity: []string{row.Procedure.String()}}
		})
	if err != nil {
		return fail(err)
	}
	return result, nil
}
