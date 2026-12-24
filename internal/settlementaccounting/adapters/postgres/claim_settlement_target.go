package postgres

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ClaimSettlementTargets 实现 ports.ClaimSettlementTargets：资金映射与核销指向的三格有上限的金额。只读不写——映射与核销改的是
// 核销状态与未分配余额，不碰金额行。
type ClaimSettlementTargets struct {
	db *bentopg.DB
}

func NewClaimSettlementTargets(db *bentopg.DB) (*ClaimSettlementTargets, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &ClaimSettlementTargets{db: db}, nil
}

var _ ports.ClaimSettlementTargets = (*ClaimSettlementTargets)(nil)

// claimTargetRowQuery 交回读那一条金额本体的语句：客户赔付取一次核定里要付出去的那一笔（另付的、没被改定取代的；记进对账单
// 的随对账单结，不单独付款），追偿认可取认可金额，对方收回了认可的不算在册——应追偿金额不是这一格的目标
// （domain.TargetRecoveryAcknowledgement 头注）。
// 键都带租户：他租户的行与不存在同样读不到。
func claimTargetRowQuery(kind domain.SettlementTargetKind) (string, error) {
	switch kind {
	case domain.TargetCustomerCompensation:
		return `SELECT currency, entry_minor
		          FROM settlement_accounting.claim_compensation
		         WHERE tenant_id = $1
		           AND compensation_id = $2
		           AND method = 'PAYOUT'
		           AND superseded_at IS NULL`, nil
	case domain.TargetRecoveryAcknowledgement:
		return `SELECT currency, acknowledged_minor
		          FROM settlement_accounting.recovery_acknowledgement
		         WHERE tenant_id = $1
		           AND acknowledgement_id = $2
		           AND acknowledged_minor > 0`, nil
	case domain.TargetPayable:
		return `SELECT currency, amount_minor
		          FROM settlement_accounting.audited_payable
		         WHERE tenant_id = $1
		           AND payable_id = $2`, nil
	default:
		return "", fmt.Errorf("settlement target kind %q caps no applications", kind)
	}
}

// FindClaimTarget 以共享锁读那一行：映射落下之前，改定赔付的人不能把这一笔取代掉——取代之后钱就付给了一笔已经不算数的赔付。
func (repository *ClaimSettlementTargets) FindClaimTarget(
	ctx context.Context,
	tenant domain.TenantID,
	key domain.ClaimTargetKey,
) (bool, error) {
	query, err := claimTargetRowQuery(key.Kind)
	if err != nil {
		return false, fmt.Errorf("find claim target: %w", err)
	}
	querier, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("find claim target: %w", err)
	}
	var currency string
	var amount int64
	err = querier.QueryRow(ctx, query+` FOR SHARE`, tenant.String(), key.Target.String()).Scan(&currency, &amount)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("find claim target: %w", err)
	}
	return true, nil
}

// LockClaimTarget 分两句：先 FOR UPDATE 锁金额行，再另起一句求已核销。并成一句时，等锁的那一路在锁放开后只重验被锁的
// 那一行，子查询仍是它开始等之前的快照，读不到先到那笔刚提交的核销；读已提交级别下另起的一句才拿新快照。
func (repository *ClaimSettlementTargets) LockClaimTarget(
	ctx context.Context,
	tenant domain.TenantID,
	key domain.ClaimTargetKey,
) (domain.ClaimTargetStanding, bool, error) {
	query, err := claimTargetRowQuery(key.Kind)
	if err != nil {
		return domain.ClaimTargetStanding{}, false, fmt.Errorf("lock claim target: %w", err)
	}
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return domain.ClaimTargetStanding{}, false, fmt.Errorf("lock claim target: %w", err)
	}

	var currencyCode string
	var amount int64
	err = executor.QueryRow(ctx, query+` FOR UPDATE`, tenant.String(), key.Target.String()).Scan(&currencyCode, &amount)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ClaimTargetStanding{}, false, nil
	}
	if err != nil {
		return domain.ClaimTargetStanding{}, false, fmt.Errorf("lock claim target: %w", err)
	}

	appliedSQL := appliedToClaimTargetSQL("$1", "$2", "$3")
	if key.Kind == domain.TargetPayable {
		appliedSQL = paidOnPayableSQL
	}
	var applied int64
	err = executor.QueryRow(ctx,
		`SELECT `+appliedSQL,
		tenant.String(), key.Kind.String(), key.Target.String(),
	).Scan(&applied)
	if err != nil {
		return domain.ClaimTargetStanding{}, false, fmt.Errorf("lock claim target: %w", err)
	}

	currency, err := domain.NewCurrencyCode(currencyCode)
	if err != nil {
		return domain.ClaimTargetStanding{}, false, fmt.Errorf("lock claim target: %w", err)
	}
	standing, err := domain.NewClaimTargetStanding(key.Kind, currency, amount, applied)
	if err != nil {
		return domain.ClaimTargetStanding{}, false, fmt.Errorf("lock claim target: %w", err)
	}
	return standing, true, nil
}

// appliedToClaimTargetSQL 求指向一条金额本体、没撤销的核销合计；三个参数是租户、哪一格、哪一条的 SQL 表达式。两个方向都算作核到
// 它身上：付给客户的赔付、对方汇来的追偿款记借方，从付给供应商的款里扣下的追偿款记贷方，都让这一条少一截没结的。
func appliedToClaimTargetSQL(tenant, kind, target string) string {
	return `COALESCE((
	    SELECT SUM((elem->>'amountMinor')::bigint)
	      FROM settlement_accounting.settlement_application AS app
	     CROSS JOIN LATERAL jsonb_array_elements(app.allocations) AS elem
	     WHERE app.tenant_id = ` + tenant + `
	       AND app.reversal_basis IS NULL
	       AND elem->>'targetKind' = ` + kind + `
	       AND elem->>'target' = ` + target + `), 0)::bigint`
}

// signedOnPayableSQL 是核销 app 的一份分配 elem 对那笔应付付掉多少的带号金额：借减贷，供应商退回来的那些反过来减。
var signedOnPayableSQL = `(elem->>'amountMinor')::bigint
	               * CASE WHEN elem->>'direction' = '` + domain.AllocationCredit.String() + `' THEN -1 ELSE 1 END
	               * CASE WHEN EXISTS (
	                          SELECT 1 FROM settlement_accounting.external_funds_fact_version AS fact
	                           WHERE fact.tenant_id = app.tenant_id AND fact.fact_id = app.fact_id
	                             AND fact.kind = '` + domain.FundsReturned.String() + `') THEN -1 ELSE 1 END`

// paidOnPayableSQL 求一笔审核应付已经付掉多少：没撤销的核销按 signedOnPayableSQL 相加。退得比付的多时算没付。
var paidOnPayableSQL = `GREATEST(COALESCE((
	    SELECT SUM(` + signedOnPayableSQL + `)
	      FROM settlement_accounting.settlement_application AS app
	     CROSS JOIN LATERAL jsonb_array_elements(app.allocations) AS elem
	     WHERE app.tenant_id = $1
	       AND app.reversal_basis IS NULL
	       AND elem->>'targetKind' = $2
	       AND elem->>'target' = $3), 0), 0)::bigint`
