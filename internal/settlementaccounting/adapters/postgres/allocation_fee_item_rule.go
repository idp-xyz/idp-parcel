package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// AllocationFeeItemRules 是「本公司费用项目用哪一版分摊规则」那本册，兼答共享金额按费用项目找到的规则与分法：
// 费用项目没登规则、或那一版规则没登分法，都是未配置。分法照旧只在 allocation_form_choice 一处。
type AllocationFeeItemRules struct {
	db *bentopg.DB
}

func NewAllocationFeeItemRules(db *bentopg.DB) (*AllocationFeeItemRules, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &AllocationFeeItemRules{db: db}, nil
}

var (
	_ ports.AllocationFeeItemRuleStore = (*AllocationFeeItemRules)(nil)
	_ ports.SharedAllocationRuleView   = (*AllocationFeeItemRules)(nil)
)

func (repository *AllocationFeeItemRules) SharedAllocationRule(
	ctx context.Context,
	tenant domain.TenantID,
	feeItem string,
) (ports.SharedAllocationRule, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return ports.SharedAllocationRule{}, false, fmt.Errorf("shared allocation rule: %w", err)
	}
	var ruleVersion, form string
	err = querier.QueryRow(ctx,
		`SELECT rule.rule_version, choice.form
		   FROM settlement_accounting.allocation_fee_item_rule AS rule
		   JOIN settlement_accounting.allocation_form_choice AS choice
		     ON choice.tenant_id = rule.tenant_id
		    AND choice.rule_version = rule.rule_version
		  WHERE rule.tenant_id = $1 AND rule.fee_item = $2`,
		tenant.String(), feeItem,
	).Scan(&ruleVersion, &form)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.SharedAllocationRule{}, false, nil
	}
	if err != nil {
		return ports.SharedAllocationRule{}, false, fmt.Errorf("shared allocation rule: %w", err)
	}
	rule, err := domain.NewAllocationRuleVersionReference(ruleVersion)
	if err != nil {
		return ports.SharedAllocationRule{}, false, fmt.Errorf("shared allocation rule: %w", err)
	}
	chosen, err := domain.AllocationFormFromName(form)
	if err != nil {
		return ports.SharedAllocationRule{}, false, fmt.Errorf("shared allocation rule: %w", err)
	}
	return ports.SharedAllocationRule{Rule: rule, Form: chosen}, true, nil
}

func (repository *AllocationFeeItemRules) SaveAllocationFeeItemRule(
	ctx context.Context,
	tenant domain.TenantID,
	feeItem string,
	rule domain.AllocationRuleVersionReference,
	at time.Time,
) (ports.CatalogueRegistrationEffect, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return 0, fmt.Errorf("save allocation fee item rule: %w", err)
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO settlement_accounting.allocation_fee_item_rule (tenant_id, fee_item, rule_version, registered_at)
		 VALUES ($1, $2, $3, $4)
		 ON CONFLICT DO NOTHING`,
		tenant.String(), feeItem, rule.String(), at.UTC())
	if err != nil {
		return 0, fmt.Errorf("save allocation fee item rule: %w", err)
	}
	if tag.RowsAffected() == 1 {
		return ports.CatalogueRegistered, nil
	}
	var existing string
	if err := executor.QueryRow(ctx,
		`SELECT rule_version FROM settlement_accounting.allocation_fee_item_rule WHERE tenant_id = $1 AND fee_item = $2`,
		tenant.String(), feeItem,
	).Scan(&existing); err != nil {
		return 0, fmt.Errorf("save allocation fee item rule: %w", err)
	}
	if existing == rule.String() {
		return ports.CatalogueReplay, nil
	}
	return ports.CatalogueConflict, nil
}
