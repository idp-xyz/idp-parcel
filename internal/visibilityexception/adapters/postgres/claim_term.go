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

// ClaimTerms 实现 ports.ClaimTerms（租户的索赔类型与索赔材料目录，0043 的 claim_term）与 ports.ClaimEntryCatalogue（替一个客户登记
// 索赔时能选的合同责任范围与申请人，0011 / 0018 / 0030）。
type ClaimTerms struct {
	db *bentopg.DB
}

func NewClaimTerms(db *bentopg.DB) (*ClaimTerms, error) {
	if db == nil {
		return nil, fmt.Errorf("visibility exception postgres: db is nil")
	}
	return &ClaimTerms{db: db}, nil
}

var (
	_ ports.ClaimTerms          = (*ClaimTerms)(nil)
	_ ports.ClaimEntryCatalogue = (*ClaimTerms)(nil)
)

func (terms *ClaimTerms) ListTerms(ctx context.Context, tenant domain.TenantID) ([]ports.ClaimTerm, error) {
	querier, err := terms.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list claim terms: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT term_kind, term_ref, name
		   FROM visibility_exception.claim_term
		  WHERE tenant_id = $1
		  ORDER BY term_kind, registered_at, term_ref`,
		tenant.String())
	if err != nil {
		return nil, fmt.Errorf("list claim terms: %w", err)
	}
	defer rows.Close()
	listed := []ports.ClaimTerm{}
	for rows.Next() {
		var term ports.ClaimTerm
		if err := rows.Scan(&term.Kind, &term.Ref, &term.Name); err != nil {
			return nil, fmt.Errorf("list claim terms: %w", err)
		}
		listed = append(listed, term)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list claim terms: %w", err)
	}
	return listed, nil
}

func (terms *ClaimTerms) FindByName(
	ctx context.Context,
	tenant domain.TenantID,
	kind ports.ClaimTermKind,
	name string,
) (ports.ClaimTerm, bool, error) {
	querier, err := terms.db.ReadExecutor(ctx)
	if err != nil {
		return ports.ClaimTerm{}, false, fmt.Errorf("find claim term: %w", err)
	}
	term := ports.ClaimTerm{Kind: kind, Name: name}
	err = querier.QueryRow(ctx,
		`SELECT term_ref FROM visibility_exception.claim_term WHERE tenant_id = $1 AND term_kind = $2 AND name = $3`,
		tenant.String(), string(kind), name).Scan(&term.Ref)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.ClaimTerm{}, false, nil
	}
	if err != nil {
		return ports.ClaimTerm{}, false, fmt.Errorf("find claim term: %w", err)
	}
	return term, true, nil
}

// Save 按（类，代码）写，代码已在册即改名。重名先查出来作业务答案，不等唯一约束去撞：撞上会把整笔事务废掉。查与写之间被别人
// 抢先用了同一个名字的那一线窗口仍由唯一约束兜住，那时报错，重来一次就答得出重名。
func (terms *ClaimTerms) Save(
	ctx context.Context,
	tenant domain.TenantID,
	term ports.ClaimTerm,
	at time.Time,
) (ports.ClaimTermSaveOutcome, error) {
	executor, err := terms.db.RequireExecutor(ctx)
	if err != nil {
		return "", fmt.Errorf("save claim term: %w", err)
	}
	holder, taken, err := terms.FindByName(ctx, tenant, term.Kind, term.Name)
	if err != nil {
		return "", err
	}
	if taken && holder.Ref != term.Ref {
		return ports.ClaimTermNameTaken, nil
	}
	if taken {
		return ports.ClaimTermAlreadyRegistered, nil
	}
	var inserted bool
	if err := executor.QueryRow(ctx,
		`INSERT INTO visibility_exception.claim_term (tenant_id, term_kind, term_ref, name, registered_at)
		 VALUES ($1, $2, $3, $4, $5)
		 ON CONFLICT (tenant_id, term_kind, term_ref) DO UPDATE
		    SET name = EXCLUDED.name
		 RETURNING (xmax = 0)`,
		tenant.String(), string(term.Kind), term.Ref, term.Name, at.UTC(),
	).Scan(&inserted); err != nil {
		return "", fmt.Errorf("save claim term: %w", err)
	}
	if inserted {
		return ports.ClaimTermRegistered, nil
	}
	return ports.ClaimTermRenamed, nil
}

func (terms *ClaimTerms) ClaimScopesOf(
	ctx context.Context,
	tenant domain.TenantID,
	customer domain.CustomerAccountReference,
) ([]ports.ClaimScopeOption, error) {
	querier, err := terms.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("claim scopes of customer: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT scope.contract_scope_ref, scope.rule_version,
		        COALESCE(array_agg(kind.claim_kind_ref ORDER BY kind.claim_kind_ref)
		                 FILTER (WHERE kind.claim_kind_ref IS NOT NULL), '{}')
		   FROM visibility_exception.claim_contract_scope AS scope
		   LEFT JOIN visibility_exception.claim_covered_kind AS kind
		     ON kind.tenant_id = scope.tenant_id AND kind.contract_scope_ref = scope.contract_scope_ref
		  WHERE scope.tenant_id = $1 AND scope.customer_ref = $2
		  GROUP BY scope.contract_scope_ref, scope.rule_version
		  ORDER BY scope.contract_scope_ref`,
		tenant.String(), customer.String())
	if err != nil {
		return nil, fmt.Errorf("claim scopes of customer: %w", err)
	}
	defer rows.Close()
	options := []ports.ClaimScopeOption{}
	for rows.Next() {
		var option ports.ClaimScopeOption
		if err := rows.Scan(&option.Contract, &option.RuleVersion, &option.CoveredKinds); err != nil {
			return nil, fmt.Errorf("claim scopes of customer: %w", err)
		}
		options = append(options, option)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("claim scopes of customer: %w", err)
	}
	return options, nil
}

func (terms *ClaimTerms) AuthorizedApplicantsOf(
	ctx context.Context,
	tenant domain.TenantID,
	customer domain.CustomerAccountReference,
) ([]string, bool, error) {
	querier, err := terms.db.ReadExecutor(ctx)
	if err != nil {
		return nil, false, fmt.Errorf("authorized applicants of customer: %w", err)
	}
	var registered bool
	applicants := []string{}
	if err := querier.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM visibility_exception.claim_authorization_catalogue
		                 WHERE tenant_id = $1 AND customer_ref = $2),
		        COALESCE((SELECT array_agg(applicant_ref ORDER BY applicant_ref)
		                    FROM visibility_exception.claim_authorized_applicant
		                   WHERE tenant_id = $1 AND customer_ref = $2), '{}')`,
		tenant.String(), customer.String()).Scan(&registered, &applicants); err != nil {
		return nil, false, fmt.Errorf("authorized applicants of customer: %w", err)
	}
	return applicants, registered, nil
}
