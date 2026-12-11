package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// ErrReachabilityResolutionRequired 说明这次可达性判断没有形成时的商业解析。
// 空串写进账会在「提交接收」的同一时点上撞上旧键，决定再把旧判断配给新解析。
var ErrReachabilityResolutionRequired = errors.New("parcel shipment: reachability judgment has no resolution")

// ErrReachabilityJudgmentNotReplaced 说明任务上没有那一份待顶替的判断：那一行已被另一份判断顶替，或者两个标识缺了一个。
var ErrReachabilityJudgmentNotReplaced = errors.New("parcel shipment: superseded reachability judgment not on the task")

// AcceptanceJudgments 同时实现 ports.AcceptanceJudgmentRecorder 与
// ports.RecordedJudgmentReader：接受判断任务上采用了什么，与提交决定前读回什么，是同一批
// 行的两面。拆成两个类型只会让「写进去的形状」与「读出来的形状」各有一处定义。
//
// 一切查询按（租户 + 委托标识）圈定。委托标识的唯一性本就按租户圈定，只凭标识定不到一份
// 委托——跨租户同号的两份就会读到彼此的判断，而 ADR-0003 把租户定为最高数据隔离边界。
//
// 判断与处理尝试只追加：同键重复到达用 ON CONFLICT DO NOTHING 译成重放（撞键的 INSERT 不
// 打中止事务，编排还要在同一事务里继续）。四个写口都只交回 error，因此「已经记过了」没有
// 可交回的业务取值——把它译成错误会让编排报`判断未记录`，而库里确实记着一份。
type AcceptanceJudgments struct {
	db *bentopg.DB
}

func NewAcceptanceJudgments(db *bentopg.DB) (*AcceptanceJudgments, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel shipment postgres: db is nil")
	}
	return &AcceptanceJudgments{db: db}, nil
}

// RecordReachabilityJudgment 把一个已采用的可达性判断追加到任务上。
//
// 同一成员的重判各占一行，键上带提交版本、时点与形成时的解析。
// 同版本、同成员、同时点、同一解析再来一次是权威重放，保留先到者。新版本或新解析即使被时点策略
// 钉在同一时点，也各占一行（迁移 0018、0023）。没有形成时的解析则拒绝写入，不记空串。网络视图换代后
// 的重判与原判四样都相同，不走这里，走 ReplaceReachabilityJudgment。
func (repository *AcceptanceJudgments) RecordReachabilityJudgment(
	ctx context.Context,
	tenant domain.TenantID,
	requestID domain.ShipmentRequestID,
	version domain.SubmissionVersionID,
	judgment domain.ReachabilityJudgment,
) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("record reachability judgment: %w", err)
	}
	if judgment.FormedUnderResolution().String() == "" {
		return fmt.Errorf("record reachability judgment: %w", ErrReachabilityResolutionRequired)
	}

	asOf := judgment.AsOf()
	_, err = executor.Exec(ctx,
		`INSERT INTO parcel_shipment.acceptance_reachability_judgment
			(tenant_id, shipment_request_id, submission_version, parcel_id, as_of_at,
			 judgment_id, judgment_value, basis_ref,
			 as_of_kind, as_of_semantics, as_of_policy, resolution_id)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
		 ON CONFLICT DO NOTHING`,
		tenant.String(),
		requestID.String(),
		version.String(),
		judgment.DeclaredParcelID().String(),
		asOf.At().UTC(),
		nullableText(judgment.JudgmentID().String()),
		judgment.Value().String(),
		nullableText(judgment.Basis().String()),
		asOf.Kind().String(),
		asOf.Semantics().String(),
		asOf.PolicyVersion().String(),
		judgment.FormedUnderResolution().String(),
	)
	if err != nil {
		return fmt.Errorf("record reachability judgment: %w", err)
	}
	return nil
}

// ReplaceReachabilityJudgment 在原判那一行上换成重判：判断标识、取值与依据改写，版本、成员、时点与解析不动。
//
// 只认 superseded 或新判断自己：前者是这一次顶替，后者是同一次顶替的重放。两样都不是，说明那一行已被
// 另一份判断顶替过，交回 ErrReachabilityJudgmentNotReplaced，不在别人的结果上再盖一层。
func (repository *AcceptanceJudgments) ReplaceReachabilityJudgment(
	ctx context.Context,
	tenant domain.TenantID,
	requestID domain.ShipmentRequestID,
	version domain.SubmissionVersionID,
	superseded domain.ReachabilityJudgmentID,
	judgment domain.ReachabilityJudgment,
) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("replace reachability judgment: %w", err)
	}
	if judgment.FormedUnderResolution().String() == "" {
		return fmt.Errorf("replace reachability judgment: %w", ErrReachabilityResolutionRequired)
	}
	if superseded.String() == "" || judgment.JudgmentID().String() == "" {
		return fmt.Errorf("replace reachability judgment: %w", ErrReachabilityJudgmentNotReplaced)
	}
	tag, err := executor.Exec(ctx,
		`UPDATE parcel_shipment.acceptance_reachability_judgment
		    SET judgment_id = $7, judgment_value = $8, basis_ref = $9
		  WHERE tenant_id = $1 AND shipment_request_id = $2 AND submission_version = $3
		    AND parcel_id = $4 AND as_of_at = $5 AND resolution_id = $6
		    AND judgment_id IN ($10, $7)`,
		tenant.String(),
		requestID.String(),
		version.String(),
		judgment.DeclaredParcelID().String(),
		judgment.AsOf().At().UTC(),
		judgment.FormedUnderResolution().String(),
		judgment.JudgmentID().String(),
		judgment.Value().String(),
		nullableText(judgment.Basis().String()),
		superseded.String(),
	)
	if err != nil {
		return fmt.Errorf("replace reachability judgment: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("replace reachability judgment: %w", ErrReachabilityJudgmentNotReplaced)
	}
	return nil
}

// RecordFinancialControlResult 把一次已采用的接受前财务控制结果追加到任务上。
//
// 不按成员分行：控制作用在整份委托上。键上同样带提交版本与时点，理由与可达性一致。
func (repository *AcceptanceJudgments) RecordFinancialControlResult(
	ctx context.Context,
	tenant domain.TenantID,
	requestID domain.ShipmentRequestID,
	version domain.SubmissionVersionID,
	result domain.FinancialControlResult,
) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("record financial control result: %w", err)
	}

	asOf := result.AsOf()
	// 占用所在的作用域随结果同行落库，释放按它认领（ADR-0282 决定四）；`明确无控制`没有，三列写 NULL。
	scope := result.Scope()
	_, err = executor.Exec(ctx,
		`INSERT INTO parcel_shipment.acceptance_financial_control
			(tenant_id, shipment_request_id, submission_version, as_of_at,
			 result_id, control_outcome, basis_ref, joint_pass_condition,
			 as_of_kind, as_of_semantics, as_of_policy,
			 occupation_legal_entity, occupation_settlement_account, occupation_currency)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
		 ON CONFLICT DO NOTHING`,
		tenant.String(),
		requestID.String(),
		version.String(),
		asOf.At().UTC(),
		nullableText(result.ResultID().String()),
		result.Outcome().String(),
		nullableText(result.Basis().String()),
		nullableText(result.JointPassCondition().String()),
		asOf.Kind().String(),
		asOf.Semantics().String(),
		asOf.PolicyVersion().String(),
		nullableText(scope.LegalEntity()),
		nullableText(scope.Account()),
		nullableText(scope.Currency()),
	)
	if err != nil {
		return fmt.Errorf("record financial control result: %w", err)
	}

	// 逐项与父行同一事务、同一时点键：同一次控制的重放在父行撞 ON CONFLICT DO NOTHING，项也照样
	// 不重写。`明确无控制`没有项，这个循环不转。受限项的采用引用（失败处置 × 责任引用，ADR-0132 决定三）
	// 随项同行落库；没采用的项两列写 NULL，读回如实是「未采用」。
	for _, item := range result.Items() {
		var disposition, responsibility any
		if adopted, present := item.AdoptedDisposition(); present {
			disposition = adopted.FailureDisposition().String()
			responsibility = adopted.Responsibility().String()
		}
		_, err = executor.Exec(ctx,
			`INSERT INTO parcel_shipment.acceptance_financial_control_item
				(tenant_id, shipment_request_id, submission_version, as_of_at,
				 control_kind, evaluation_order, item_conclusion, basis_ref,
				 failure_disposition, responsibility_ref)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
			 ON CONFLICT DO NOTHING`,
			tenant.String(),
			requestID.String(),
			version.String(),
			asOf.At().UTC(),
			item.Kind().String(),
			int32(item.Order()),
			item.Conclusion().String(),
			nullableText(item.Basis().String()),
			disposition,
			responsibility,
		)
		if err != nil {
			return fmt.Errorf("record financial control item: %w", err)
		}
	}
	return nil
}

// RecordProcessingAttempt 追加一条没能推进的处理记录。
//
// 同一续办引用同一时刻是同一次尝试的重放；真卡了两轮会有两个时刻，各占一行——只留最近一条
// 就说不出这份委托卡过几轮、各卡在哪里。结算原因、服务产品与版本缺席时写空（迁移 0038）；
// 计价缺项码缺席时写 NULL 而不是空数组（迁移 0039）——空数组会被读成「点名了零项」。
func (repository *AcceptanceJudgments) RecordProcessingAttempt(
	ctx context.Context,
	tenant domain.TenantID,
	requestID domain.ShipmentRequestID,
	version domain.SubmissionVersionID,
	attempt domain.ProcessingAttempt,
) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("record processing attempt: %w", err)
	}

	settlementReason, _ := attempt.SettlementReason()
	var gapCodes []string
	if codes := attempt.EstimateGapCodes(); len(codes) > 0 {
		gapCodes = codes
	}
	_, err = executor.Exec(ctx,
		`INSERT INTO parcel_shipment.acceptance_processing_attempt
			(tenant_id, shipment_request_id, continuation_ref, attempted_at,
			 reason_ref, resume_path, settlement_reason, service_product, submission_version,
			 estimate_gap_codes)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		 ON CONFLICT DO NOTHING`,
		tenant.String(),
		requestID.String(),
		attempt.ContinuationReference().String(),
		attempt.AttemptedAt().UTC(),
		attempt.Reason().String(),
		attempt.ResumePath().String(),
		nullableText(settlementReason.String()),
		nullableText(attempt.ServiceProduct().String()),
		nullableText(version.String()),
		gapCodes,
	)
	if err != nil {
		return fmt.Errorf("record processing attempt: %w", err)
	}
	return nil
}

// RecordAdoptedCommercialResolution 记下本轮采用的那次商业解析，后写覆盖。
//
// 覆盖是端口要求的：决定期的提交前重解会采用新的一次解析并再记一次，不覆盖的话下一轮读回
// 的就是已被取代的那次。重复记录同一标识因而是幂等的。
func (repository *AcceptanceJudgments) RecordAdoptedCommercialResolution(
	ctx context.Context,
	tenant domain.TenantID,
	requestID domain.ShipmentRequestID,
	resolution domain.CommercialResolutionID,
) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("record adopted commercial resolution: %w", err)
	}

	_, err = executor.Exec(ctx,
		`INSERT INTO parcel_shipment.acceptance_adopted_resolution
			(tenant_id, shipment_request_id, resolution_id)
		 VALUES ($1, $2, $3)
		 ON CONFLICT (tenant_id, shipment_request_id) DO UPDATE
		    SET resolution_id = EXCLUDED.resolution_id,
		        adopted_at    = now()`,
		tenant.String(),
		requestID.String(),
		resolution.String(),
	)
	if err != nil {
		return fmt.Errorf("record adopted commercial resolution: %w", err)
	}
	return nil
}

// LoadRecordedJudgments 取回这份委托在这一提交版本上当前采用的全部权威判断。
//
// 三样各自缺席时一律留零值，不凑：财务控制的零值按端口约定就是「尚未形成」，翻译函数据零值
// 形成`无法判定`；采用解析的零值是「还没有任何一轮采用过依据」，编排据它走首次解析而不是
// 重解。在这里造一个空壳结果，等于把一次没执行的控制写成通过。
//
// 两类判断只读本版的行：旧版本的判断是对旧内容作出的，留在库里作历史，不进当前版本的决定
// （端口注释与迁移 0018 头注）。采用解析每份委托一行，不分版本。
func (repository *AcceptanceJudgments) LoadRecordedJudgments(
	ctx context.Context,
	tenant domain.TenantID,
	requestID domain.ShipmentRequestID,
	version domain.SubmissionVersionID,
) (ports.RecordedJudgments, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return ports.RecordedJudgments{}, fmt.Errorf("load recorded judgments: %w", err)
	}

	adopted, err := loadAdoptedResolution(ctx, querier, tenant, requestID)
	if err != nil {
		return ports.RecordedJudgments{}, err
	}
	reachability, err := loadReachabilityJudgments(ctx, querier, tenant, requestID, version, adopted)
	if err != nil {
		return ports.RecordedJudgments{}, err
	}
	control, err := loadFinancialControl(ctx, querier, tenant, requestID, version)
	if err != nil {
		return ports.RecordedJudgments{}, err
	}
	stale, err := reachabilityFormedUnderAnotherResolution(ctx, querier, tenant, requestID, version, adopted)
	if err != nil {
		return ports.RecordedJudgments{}, err
	}
	return ports.RecordedJudgments{
		Reachability:                reachability,
		FinancialControl:            control,
		AdoptedCommercialResolution: adopted,
		ReachabilityStaleResolution: stale,
	}, nil
}

// loadReachabilityJudgments 在本版内逐成员只交回当前采用的那一份：已采用解析时只取该解析下的行，按时点取最新。
//
// 一个成员交回两份是不行的——形成决定那一步逐条译成校验结果，一份被推翻的`不可达`会连同
// 重判后的`可达`一起进 Decide，而任何一项确定性失败都拒绝整份版本。`AT-PS-037` 要的正是
// 「原结果不再用于接受」，历史留在行里但不参与本轮。
//
// DISTINCT ON 收下 ORDER BY 之后的第一行，所以时点必须降序——升序会把被推翻的那份交回去。
func loadReachabilityJudgments(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	requestID domain.ShipmentRequestID,
	version domain.SubmissionVersionID,
	adopted domain.CommercialResolutionID,
) ([]domain.ReachabilityJudgment, error) {
	rows, err := querier.Query(ctx,
		`SELECT DISTINCT ON (parcel_id)
		        parcel_id, judgment_id, judgment_value, basis_ref,
		        as_of_at, as_of_kind, as_of_semantics, as_of_policy, resolution_id
		   FROM parcel_shipment.acceptance_reachability_judgment
		  WHERE tenant_id = $1
		    AND shipment_request_id = $2
		    AND submission_version = $3
		    AND ($4 = '' OR resolution_id = $4)
		  ORDER BY parcel_id, as_of_at DESC, recorded_at DESC`,
		tenant.String(),
		requestID.String(),
		version.String(),
		adopted.String(),
	)
	if err != nil {
		return nil, fmt.Errorf("load reachability judgments: %w", err)
	}
	defer rows.Close()

	var judgments []domain.ReachabilityJudgment
	for rows.Next() {
		var (
			parcelID, valueRaw            string
			judgmentID, basisRef          *string
			asOfAt                        time.Time
			kindRaw, semantics, policyRaw string
			resolutionID                  string
		)
		if err := rows.Scan(&parcelID, &judgmentID, &valueRaw, &basisRef,
			&asOfAt, &kindRaw, &semantics, &policyRaw, &resolutionID); err != nil {
			return nil, fmt.Errorf("load reachability judgments: %w", err)
		}
		judgment, err := rebuildReachabilityJudgment(reachabilityRow{
			parcelID:     parcelID,
			judgmentID:   judgmentID,
			value:        valueRaw,
			basis:        basisRef,
			asOf:         asOfRow{at: asOfAt, kind: kindRaw, semantics: semantics, policy: policyRaw},
			resolutionID: resolutionID,
		})
		if err != nil {
			return nil, fmt.Errorf("load reachability judgments: %w", err)
		}
		judgments = append(judgments, judgment)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("load reachability judgments: %w", err)
	}
	return judgments, nil
}

// reachabilityFormedUnderAnotherResolution 回答：有成员的判断是在别的解析下形成的，而当前采用的解析下还没有。
func reachabilityFormedUnderAnotherResolution(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	requestID domain.ShipmentRequestID,
	version domain.SubmissionVersionID,
	adopted domain.CommercialResolutionID,
) (bool, error) {
	if adopted.String() == "" {
		return false, nil
	}
	var count int
	err := querier.QueryRow(ctx,
		`SELECT count(*) FROM (
		    SELECT parcel_id
		      FROM parcel_shipment.acceptance_reachability_judgment
		     WHERE tenant_id = $1
		       AND shipment_request_id = $2
		       AND submission_version = $3
		       AND resolution_id <> $4
		    EXCEPT
		    SELECT parcel_id
		      FROM parcel_shipment.acceptance_reachability_judgment
		     WHERE tenant_id = $1
		       AND shipment_request_id = $2
		       AND submission_version = $3
		       AND resolution_id = $4
		 ) stale`,
		tenant.String(),
		requestID.String(),
		version.String(),
		adopted.String(),
	).Scan(&count)
	if err != nil {
		return false, fmt.Errorf("reachability judgments formed under another resolution: %w", err)
	}
	return count > 0, nil
}

// loadFinancialControl 交回本版当前采用的那一次控制结果，同样按时点取最新。没有行时交回零值：
// 「从未形成控制」与「形成了一次通不过的控制」在读的人眼里必须不同。
func loadFinancialControl(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	requestID domain.ShipmentRequestID,
	version domain.SubmissionVersionID,
) (domain.FinancialControlResult, error) {
	var (
		outcomeRaw                          string
		resultID, basisRef, jointPass       *string
		asOfAt                              time.Time
		kindRaw, semantics, policyRaw       string
		scopeEntity, scopeAccount, scopeCcy *string
	)
	err := querier.QueryRow(ctx,
		`SELECT result_id, control_outcome, basis_ref, joint_pass_condition,
		        as_of_at, as_of_kind, as_of_semantics, as_of_policy,
		        occupation_legal_entity, occupation_settlement_account, occupation_currency
		   FROM parcel_shipment.acceptance_financial_control
		  WHERE tenant_id = $1
		    AND shipment_request_id = $2
		    AND submission_version = $3
		  ORDER BY as_of_at DESC
		  LIMIT 1`,
		tenant.String(),
		requestID.String(),
		version.String(),
	).Scan(&resultID, &outcomeRaw, &basisRef, &jointPass, &asOfAt, &kindRaw, &semantics, &policyRaw,
		&scopeEntity, &scopeAccount, &scopeCcy)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.FinancialControlResult{}, nil
	}
	if err != nil {
		return domain.FinancialControlResult{}, fmt.Errorf("load financial control result: %w", err)
	}

	// 项按父行的时点键取：读的是这一次控制自己的项，不是这一版所有控制的项。
	items, err := loadFinancialControlItems(ctx, querier, tenant, requestID, version, asOfAt)
	if err != nil {
		return domain.FinancialControlResult{}, err
	}

	result, err := rebuildFinancialControl(financialControlRow{
		resultID:  resultID,
		outcome:   outcomeRaw,
		basis:     basisRef,
		jointPass: jointPass,
		asOf:      asOfRow{at: asOfAt, kind: kindRaw, semantics: semantics, policy: policyRaw},
		items:     items,
		scope:     occupationScopeRow{legalEntity: scopeEntity, account: scopeAccount, currency: scopeCcy},
	})
	if err != nil {
		return domain.FinancialControlResult{}, fmt.Errorf("load financial control result: %w", err)
	}
	return result, nil
}

// loadFinancialControlItems 交回一次控制的逐项，按判断顺序排。
func loadFinancialControlItems(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	requestID domain.ShipmentRequestID,
	version domain.SubmissionVersionID,
	asOfAt time.Time,
) ([]controlItemRow, error) {
	rows, err := querier.Query(ctx,
		`SELECT control_kind, evaluation_order, item_conclusion, basis_ref,
		        failure_disposition, responsibility_ref
		   FROM parcel_shipment.acceptance_financial_control_item
		  WHERE tenant_id = $1
		    AND shipment_request_id = $2
		    AND submission_version = $3
		    AND as_of_at = $4
		  ORDER BY evaluation_order`,
		tenant.String(),
		requestID.String(),
		version.String(),
		asOfAt,
	)
	if err != nil {
		return nil, fmt.Errorf("load financial control items: %w", err)
	}
	defer rows.Close()

	var items []controlItemRow
	for rows.Next() {
		var row controlItemRow
		if err := rows.Scan(
			&row.kind, &row.order, &row.conclusion, &row.basis, &row.disposition, &row.responsibility,
		); err != nil {
			return nil, fmt.Errorf("load financial control items: %w", err)
		}
		items = append(items, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("load financial control items: %w", err)
	}
	return items, nil
}

func loadAdoptedResolution(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	requestID domain.ShipmentRequestID,
) (domain.CommercialResolutionID, error) {
	var raw string
	err := querier.QueryRow(ctx,
		`SELECT resolution_id
		   FROM parcel_shipment.acceptance_adopted_resolution
		  WHERE tenant_id = $1
		    AND shipment_request_id = $2`,
		tenant.String(),
		requestID.String(),
	).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.CommercialResolutionID{}, nil
	}
	if err != nil {
		return domain.CommercialResolutionID{}, fmt.Errorf("load adopted commercial resolution: %w", err)
	}

	resolution, err := domain.NewCommercialResolutionID(raw)
	if err != nil {
		return domain.CommercialResolutionID{}, fmt.Errorf("load adopted commercial resolution: %w", err)
	}
	return resolution, nil
}

// asOfRow 是时点在库里的四列。判断种类随行存而不由表名推：NewReachabilityJudgment 不校验
// asOf 的种类，按表名重建会把一份领域允许的判断悄悄读成另一类时点。
type asOfRow struct {
	at        time.Time
	kind      string
	semantics string
	policy    string
}

type reachabilityRow struct {
	parcelID     string
	judgmentID   *string
	value        string
	basis        *string
	asOf         asOfRow
	resolutionID string
}

type financialControlRow struct {
	resultID  *string
	outcome   string
	basis     *string
	jointPass *string
	asOf      asOfRow
	items     []controlItemRow
	scope     occupationScopeRow
}

type controlItemRow struct {
	kind       string
	order      int32
	conclusion string
	basis      *string
	// disposition 与 responsibility 成对：受限项采用的失败处置与责任引用（迁移 0021），存量行与采用之前
	// 记下的行两者皆 NULL。
	disposition    *string
	responsibility *string
}

// rebuildReachabilityJudgment 逐字段过领域构造门，`不适用`带依据、其余三值带标识由
// NewReachabilityJudgment 再验一遍——一行坏数据在构造门上暴露，不会变成一份看起来合法的
// 判断（ADR-0028 同款）。
func rebuildReachabilityJudgment(row reachabilityRow) (domain.ReachabilityJudgment, error) {
	parcelID, err := domain.NewDeclaredParcelID(row.parcelID)
	if err != nil {
		return domain.ReachabilityJudgment{}, err
	}
	value, err := reachabilityValueFrom(row.value)
	if err != nil {
		return domain.ReachabilityJudgment{}, err
	}
	asOf, err := row.asOf.judgmentAsOf()
	if err != nil {
		return domain.ReachabilityJudgment{}, err
	}

	spec := domain.ReachabilityJudgmentSpec{ParcelID: parcelID, Value: value, AsOf: asOf}
	if row.judgmentID != nil {
		if spec.JudgmentID, err = domain.NewReachabilityJudgmentID(*row.judgmentID); err != nil {
			return domain.ReachabilityJudgment{}, err
		}
	}
	if row.basis != nil {
		if spec.Basis, err = domain.NewReachabilityBasisReference(*row.basis); err != nil {
			return domain.ReachabilityJudgment{}, err
		}
	}
	judgment, err := domain.NewReachabilityJudgment(spec)
	if err != nil {
		return domain.ReachabilityJudgment{}, err
	}
	if row.resolutionID != "" {
		resolution, err := domain.NewCommercialResolutionID(row.resolutionID)
		if err != nil {
			return domain.ReachabilityJudgment{}, err
		}
		judgment = judgment.FormedUnder(resolution)
	}
	return judgment, nil
}

// rebuildFinancialControl 走重建门 RehydrateFinancialControlResult（ADR-0028 / ADR-0125 决定二）：库里
// 记的结论当数据收下，只校它与逐项在所记条件下一致——一行坏数据在门上暴露，不会变成一份看起来合法
// 的采用结果。逐项各自先过 NewControlItemResult 的构造门。
func rebuildFinancialControl(row financialControlRow) (domain.FinancialControlResult, error) {
	outcome, err := financialControlOutcomeFrom(row.outcome)
	if err != nil {
		return domain.FinancialControlResult{}, err
	}
	asOf, err := row.asOf.judgmentAsOf()
	if err != nil {
		return domain.FinancialControlResult{}, err
	}

	spec := domain.RehydrateFinancialControlResultSpec{Outcome: outcome, AsOf: asOf}
	if row.resultID != nil {
		if spec.ResultID, err = domain.NewFinancialControlResultID(*row.resultID); err != nil {
			return domain.FinancialControlResult{}, err
		}
	}
	if row.basis != nil {
		if spec.Basis, err = domain.NewControlBasisReference(*row.basis); err != nil {
			return domain.FinancialControlResult{}, err
		}
	}
	if row.jointPass != nil {
		if spec.JointPass, err = jointPassConditionFrom(*row.jointPass); err != nil {
			return domain.FinancialControlResult{}, err
		}
	}
	for _, itemRow := range row.items {
		item, err := rebuildControlItem(itemRow)
		if err != nil {
			return domain.FinancialControlResult{}, err
		}
		spec.Items = append(spec.Items, item)
	}
	if spec.Scope, err = row.scope.occupationScope(); err != nil {
		return domain.FinancialControlResult{}, err
	}
	return domain.RehydrateFinancialControlResult(spec)
}

// occupationScopeRow 是控制结果行上的三列作用域。库里 CHECK 已守三列同进同出；三列全空即存量行没存下。
type occupationScopeRow struct {
	legalEntity, account, currency *string
}

func (row occupationScopeRow) occupationScope() (domain.OccupationScope, error) {
	if row.legalEntity == nil && row.account == nil && row.currency == nil {
		return domain.OccupationScope{}, nil
	}
	if row.legalEntity == nil || row.account == nil || row.currency == nil {
		return domain.OccupationScope{}, fmt.Errorf("%w: occupation scope is partly recorded",
			domain.ErrInvalidRehydratedFinancialControlResult)
	}
	return domain.NewOccupationScope(*row.legalEntity, *row.account, *row.currency)
}

func rebuildControlItem(row controlItemRow) (domain.ControlItemResult, error) {
	kind, err := controlItemKindFrom(row.kind)
	if err != nil {
		return domain.ControlItemResult{}, err
	}
	conclusion, err := controlItemConclusionFrom(row.conclusion)
	if err != nil {
		return domain.ControlItemResult{}, err
	}
	if row.order <= 0 {
		return domain.ControlItemResult{}, fmt.Errorf("control item order %d is not a position", row.order)
	}
	var basis domain.ControlBasisReference
	if row.basis != nil {
		if basis, err = domain.NewControlBasisReference(*row.basis); err != nil {
			return domain.ControlItemResult{}, err
		}
	}
	item, err := domain.NewControlItemResult(kind, uint32(row.order), conclusion, basis)
	if err != nil {
		return domain.ControlItemResult{}, err
	}
	// 两列同缺即「未采用」，如实读回（ADR-0125 过渡口径由领域译）；同在则过采用门——成立项带处置、
	// 集外处置都在门上暴露。半截行 CHECK 已拒，读到只可能是绕过库面写的坏数据，同样报错不吸收。
	if row.disposition == nil && row.responsibility == nil {
		return item, nil
	}
	if row.disposition == nil || row.responsibility == nil {
		return domain.ControlItemResult{}, fmt.Errorf(
			"control item %s carries half an adopted disposition", row.kind)
	}
	disposition, err := controlFailureDispositionFrom(*row.disposition)
	if err != nil {
		return domain.ControlItemResult{}, err
	}
	responsibility, err := domain.NewControlResponsibilityReference(*row.responsibility)
	if err != nil {
		return domain.ControlItemResult{}, err
	}
	adopted, err := domain.NewAdoptedControlDisposition(disposition, responsibility)
	if err != nil {
		return domain.ControlItemResult{}, err
	}
	return item.WithAdoptedDisposition(adopted)
}

// controlFailureDispositionFrom 逐字对本上下文自有封闭集，集外报错不吸收（与 controlItemKindFrom 同一纪律）。
func controlFailureDispositionFrom(raw string) (domain.ControlFailureDisposition, error) {
	switch raw {
	case domain.RejectOnControlFailure.String():
		return domain.RejectOnControlFailure, nil
	case domain.AuthorizedDispositionOnControlFailure.String():
		return domain.AuthorizedDispositionOnControlFailure, nil
	default:
		return domain.ControlFailureDispositionInvalid, fmt.Errorf("unknown control failure disposition %q", raw)
	}
}

// judgmentAsOf 从行重建时点。走 NewEchoedAsOfPolicy 是唯一的路：NewJudgmentAsOf 收不下
// 第一阶段的声明，而库里存的本就是权威回显过的那一份。
func (row asOfRow) judgmentAsOf() (domain.JudgmentAsOf, error) {
	kind, err := judgmentKindFrom(row.kind)
	if err != nil {
		return domain.JudgmentAsOf{}, err
	}
	semantics, err := domain.NewAsOfSemanticsReference(row.semantics)
	if err != nil {
		return domain.JudgmentAsOf{}, err
	}
	policyVersion, err := domain.NewAsOfPolicyVersion(row.policy)
	if err != nil {
		return domain.JudgmentAsOf{}, err
	}
	echoed, err := domain.NewEchoedAsOfPolicy(kind, semantics, policyVersion)
	if err != nil {
		return domain.JudgmentAsOf{}, err
	}
	return domain.NewJudgmentAsOf(row.at.UTC(), echoed)
}

func reachabilityValueFrom(raw string) (domain.ReachabilityValue, error) {
	switch raw {
	case domain.ReachabilityReachable.String():
		return domain.ReachabilityReachable, nil
	case domain.ReachabilityUnreachable.String():
		return domain.ReachabilityUnreachable, nil
	case domain.ReachabilityInsufficientEvidence.String():
		return domain.ReachabilityInsufficientEvidence, nil
	case domain.ReachabilityNotApplicable.String():
		return domain.ReachabilityNotApplicable, nil
	default:
		return domain.ReachabilityValueInvalid, fmt.Errorf("unknown reachability value %q", raw)
	}
}

func financialControlOutcomeFrom(raw string) (domain.FinancialControlOutcome, error) {
	switch raw {
	case domain.FinancialControlHeld.String():
		return domain.FinancialControlHeld, nil
	case domain.FinancialControlRestricted.String():
		return domain.FinancialControlRestricted, nil
	case domain.FinancialControlNotApplicable.String():
		return domain.FinancialControlNotApplicable, nil
	case domain.FinancialControlCreditExposed.String():
		return domain.FinancialControlCreditExposed, nil
	default:
		return domain.FinancialControlOutcomeInvalid, fmt.Errorf("unknown financial control outcome %q", raw)
	}
}

// 下面三张字面量表与迁移 0019 的 CHECK 同源；领域再加一格而这里没跟时，读回报未知取值而不是静默
// 落进某一格（与 financialControlOutcomeFrom 同一条纪律）。
func jointPassConditionFrom(raw string) (domain.JointPassCondition, error) {
	switch raw {
	case domain.AllControlsPass.String():
		return domain.AllControlsPass, nil
	default:
		return domain.JointPassConditionInvalid, fmt.Errorf("unknown joint pass condition %q", raw)
	}
}

func controlItemKindFrom(raw string) (domain.ControlItemKind, error) {
	switch raw {
	case domain.PrepaidFreezeControlItem.String():
		return domain.PrepaidFreezeControlItem, nil
	case domain.CreditCheckControlItem.String():
		return domain.CreditCheckControlItem, nil
	default:
		return domain.ControlItemKindInvalid, fmt.Errorf("unknown control item kind %q", raw)
	}
}

func controlItemConclusionFrom(raw string) (domain.ControlItemConclusion, error) {
	switch raw {
	case domain.ControlItemSatisfied.String():
		return domain.ControlItemSatisfied, nil
	case domain.ControlItemRestricted.String():
		return domain.ControlItemRestricted, nil
	default:
		return domain.ControlItemConclusionInvalid, fmt.Errorf("unknown control item conclusion %q", raw)
	}
}

func judgmentKindFrom(raw string) (domain.JudgmentKind, error) {
	switch raw {
	case domain.ReachabilityJudgmentKind.String():
		return domain.ReachabilityJudgmentKind, nil
	case domain.FinancialControlJudgmentKind.String():
		return domain.FinancialControlJudgmentKind, nil
	default:
		return domain.JudgmentKindInvalid, fmt.Errorf("unknown judgment kind %q", raw)
	}
}

// nullableText 把领域侧的缺席（零值引用交回空串）写成 NULL。写成空串会让「这一支下权威不
// 签发标识」与「签发了一个空标识」在库里长得一模一样，而 CHECK 也就挡不住后者。
func nullableText(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

var (
	_ ports.AcceptanceJudgmentRecorder = (*AcceptanceJudgments)(nil)
	_ ports.RecordedJudgmentReader     = (*AcceptanceJudgments)(nil)
)
