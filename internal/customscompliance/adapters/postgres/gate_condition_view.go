package postgres

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// GateConditionView 实现 ports.GateConditionView：按（范围+动作+边界）盘出门禁前置
// 条件逐项判断。
//
// 与义务盘点同一形状、同一理由：目录行给 configured，明细行给清单。目录未登记是未决（没有清单的门禁判断无从
// 复核），与目录明说「不受门禁」是相反的两格；合成一格就等于用「查不到」冒充「不受管」，那是直接把门禁放开。
// 由哪一格作答见 governingGateScopeSQL；认定跟着那一格读，不跨格拼。
type GateConditionView struct {
	db *bentopg.DB
}

func NewGateConditionView(db *bentopg.DB) (*GateConditionView, error) {
	if db == nil {
		return nil, fmt.Errorf("customs compliance postgres: db is nil")
	}
	return &GateConditionView{db: db}, nil
}

var _ ports.GateConditionView = (*GateConditionView)(nil)

// governingGateScopeSQL 定下这一问由哪一份门禁配置作答：批次登了自己的目录，这一份就整份是批次的，批次没登的
// 规则答未配置；没登目录，才由本程序全部批次那一份作答。两条规则登记时都要挂在同一格的目录上，所以只看目录就
// 定得下。逐样各自回落会把批次的目录与本程序的规则拼成一份谁也没登过的门禁（dox/contexts/customs-compliance.md
// 「某批次另登的一份顶替它」）。目录与两条规则的读口都照它取范围，参数约定相同：$1 租户、$2 批次、$3 动作、
// $4 监管程序、$5 本程序全部批次那一格。
const governingGateScopeSQL = `CASE WHEN EXISTS (SELECT 1 FROM customs_compliance.gate_condition_catalog
                            WHERE tenant_id = $1 AND scope_ref = $2 AND action = $3 AND boundary_ref = $4)
            THEN $2::text ELSE $5::text END`

func (view *GateConditionView) LoadPreconditionFindings(
	ctx context.Context,
	tenant domain.TenantID,
	scope domain.DecisionScopeReference,
	action domain.GuardedAction,
	boundary domain.CustomsProcedureReference,
) (ports.GateConditions, bool, error) {
	actionText := action.String()
	if actionText == "" {
		return ports.GateConditions{}, false, fmt.Errorf("load precondition findings: unknown guarded action %d", action)
	}

	querier, err := view.db.ReadExecutor(ctx)
	if err != nil {
		return ports.GateConditions{}, false, fmt.Errorf("load precondition findings: %w", err)
	}

	var (
		matchedScope string
		notGuarded   bool
	)
	err = querier.QueryRow(ctx,
		`SELECT scope_ref, not_guarded
		   FROM customs_compliance.gate_condition_catalog
		  WHERE tenant_id = $1 AND scope_ref = (`+governingGateScopeSQL+`) AND action = $3 AND boundary_ref = $4`,
		tenant.String(), scope.String(), actionText, boundary.String(), domain.ProcedureWideScope().String(),
	).Scan(&matchedScope, &notGuarded)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.GateConditions{}, false, nil
	}
	if err != nil {
		return ports.GateConditions{}, false, fmt.Errorf("load precondition findings: %w", err)
	}

	rows, err := querier.Query(ctx,
		`SELECT precondition_ref, finding_state
		   FROM customs_compliance.gate_condition_finding
		  WHERE tenant_id = $1 AND scope_ref = $2 AND action = $3 AND boundary_ref = $4
		  ORDER BY precondition_ref`,
		tenant.String(), matchedScope, actionText, boundary.String(),
	)
	if err != nil {
		return ports.GateConditions{}, false, fmt.Errorf("load precondition findings: %w", err)
	}
	defer rows.Close()

	findings := make([]domain.PreconditionFinding, 0)
	for rows.Next() {
		var preconditionRef, stateText string
		if err := rows.Scan(&preconditionRef, &stateText); err != nil {
			return ports.GateConditions{}, false, fmt.Errorf("load precondition findings: %w", err)
		}
		precondition, err := domain.NewPreconditionReference(preconditionRef)
		if err != nil {
			return ports.GateConditions{}, false, fmt.Errorf("load precondition findings: %w", err)
		}
		state, err := preconditionStateOf(stateText)
		if err != nil {
			return ports.GateConditions{}, false, fmt.Errorf("load precondition findings: %w", err)
		}
		findings = append(findings, domain.PreconditionFinding{Precondition: precondition, State: state})
	}
	if err := rows.Err(); err != nil {
		return ports.GateConditions{}, false, fmt.Errorf("load precondition findings: %w", err)
	}
	return ports.GateConditions{Findings: findings, NotGuarded: notGuarded}, true, nil
}

// preconditionStateOf 把库里的封闭三值译回领域取值。没有「未知」格可落：判断不出来
// 的前置条件不该进折叠，硬塞一格会让证据装配问题伪装成门禁语义。
func preconditionStateOf(raw string) (domain.PreconditionState, error) {
	switch raw {
	case "MET":
		return domain.PreconditionMet, nil
	case "UNMET":
		return domain.PreconditionUnmet, nil
	case "CONFLICTING":
		return domain.PreconditionConflicting, nil
	default:
		return domain.PreconditionStateInvalid, fmt.Errorf("unknown precondition state %q", raw)
	}
}
