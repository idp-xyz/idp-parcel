package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// 门禁目录里「税费付款」那一道的规则行（0019 建表，票 sa-cc/06，ADR-0137 决定三）与付款核对册的「当前版」
// 读口。规则行挂在门禁目录既有登记册上——写口落在 GateConditionRegistrations、读口落在 GateConditionView，
// 与目录 / 认定同一对适配器、同一把三维键；「当前版」读口落在 DutyPaymentReconciliation 上，与核对的
// 点读 / 写口同一张表。分开成文件只是为了不让 0008 那两张表的适配器再长；类型没有分开。

var (
	_ ports.DutyPaymentGateRuleRegistry = (*GateConditionRegistrations)(nil)
	_ ports.DutyPaymentGateRuleView     = (*GateConditionView)(nil)
	_ ports.DutyPaymentStandingView     = (*DutyPaymentReconciliation)(nil)
)

// RegisterDutyPaymentGateRule 登记「税费付款」那一道的规则。registered_at 取事务内的库时钟：它是登记这一
// 动作的时间，不是规则的任何业务时间。写入代数与其余登记册同——一律不 UPSERT，同键由 DO NOTHING 折成
// `已登记`交回；无 UPDATE 路径，改规则走复核另登。目录行不在场时先查出来交回 ErrConfigurationParentNotRegistered，与认定行同判据。
// 这一写不记登记人，留给直接调写口的测试与种子；登记用例走 RegisterDutyPaymentGateRuleBy。
func (registry *GateConditionRegistrations) RegisterDutyPaymentGateRule(
	ctx context.Context,
	tenant domain.TenantID,
	scope domain.DecisionScopeReference,
	action domain.GuardedAction,
	boundary domain.CustomsProcedureReference,
	rule domain.DutyPaymentGateRule,
) (ports.CaseConfigurationSaveOutcome, error) {
	return registry.RegisterDutyPaymentGateRuleBy(ctx, tenant, scope, action, boundary, rule, "")
}

// RegisterDutyPaymentGateRuleBy 同 RegisterDutyPaymentGateRule，另把登记人记进 registered_by；空串记 NULL。
func (registry *GateConditionRegistrations) RegisterDutyPaymentGateRuleBy(
	ctx context.Context,
	tenant domain.TenantID,
	scope domain.DecisionScopeReference,
	action domain.GuardedAction,
	boundary domain.CustomsProcedureReference,
	rule domain.DutyPaymentGateRule,
	registeredBy string,
) (ports.CaseConfigurationSaveOutcome, error) {
	actionText := action.String()
	if actionText == "" {
		return ports.CaseConfigurationSaveOutcomeInvalid,
			fmt.Errorf("register duty payment gate rule: unknown guarded action %d", action)
	}
	coverage, delta, validity, err := dutyRuleSetsJSON(rule)
	if err != nil {
		return ports.CaseConfigurationSaveOutcomeInvalid, fmt.Errorf("register duty payment gate rule: %w", err)
	}
	executor, err := registry.db.RequireExecutor(ctx)
	if err != nil {
		return ports.CaseConfigurationSaveOutcomeInvalid, fmt.Errorf("register duty payment gate rule: %w", err)
	}

	if err := requireParentRow(ctx, executor, gateCatalogRowPresent,
		tenant.String(), scope.String(), actionText, boundary.String()); err != nil {
		return ports.CaseConfigurationSaveOutcomeInvalid, fmt.Errorf("register duty payment gate rule: %w", err)
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO customs_compliance.gate_condition_duty_payment_rule
			(tenant_id, scope_ref, action, boundary_ref,
			 not_a_precondition, accept_coverage, accept_delta, accept_validity, registered_at, registered_by)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now(), $9)
		 ON CONFLICT DO NOTHING`,
		tenant.String(), scope.String(), actionText, boundary.String(),
		rule.NotAPrecondition(), coverage, delta, validity, registrantColumn(registeredBy),
	)
	if err != nil {
		return ports.CaseConfigurationSaveOutcomeInvalid, fmt.Errorf("register duty payment gate rule: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ports.CaseConfigurationAlreadyRegistered, nil
	}
	return ports.CaseConfigurationRegistered, nil
}

// registrantColumn 把登记人落成列值：空串即没有操作者，记 NULL——空串进库会撞 registrant_not_blank，而且读回时分不清
// 「没记」与「记了个空名」。
func registrantColumn(registeredBy string) any {
	if strings.TrimSpace(registeredBy) == "" {
		return nil
	}
	return registeredBy
}

// dutyRuleSetsJSON 把三个接受集合编成 jsonb 数组的字节；「不构成前置条件」三个都是空数组。零值规则（两形
// 都不是）是调用方编程错误，响亮拒——落库会撞 CHECK 而报成「依赖故障」。
func dutyRuleSetsJSON(rule domain.DutyPaymentGateRule) ([]byte, []byte, []byte, error) {
	coverage, delta, validity := rule.Accepts()
	if !rule.NotAPrecondition() && (len(coverage) == 0 || len(delta) == 0 || len(validity) == 0) {
		return nil, nil, nil, errors.New("the rule is zero-valued")
	}
	coverageJSON, err := json.Marshal(closedWords(coverage))
	if err != nil {
		return nil, nil, nil, err
	}
	deltaJSON, err := json.Marshal(closedWords(delta))
	if err != nil {
		return nil, nil, nil, err
	}
	validityJSON, err := json.Marshal(closedWords(validity))
	if err != nil {
		return nil, nil, nil, err
	}
	return coverageJSON, deltaJSON, validityJSON, nil
}

// closedWords 把一个封闭集的取值写成库列的词形；空切片写成空数组而不是 null，CHECK 靠数组长度分两形。
func closedWords[T fmt.Stringer](members []T) []string {
	words := make([]string, 0, len(members))
	for _, member := range members {
		words = append(words, member.String())
	}
	return words
}

// closedSet 把库里一列 jsonb 数组译回封闭集的取值；集外词即库被旁路改过，作错误抛出。
func closedSet[T fmt.Stringer](raw []byte, members ...T) ([]T, error) {
	var words []string
	if err := json.Unmarshal(raw, &words); err != nil {
		return nil, err
	}
	set := make([]T, 0, len(words))
	for _, word := range words {
		member, err := closedWord(word, members...)
		if err != nil {
			return nil, err
		}
		set = append(set, member)
	}
	return set, nil
}

// LoadDutyPaymentGateRule 按门禁三维键取回规则行，由哪一格作答见 governingGateScopeSQL：批次登了自己的目录，
// 就只读批次那一格。found=false 即这一道尚未登规则——门禁编排答「规则未配置」；读回经领域构造重建，库里一行若立不起 DutyPaymentGateRule，说明有人绕过写口改了它，作错误抛出。
func (view *GateConditionView) LoadDutyPaymentGateRule(
	ctx context.Context,
	tenant domain.TenantID,
	scope domain.DecisionScopeReference,
	action domain.GuardedAction,
	boundary domain.CustomsProcedureReference,
) (domain.DutyPaymentGateRule, bool, error) {
	none := domain.DutyPaymentGateRule{}
	actionText := action.String()
	if actionText == "" {
		return none, false, fmt.Errorf("load duty payment gate rule: unknown guarded action %d", action)
	}
	querier, err := view.db.ReadExecutor(ctx)
	if err != nil {
		return none, false, fmt.Errorf("load duty payment gate rule: %w", err)
	}

	var (
		notAPrecondition                      bool
		coverageJSON, deltaJSON, validityJSON []byte
	)
	err = querier.QueryRow(ctx,
		`SELECT not_a_precondition, accept_coverage, accept_delta, accept_validity
		   FROM customs_compliance.gate_condition_duty_payment_rule
		  WHERE tenant_id = $1 AND scope_ref = (`+governingGateScopeSQL+`) AND action = $3 AND boundary_ref = $4`,
		tenant.String(), scope.String(), actionText, boundary.String(), domain.ProcedureWideScope().String(),
	).Scan(&notAPrecondition, &coverageJSON, &deltaJSON, &validityJSON)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, nil
	}
	if err != nil {
		return none, false, fmt.Errorf("load duty payment gate rule: %w", err)
	}

	rule, err := rebuildDutyPaymentGateRule(notAPrecondition, coverageJSON, deltaJSON, validityJSON)
	if err != nil {
		return none, false, fmt.Errorf("rebuild duty payment gate rule: %w", err)
	}
	return rule, true, nil
}

// rebuildDutyPaymentGateRule 把一行折回领域规则。词形经 closedWord 译回封闭集，集外即库被旁路改过。
func rebuildDutyPaymentGateRule(
	notAPrecondition bool,
	coverageJSON, deltaJSON, validityJSON []byte,
) (domain.DutyPaymentGateRule, error) {
	if notAPrecondition {
		return domain.DutyPaymentNotAPrecondition(), nil
	}
	coverage, err := closedSet(coverageJSON, domain.CoverageNone, domain.CoveragePartial, domain.CoverageFull)
	if err != nil {
		return domain.DutyPaymentGateRule{}, err
	}
	// 差额的 PENDING 与有效性的 CONFLICTING / PENDING 不在可接受的词里：库上 CHECK 已拦，这里的集合是第二道。
	delta, err := closedSet(deltaJSON, domain.DeltaNone, domain.DeltaShort, domain.DeltaExcess)
	if err != nil {
		return domain.DutyPaymentGateRule{}, err
	}
	validity, err := closedSet(validityJSON, domain.FundsFactValid, domain.FundsFactInvalidated)
	if err != nil {
		return domain.DutyPaymentGateRule{}, err
	}
	return domain.AcceptDutyPaymentWhen(coverage, delta, validity)
}

// dutyPaymentStandingQuery 逐笔列出一个范围此刻要付的税费与各自最近那一版核对。
//
// asked 从登过的付款协作事项和监管核定到这个范围上的税费出发，沿生效的更正关系一路换到最新的那一份核定；since 是这一笔最近一次被
// 说出来的时刻（登记、核定或更正到达，取晚的）。核定经提交版本取：外部结果按提交版本有索引，按范围没有。登过明确无需付款依据的，只留下在那之后才说出来的；依据只说其中一笔的，只管那一笔。同一次读里取齐，避免要付的与核对分属两个快照。
const dutyPaymentStandingQuery = `
	WITH RECURSIVE asked AS (
		SELECT item.duty_ref AS duty, item.formed_at AS since
		  FROM customs_compliance.duty_payment_collaboration AS item
		 WHERE item.tenant_id = $1 AND item.scope_ref = $2 AND item.kind = 'ASSESSED_DUTY'
		 UNION
		SELECT told.source_id, told.recorded_at
		  FROM customs_compliance.declaration_submission AS filed
		  JOIN customs_compliance.external_result AS told
		    ON told.tenant_id = $1 AND told.submission_version = filed.version_id
		   AND told.result ->> 'layer' = 'ASSESSED_DUTY' AND told.result ->> 'scope' = $2
		 WHERE filed.tenant_id = $1 AND filed.unit_id = $2
		 UNION
		SELECT newer.source_id, GREATEST(asked.since, newer.recorded_at)
		  FROM asked
		  JOIN customs_compliance.external_result AS newer
		    ON newer.tenant_id = $1 AND newer.corrects_source_id = asked.duty AND newer.correction_in_force
	), owed AS (
		SELECT asked.duty, max(asked.since) AS since
		  FROM asked
		 WHERE NOT EXISTS (
			SELECT 1 FROM customs_compliance.external_result AS newer
			 WHERE newer.tenant_id = $1 AND newer.corrects_source_id = asked.duty AND newer.correction_in_force)
		 GROUP BY asked.duty
	)
	SELECT owed.duty, held.funds_ref, held.version_digest, held.funds_version, held.procedure_ref,
	       held.coverage, held.delta, held.validity, held.basis, held.verified_at
	  FROM owed
	  LEFT JOIN LATERAL (
		SELECT * FROM customs_compliance.duty_payment_verification AS verified
		 WHERE verified.tenant_id = $1 AND verified.scope_ref = $2 AND verified.duty_ref = owed.duty
		 ORDER BY verified.verified_at DESC, verified.version_digest ASC
		 LIMIT 1) AS held ON true
	 WHERE NOT EXISTS (
		SELECT 1 FROM customs_compliance.duty_payment_collaboration AS waived
		 WHERE waived.tenant_id = $1 AND waived.scope_ref = $2 AND waived.kind = 'EXPLICITLY_NOT_REQUIRED'
		   AND waived.duty_ref IN ('', owed.duty) AND waived.formed_at >= owed.since)
	 ORDER BY owed.duty`

// LoadDutyPaymentStanding 读一个范围此刻要付的各笔税费（口径见 ports.DutyPaymentStanding）。核对经 rebuildVerification
// 整门重验，坏行作错误交回。
func (store *DutyPaymentReconciliation) LoadDutyPaymentStanding(
	ctx context.Context,
	tenant domain.TenantID,
	scope domain.DecisionScopeReference,
) (ports.DutyPaymentStanding, error) {
	fail := func(err error) (ports.DutyPaymentStanding, error) {
		return ports.DutyPaymentStanding{}, fmt.Errorf("load duty payment standing: %w", err)
	}
	if strings.TrimSpace(scope.String()) == "" {
		return fail(errors.New("the scope is blank"))
	}
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	rows, err := querier.Query(ctx, dutyPaymentStandingQuery, tenant.String(), scope.String())
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	standing := ports.DutyPaymentStanding{}
	for rows.Next() {
		var (
			dutyRaw                                                                     string
			funds, digest, fundsVersion, procedure, coverage, delta, validity, basisRef *string
			verifiedAt                                                                  *time.Time
		)
		if err := rows.Scan(&dutyRaw, &funds, &digest, &fundsVersion, &procedure, &coverage, &delta, &validity, &basisRef, &verifiedAt); err != nil {
			return fail(err)
		}
		duty, err := domain.NewAssessedDutyReference(dutyRaw)
		if err != nil {
			return fail(err)
		}
		item := ports.AssessedDutyStanding{Duty: duty}
		if verifiedAt != nil {
			key := ports.DutyVerificationKey{TenantID: tenant, Duty: duty, Scope: scope, Digest: *digest}
			if key.Funds, err = domain.NewExternalFundsFactReference(*funds); err != nil {
				return fail(err)
			}
			verification, err := rebuildVerification(key, *fundsVersion, *procedure, *coverage, *delta, *validity, *verifiedAt)
			if err != nil {
				return fail(err)
			}
			item.Current, item.Verified = ports.DutyVerificationRecord{Key: key, Verification: verification, Basis: *basisRef}, true
		}
		standing.Duties = append(standing.Duties, item)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	rows.Close()
	if len(standing.Duties) > 0 {
		return standing, nil
	}
	if err := querier.QueryRow(ctx,
		`SELECT EXISTS (
			SELECT 1 FROM customs_compliance.duty_payment_collaboration
			 WHERE tenant_id = $1 AND scope_ref = $2 AND kind = 'EXPLICITLY_NOT_REQUIRED')`,
		tenant.String(), scope.String(),
	).Scan(&standing.NotRequired); err != nil {
		return fail(err)
	}
	return standing, nil
}
