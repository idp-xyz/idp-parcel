package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/pilotgovernance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// GovernanceRegisters 实现治理登记册五册的列表读端口（票 admin-skeleton-closure-batch/02
// 的三册，接管册依 ADR-0155；键形依 ADR-0083）。与写侧仓储分立成型：写侧按标识取单行、
// 供冲突预检与恢复门，这一口只做目录上列——两种消费不共口，理由与
// ports.GovernanceRegistryRead 口面注同句。接管的盘点 jsonb 不透出，装载归
// Takeovers.FindByInterval。
//
// 只读：上列不重建领域对象、不做冲突判断。语句**没有租户条件**——不是漏了 ADR-0003
// 那一句，是这些表没有租户列（产品级机制，ADR-0083 Decision 一），往语句里写租户
// 条件才是错的。恢复决定的盘点 jsonb 不透出，装载归 Resumptions.FindBySuspension。
//
// 取页按 ports 上各册的声明（ADR-0144）：总数一句、本页一句，同一组条件，不保证同一快照。
type GovernanceRegisters struct {
	db *bentopg.DB
}

func NewGovernanceRegisters(db *bentopg.DB) (*GovernanceRegisters, error) {
	if db == nil {
		return nil, fmt.Errorf("pilot governance postgres: db is nil")
	}
	return &GovernanceRegisters{db: db}, nil
}

var _ ports.GovernanceRegistryRead = (*GovernanceRegisters)(nil)

// 各册的落列。q 覆盖的列与各册声明头注同句；表没有租户列，取页的固定条件为空。
var (
	authorityIntervalPages = ports.AuthorityIntervalRegistryPages.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"insertedAt": "inserted_at"},
		Identity: []string{"interval_id"},
		// open 落在终点缺席的文本形上（'true' / 'false'，与词表同词），与扫进 HasToAt 的是同一列。
		Filters: map[string]string{"open": "(to_at IS NULL)::text"},
		Keyword: []string{"object_scope", "capability", "fact_kind", "authority"},
	})
	suspensionPages = ports.SuspensionRegistryPages.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"occurredAt": "occurred_at"},
		Identity: []string{"suspension_id"},
		Filters:  map[string]string{"resumed": "(" + suspensionResumed + ")::text"},
		Keyword:  []string{"suspension_id", "trigger_source", "scope", "executed_by"},
	})
	resumptionPages = ports.ResumptionRegistryPages.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"decidedAt": "decided_at"},
		Identity: []string{"suspension_id"},
		Keyword:  []string{"suspension_id", "decided_by"},
	})
	takeoverPages = ports.TakeoverRegistryPages.MustBind(cataloguepage.Columns{
		Sorts: map[string]string{"effectiveAt": "effective_at"},
		Identity: []string{
			"object_scope", "capability", "fact_kind", "authority", "from_at", takeoverIntervalEnd,
		},
		Keyword: []string{"object_scope", "capability", "fact_kind", "authority"},
	})
	stageReviewPages = ports.StageReviewRegistryPages.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"decidedAt": "decided_at"},
		Identity: []string{"objective", "candidate_set_id"},
		Keyword:  []string{"objective", "candidate_set_id", "scope", "evidence_pack", "decided_by"},
	})
)

// stageReviewCandidate 取评审固定的那一组的一列。外键 stage_review_candidates_fkey 保证那一组在；子查询走组的主键，不另建
// 索引。不改成连表：两表都有 scope 与 inserted_at，连表后 q 与行标识的列名都得改写成带表名的，取页声明上的列就不再是本册的列。
func stageReviewCandidate(column string) string {
	return `(SELECT candidate.` + column + ` FROM pilot_governance.candidate_version_set AS candidate
		  WHERE candidate.set_id = stage_review.candidate_set_id)`
}

// suspensionResumed 是暂停册状态维 resumed 的表达式：恢复册上有没有这条暂停那一行。筛选维与随行选出、扫进 Resumed 的用的都是
// 这一份，筛与答读同一格。外层的列按表名限定——子查询里不限定的 suspension_id 会落到恢复册自己那一列上。子查询走恢复册主键
// resumption_decision_pkey，不另建索引。
const suspensionResumed = `EXISTS (
		SELECT 1 FROM pilot_governance.resumption_decision AS resumption
		 WHERE resumption.suspension_id = suspension_decision.suspension_id)`

// takeoverIntervalEnd 是接管册行标识里「区间终点，开放区间取起点」那一段的落列。ORDER BY 与选列用的都是这一份，游标
// 位置取它随行扫回来的值，不在 Go 里照着重算。它必须与索引 takeover_record_by_effective 里的表达式逐字相同，规划器才
// 认得那条索引。
const takeoverIntervalEnd = "COALESCE(to_at, from_at)"

// registryListLimit 判据与各上下文目录读口同款：limit 非正是调用方编程错误，静默
// 答一页会把「忘了传」变成一个没人决定过的页大小。
func registryListLimit(operation string, limit int) error {
	if limit < 1 {
		return fmt.Errorf("%s: limit must be positive, got %d", operation, limit)
	}
	return nil
}

// registryPage 是各册共用的取页：按 binding 拼出总数与本页两句，逐行交 scan 扫描，再切页编游标。position 只能取
// scan 扫回来的列值（cataloguepage.Finish 头注）。
func registryPage[Scanned any](
	ctx context.Context,
	db *bentopg.DB,
	binding *cataloguepage.Binding,
	query cataloguepage.Query,
	limit int,
	selection, source string,
	scan func(scan func(dest ...any) error) (Scanned, error),
	position func(row Scanned, sortField string) cataloguepage.Position,
) (cataloguepage.Result[Scanned], error) {
	plan, err := binding.Plan(query, "", nil, limit)
	if err != nil {
		return cataloguepage.Result[Scanned]{}, err
	}
	querier, err := db.ReadExecutor(ctx)
	if err != nil {
		return cataloguepage.Result[Scanned]{}, err
	}
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(source), plan.Args...).Scan(&total); err != nil {
		return cataloguepage.Result[Scanned]{}, err
	}
	rows, err := querier.Query(ctx, plan.PageSQL(selection, source), plan.PageArgs...)
	if err != nil {
		return cataloguepage.Result[Scanned]{}, err
	}
	defer rows.Close()

	var fetched []Scanned
	for rows.Next() {
		row, err := scan(rows.Scan)
		if err != nil {
			return cataloguepage.Result[Scanned]{}, err
		}
		fetched = append(fetched, row)
	}
	if err := rows.Err(); err != nil {
		return cataloguepage.Result[Scanned]{}, err
	}
	return cataloguepage.Finish(query, fetched, limit, total, position)
}

// scannedAuthorityInterval 带着代理键：它是行标识、要进游标，却不是区间的身份，不进上列行。
type scannedAuthorityInterval struct {
	intervalID int64
	row        ports.AuthorityIntervalRegistryRow
}

// ListAuthorityIntervals 上列生产权威区间册。缺省按登记时间倒序、同刻按追加序 interval_id 同向收尾。
func (registers *GovernanceRegisters) ListAuthorityIntervals(
	ctx context.Context,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.AuthorityIntervalRegistryRow], error) {
	if err := registryListLimit("list authority intervals", limit); err != nil {
		return cataloguepage.Result[ports.AuthorityIntervalRegistryRow]{}, err
	}
	page, err := registryPage(ctx, registers.db, authorityIntervalPages, query, limit,
		`interval_id, object_scope, capability, fact_kind, authority, from_at, to_at, inserted_at`,
		"pilot_governance.authority_interval",
		func(scan func(dest ...any) error) (scannedAuthorityInterval, error) {
			var scanned scannedAuthorityInterval
			var toAt *time.Time
			row := &scanned.row
			if err := scan(
				&scanned.intervalID, &row.ObjectScope, &row.Capability, &row.FactKind, &row.Authority,
				&row.FromAt, &toAt, &row.InsertedAt,
			); err != nil {
				return scannedAuthorityInterval{}, err
			}
			if toAt != nil {
				row.ToAt, row.HasToAt = *toAt, true
			}
			return scanned, nil
		},
		func(scanned scannedAuthorityInterval, _ string) cataloguepage.Position {
			return cataloguepage.Position{
				Value:    cataloguepage.FormatInstant(scanned.row.InsertedAt),
				Identity: []string{cataloguepage.FormatInteger(scanned.intervalID)},
			}
		},
	)
	if err != nil {
		return cataloguepage.Result[ports.AuthorityIntervalRegistryRow]{}, fmt.Errorf("list authority intervals: %w", err)
	}
	intervals := make([]ports.AuthorityIntervalRegistryRow, 0, len(page.Rows))
	for _, scanned := range page.Rows {
		intervals = append(intervals, scanned.row)
	}
	return cataloguepage.Result[ports.AuthorityIntervalRegistryRow]{Rows: intervals, Next: page.Next, Total: page.Total}, nil
}

// ListSuspensions 上列暂停决定册。缺省按发生时刻倒序、同刻按暂停标识同向（倒序）收尾。
func (registers *GovernanceRegisters) ListSuspensions(
	ctx context.Context,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.SuspensionRegistryRow], error) {
	if err := registryListLimit("list suspensions", limit); err != nil {
		return cataloguepage.Result[ports.SuspensionRegistryRow]{}, err
	}
	page, err := registryPage(ctx, registers.db, suspensionPages, query, limit,
		`suspension_id, trigger_source, basis, evidence, scope, executed_by,
		 occurred_at, effective_at, in_transit_note, `+suspensionResumed,
		"pilot_governance.suspension_decision",
		func(scan func(dest ...any) error) (ports.SuspensionRegistryRow, error) {
			var row ports.SuspensionRegistryRow
			err := scan(
				&row.SuspensionID, &row.TriggerSource, &row.Basis, &row.Evidence,
				&row.Scope, &row.ExecutedBy, &row.OccurredAt, &row.EffectiveAt,
				&row.InTransitNote, &row.Resumed,
			)
			return row, err
		},
		func(row ports.SuspensionRegistryRow, _ string) cataloguepage.Position {
			return cataloguepage.Position{
				Value:    cataloguepage.FormatInstant(row.OccurredAt),
				Identity: []string{row.SuspensionID},
			}
		},
	)
	if err != nil {
		return cataloguepage.Result[ports.SuspensionRegistryRow]{}, fmt.Errorf("list suspensions: %w", err)
	}
	return page, nil
}

// ListResumptions 上列恢复决定册。缺省按决定时刻倒序、同刻按被恢复的暂停标识同向（倒序）收尾。
// 盘点 jsonb 不选列。
func (registers *GovernanceRegisters) ListResumptions(
	ctx context.Context,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ResumptionRegistryRow], error) {
	if err := registryListLimit("list resumptions", limit); err != nil {
		return cataloguepage.Result[ports.ResumptionRegistryRow]{}, err
	}
	page, err := registryPage(ctx, registers.db, resumptionPages, query, limit,
		`suspension_id, release_evidence, consistency_check, inventory_taken_at,
		 decided_by, decided_at, effective_at`,
		"pilot_governance.resumption_decision",
		func(scan func(dest ...any) error) (ports.ResumptionRegistryRow, error) {
			var row ports.ResumptionRegistryRow
			err := scan(
				&row.SuspensionID, &row.ReleaseEvidence, &row.ConsistencyCheck,
				&row.InventoryTakenAt, &row.DecidedBy, &row.DecidedAt, &row.EffectiveAt,
			)
			return row, err
		},
		func(row ports.ResumptionRegistryRow, _ string) cataloguepage.Position {
			return cataloguepage.Position{
				Value:    cataloguepage.FormatInstant(row.DecidedAt),
				Identity: []string{row.SuspensionID},
			}
		},
	)
	if err != nil {
		return cataloguepage.Result[ports.ResumptionRegistryRow]{}, fmt.Errorf("list resumptions: %w", err)
	}
	return page, nil
}

// scannedTakeover 带着行标识末段扫回来的值：那一列是读面导出的，只进游标、不作答复字段，不进上列行。
type scannedTakeover struct {
	intervalEnd time.Time
	row         ports.TakeoverRegistryRow
}

// ListTakeovers 上列对象级接管册。缺省按生效时刻倒序，同刻按行标识同向（倒序）收尾（ports.TakeoverRegistryPages
// 头注）。盘点 jsonb 不选列。
func (registers *GovernanceRegisters) ListTakeovers(
	ctx context.Context,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.TakeoverRegistryRow], error) {
	if err := registryListLimit("list takeovers", limit); err != nil {
		return cataloguepage.Result[ports.TakeoverRegistryRow]{}, err
	}
	page, err := registryPage(ctx, registers.db, takeoverPages, query, limit,
		`object_scope, capability, fact_kind, authority, from_at, to_at,
		 stop_evidence, accepted_facts, pending_externals, actual_control,
		 responsibilities, next_action, inventory_taken_at, effective_at, `+takeoverIntervalEnd,
		"pilot_governance.takeover_record",
		func(scan func(dest ...any) error) (scannedTakeover, error) {
			var scanned scannedTakeover
			var toAt *time.Time
			row := &scanned.row
			if err := scan(
				&row.ObjectScope, &row.Capability, &row.FactKind, &row.Authority,
				&row.FromAt, &toAt, &row.StopEvidence, &row.AcceptedFacts,
				&row.PendingExternals, &row.ActualControl, &row.Responsibilities,
				&row.NextAction, &row.InventoryTakenAt, &row.EffectiveAt, &scanned.intervalEnd,
			); err != nil {
				return scannedTakeover{}, err
			}
			if toAt != nil {
				row.ToAt, row.HasToAt = *toAt, true
			}
			return scanned, nil
		},
		takeoverPosition,
	)
	if err != nil {
		return cataloguepage.Result[ports.TakeoverRegistryRow]{}, fmt.Errorf("list takeovers: %w", err)
	}
	takeovers := make([]ports.TakeoverRegistryRow, 0, len(page.Rows))
	for _, scanned := range page.Rows {
		takeovers = append(takeovers, scanned.row)
	}
	return cataloguepage.Result[ports.TakeoverRegistryRow]{Rows: takeovers, Next: page.Next, Total: page.Total}, nil
}

// takeoverPosition 的各段都取扫回来的列值，末段就是 takeoverIntervalEnd 那一列。
func takeoverPosition(scanned scannedTakeover, _ string) cataloguepage.Position {
	row := scanned.row
	return cataloguepage.Position{
		Value: cataloguepage.FormatInstant(row.EffectiveAt),
		Identity: []string{
			row.ObjectScope, row.Capability, row.FactKind, row.Authority,
			cataloguepage.FormatInstant(row.FromAt), cataloguepage.FormatInstant(scanned.intervalEnd),
		},
	}
}

// ListStageReviews 上列阶段评审册。缺省按决定时刻倒序、同刻按（评审目标、候选版本组）同向收尾。保留偏差从 deviations jsonb
// 照登解出——它是 Go 的决定内容，不是盘点那种另走装载口的明细（ports.StageReviewRegistryRow 头注）。
func (registers *GovernanceRegisters) ListStageReviews(
	ctx context.Context,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.StageReviewRegistryRow], error) {
	if err := registryListLimit("list stage reviews", limit); err != nil {
		return cataloguepage.Result[ports.StageReviewRegistryRow]{}, err
	}
	page, err := registryPage(ctx, registers.db, stageReviewPages, query, limit,
		`objective, candidate_set_id, stage, scope, `+stageReviewCandidate("parameters")+`, `+stageReviewCandidate("rules")+`,
		 evidence_pack, verdict, disposition, deviations, decided_by, decided_at, effective_at`,
		"pilot_governance.stage_review",
		func(scan func(dest ...any) error) (ports.StageReviewRegistryRow, error) {
			var row ports.StageReviewRegistryRow
			var disposition *string
			var deviationsJSON []byte
			if err := scan(
				&row.Objective, &row.CandidateSetID, &row.Stage, &row.Scope, &row.Parameters, &row.Rules,
				&row.EvidencePack, &row.Verdict, &disposition, &deviationsJSON,
				&row.DecidedBy, &row.DecidedAt, &row.EffectiveAt,
			); err != nil {
				return ports.StageReviewRegistryRow{}, err
			}
			if disposition != nil {
				row.Disposition, row.HasDisposition = *disposition, true
			}
			var deviations []deviationRow
			if err := json.Unmarshal(deviationsJSON, &deviations); err != nil {
				return ports.StageReviewRegistryRow{}, fmt.Errorf("decode deviations of %s: %w", row.Objective, err)
			}
			row.Deviations = make([]ports.StageReviewDeviationRow, 0, len(deviations))
			for _, deviation := range deviations {
				row.Deviations = append(row.Deviations, ports.StageReviewDeviationRow{
					Scope:         deviation.Scope,
					Control:       deviation.Control,
					Owner:         deviation.Owner,
					CloseBy:       deviation.CloseBy,
					ResidualRisk:  deviation.ResidualRisk,
					AcceptanceRef: deviation.AcceptanceRef,
				})
			}
			return row, nil
		},
		func(row ports.StageReviewRegistryRow, _ string) cataloguepage.Position {
			return cataloguepage.Position{
				Value:    cataloguepage.FormatInstant(row.DecidedAt),
				Identity: []string{row.Objective, row.CandidateSetID},
			}
		},
	)
	if err != nil {
		return cataloguepage.Result[ports.StageReviewRegistryRow]{}, fmt.Errorf("list stage reviews: %w", err)
	}
	return page, nil
}
