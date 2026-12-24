package postgres

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 本文件让 ChannelSelectionDecisions 同时实现 ports.ChannelSelectionDecisionRead（票 label-channel/23）：
// 写侧登记册与运营查阅读口是同一只适配器，两个契约一只实现（判据同 TF 的 ExternalTrackingFacts 兼
// ExternalTrackingFactReviewRead）。读口只读列面，SQL 里不解释四格之外的任何语义——「并列冲突」就是
// conclusion 列等于 TIED 那个字面，字面取自领域封闭集的 String()，与迁移 CHECK 同一集合。
//
// 读回照旧走 rehydrateChannelSelectionDecision：列面就是权威内容，跨行命题由重建门核（ADR-0028），
// 查阅面不因为「只是看看」就绕开那道门——绕开了，一条坏记录会在页面上长得像合法的。

var _ ports.ChannelSelectionDecisionRead = (*ChannelSelectionDecisions)(nil)

// tiedChannelSelectionPages 把 ports.TiedChannelSelectionPages 落到列上；q 在决定号、商业范围、产品—渠道映射与包裹上做
// 字面包含。别名 tied：还等不等人裁由回指同表的子查询派生，两份表要分得开。
var tiedChannelSelectionPages = ports.TiedChannelSelectionPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"decidedAt": "tied.decided_at", "decisionId": "tied.decision_id"},
	Identity: []string{"tied.decision_id"},
	Keyword:  []string{"tied.decision_id", "tied.scope_ref", "tied.mapping_ref", "tied.parcel_ref"},
})

// channelTieSupersededSQL 与 channelTieEstablishedFromSQL 是判去向的两样事实在库上的写法，%[1]s 填并列决定那一份的别名。
// 清单的筛选与逐条带出的事实用的是同一对子查询：两处各写一遍，迟早清单筛掉的与页面标出的各说各话。
//
// 更新的决定按（决定时刻，标识）比先后，与清单的排序同一口径；建成的交易按建立时刻不早于决定时刻算——裁决那一路的
// 交易在重比之后才建，手工指名的也是在看到并列之后才去建。包含查与迁移 0014 的 GIN 索引是同一个表达式。
const (
	channelTieSupersededSQL = `EXISTS (
		SELECT 1 FROM parcel_shipment.channel_selection_decision AS later
		 WHERE later.tenant_id = %[1]s.tenant_id
		   AND later.parcel_ref = %[1]s.parcel_ref
		   AND later.scope_ref = %[1]s.scope_ref
		   AND later.mapping_ref = %[1]s.mapping_ref
		   AND (later.decided_at, later.decision_id) > (%[1]s.decided_at, %[1]s.decision_id))`
	channelTieEstablishedFromSQL = `FROM parcel_shipment.label_transaction AS established
		 WHERE established.tenant_id = %[1]s.tenant_id
		   AND (established.snapshot -> 'coveredParcels') @> jsonb_build_array(%[1]s.parcel_ref)
		   AND established.established_at >= %[1]s.decided_at`
)

// ListTiedChannelSelectionDecisions 按租户取并列冲突的一页：缺省按决定时刻倒序、同刻按标识倒序。收窄对象时固定条件多两个
// 等值，走与 ListBySubject 同一个索引（tenant_id, scope_ref, mapping_ref, decided_at）。不按时间隐式截断：留痕要求属实例
// 半边，窄口由调用方显式给。逐候选结果只对本页的决定取。
func (registry *ChannelSelectionDecisions) ListTiedChannelSelectionDecisions(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	filter ports.TiedChannelSelectionFilter,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[domain.ChannelSelectionDecision], error) {
	fail := func(err error) (cataloguepage.Result[domain.ChannelSelectionDecision], error) {
		return cataloguepage.Result[domain.ChannelSelectionDecision]{}, fmt.Errorf("list tied channel selection decisions: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	tenant := scope.TenantID()
	base := "tied.tenant_id = $1 AND tied.conclusion = $2"
	args := []any{tenant.String(), filter.Conclusion().String()}
	if subject, narrowed := filter.Subject(); narrowed {
		base += " AND tied.scope_ref = $3 AND tied.mapping_ref = $4"
		args = append(args, subject.Scope().String(), subject.Mapping().String())
	}
	if accounts, restricted := visibleAccountValues(scope); restricted {
		args = append(args, accounts)
		base += " AND " + channelSelectionOfVisibleCustomer("tied", fmt.Sprintf("$%d", len(args)))
	}
	if filter.Awaiting() {
		// 与 domain.ChannelTieStanding.StillAwaited 同一命题：没记包裹的判不出、照留；记了的，此后既没有更新的决定、也
		// 没有建成交易才留。
		base += " AND (tied.parcel_ref IS NULL OR (NOT " + fmt.Sprintf(channelTieSupersededSQL, "tied") +
			" AND NOT EXISTS (SELECT 1 " + fmt.Sprintf(channelTieEstablishedFromSQL, "tied") + ")))"
	}
	plan, err := tiedChannelSelectionPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}

	const source = "parcel_shipment.channel_selection_decision AS tied"
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(source), plan.Args...).Scan(&total); err != nil {
		return fail(err)
	}
	heads, err := scanChannelSelectionDecisionHeads(ctx, querier,
		plan.PageSQL("tied.decision_id, tied.scope_ref, tied.mapping_ref, tied.assembled_as_of, tied.rule, tied.decided_at, tied.conclusion, tied.parcel_ref", source),
		plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	page, err := cataloguepage.Finish(query, heads, limit, total, channelSelectionDecisionPosition)
	if err != nil {
		return fail(err)
	}
	result := cataloguepage.Result[domain.ChannelSelectionDecision]{
		Rows: []domain.ChannelSelectionDecision{}, Next: page.Next, Total: page.Total,
	}
	if len(page.Rows) == 0 {
		return result, nil
	}
	if result.Rows, err = rehydrateChannelSelectionDecisions(ctx, querier, tenant, page.Rows); err != nil {
		return fail(err)
	}
	return result, nil
}

// channelSelectionDecisionPosition 取头行扫描出的决定时刻与决定号：与 ORDER BY 用的是同一份列值。
func channelSelectionDecisionPosition(head channelSelectionDecisionRow, sortField string) cataloguepage.Position {
	value := head.id
	if sortField == "decidedAt" {
		value = cataloguepage.FormatInstant(head.decidedAt)
	}
	return cataloguepage.Position{Value: value, Identity: []string{head.id}}
}

// channelSelectionOfVisibleCustomer 是择优决定按客户可见范围收窄的那一条（ADR-0385）：决定记下了比的那件包裹，而那件包裹落在
// 看得见的客户账户上。没记包裹的决定认不出客户，只看得见一部分客户的人看不见它。
func channelSelectionOfVisibleCustomer(alias, accounts string) string {
	return "(" + alias + ".parcel_ref IS NOT NULL AND " +
		parcelExpressionOfVisibleCustomer(alias+".tenant_id", alias+".parcel_ref", accounts) + ")"
}

// FindChannelSelectionDecision 按（读作用域 + 决定标识）取一条。租户维在 SQL 条件上：别的租户拿同一个标识
// 得到的是「没有」，与真不存在同答（ADR-0029 探针纪律）；作用域按客户账户收窄时，看不见的那一条同样答「没有」。
func (registry *ChannelSelectionDecisions) FindChannelSelectionDecision(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	id domain.ChannelSelectionDecisionID,
) (domain.ChannelSelectionDecision, bool, error) {
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return domain.ChannelSelectionDecision{}, false, fmt.Errorf("find channel selection decision: %w", err)
	}
	tenant := scope.TenantID()
	condition, args := "decision.tenant_id = $1 AND decision.decision_id = $2", []any{tenant.String(), id.String()}
	if accounts, restricted := visibleAccountValues(scope); restricted {
		condition += " AND " + channelSelectionOfVisibleCustomer("decision", "$3")
		args = append(args, accounts)
	}
	heads, err := scanChannelSelectionDecisionHeads(ctx, querier,
		`SELECT decision_id, scope_ref, mapping_ref, assembled_as_of, rule, decided_at, conclusion, parcel_ref
		   FROM parcel_shipment.channel_selection_decision AS decision
		  WHERE `+condition,
		args...,
	)
	if err != nil {
		return domain.ChannelSelectionDecision{}, false, fmt.Errorf("find channel selection decision: %w", err)
	}
	if len(heads) == 0 {
		return domain.ChannelSelectionDecision{}, false, nil
	}
	decisions, err := rehydrateChannelSelectionDecisions(ctx, querier, tenant, heads)
	if err != nil {
		return domain.ChannelSelectionDecision{}, false, fmt.Errorf("find channel selection decision: %w", err)
	}
	return decisions[0], true, nil
}

// ListChannelSelectionDecisionsOfParcel 按（读作用域 + 包裹）取各条决定，最近的在前。看不见的包裹与没比过的同答空。
func (registry *ChannelSelectionDecisions) ListChannelSelectionDecisionsOfParcel(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	parcel domain.DeclaredParcelID,
	limit int,
) ([]domain.ChannelSelectionDecision, error) {
	if limit < 1 {
		return nil, fmt.Errorf("list channel selection decisions of parcel: limit must be positive, got %d", limit)
	}
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list channel selection decisions of parcel: %w", err)
	}
	tenant := scope.TenantID()
	condition, args := "decision.tenant_id = $1 AND decision.parcel_ref = $2", []any{tenant.String(), parcel.String(), limit}
	if accounts, restricted := visibleAccountValues(scope); restricted {
		condition += " AND " + channelSelectionOfVisibleCustomer("decision", "$4")
		args = append(args, accounts)
	}
	heads, err := scanChannelSelectionDecisionHeads(ctx, querier,
		`SELECT decision_id, scope_ref, mapping_ref, assembled_as_of, rule, decided_at, conclusion, parcel_ref
		   FROM parcel_shipment.channel_selection_decision AS decision
		  WHERE `+condition+`
		  ORDER BY decided_at DESC, decision_id DESC
		  LIMIT $3`,
		args...,
	)
	if err != nil {
		return nil, fmt.Errorf("list channel selection decisions of parcel: %w", err)
	}
	if len(heads) == 0 {
		return nil, nil
	}
	decisions, err := rehydrateChannelSelectionDecisions(ctx, querier, tenant, heads)
	if err != nil {
		return nil, fmt.Errorf("list channel selection decisions of parcel: %w", err)
	}
	return decisions, nil
}

// scanChannelSelectionDecisionHeads 跑一条只选头行八列的查询并按查询给的顺序读回。
func scanChannelSelectionDecisionHeads(
	ctx context.Context,
	querier bentopg.Querier,
	query string,
	args ...any,
) ([]channelSelectionDecisionRow, error) {
	rows, err := querier.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var heads []channelSelectionDecisionRow
	for rows.Next() {
		var head channelSelectionDecisionRow
		if err := rows.Scan(&head.id, &head.scope, &head.mapping, &head.assembledAsOf,
			&head.rule, &head.decidedAt, &head.conclusion, &head.parcel); err != nil {
			return nil, err
		}
		heads = append(heads, head)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return heads, nil
}

// rehydrateChannelSelectionDecisions 给一批头行取子行并逐条过重建门，保持头行的顺序。子行按标识集合一次
// 取回（ANY($2)）而不是逐条查：一页并列冲突的候选行一次读完，读口的往返次数不随页大小长。
func rehydrateChannelSelectionDecisions(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	heads []channelSelectionDecisionRow,
) ([]domain.ChannelSelectionDecision, error) {
	identifiers := make([]string, 0, len(heads))
	for _, head := range heads {
		identifiers = append(identifiers, head.id)
	}
	candidateRows, err := querier.Query(ctx,
		`SELECT decision_id, candidate_ref, evaluation_ref, outcome, exclusion
		   FROM parcel_shipment.channel_selection_candidate
		  WHERE tenant_id = $1
		    AND decision_id = ANY($2)
		  ORDER BY decision_id, position`,
		tenant.String(), identifiers,
	)
	if err != nil {
		return nil, fmt.Errorf("load channel selection candidates: %w", err)
	}
	defer candidateRows.Close()
	candidatesOf := make(map[string][]channelSelectionCandidateRow, len(heads))
	for candidateRows.Next() {
		var row channelSelectionCandidateRow
		if err := candidateRows.Scan(&row.decision, &row.candidate, &row.evaluation, &row.outcome, &row.exclusion); err != nil {
			return nil, fmt.Errorf("load channel selection candidates: %w", err)
		}
		candidatesOf[row.decision] = append(candidatesOf[row.decision], row)
	}
	if err := candidateRows.Err(); err != nil {
		return nil, fmt.Errorf("load channel selection candidates: %w", err)
	}

	decisions := make([]domain.ChannelSelectionDecision, 0, len(heads))
	for _, head := range heads {
		decision, err := rehydrateChannelSelectionDecision(tenant, head, candidatesOf[head.id])
		if err != nil {
			return nil, err
		}
		decisions = append(decisions, decision)
	}
	return decisions, nil
}

// ListChannelTieRulings 取这几条决定上已有的裁决。裁决册与决定册同在本上下文的库里，读它不另立适配器：查阅面要的是
// 「这条决定连它的裁决」，两样一只读口答。
func (registry *ChannelSelectionDecisions) ListChannelTieRulings(
	ctx context.Context,
	tenant domain.TenantID,
	decisions []domain.ChannelSelectionDecisionID,
) ([]domain.ChannelTieRuling, error) {
	if len(decisions) == 0 {
		return nil, nil
	}
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list channel tie rulings: %w", err)
	}
	identifiers := make([]string, 0, len(decisions))
	for _, decision := range decisions {
		identifiers = append(identifiers, decision.String())
	}
	rows, err := querier.Query(ctx,
		`SELECT decision_id, candidate, basis, ruled_by, ruled_at
		   FROM parcel_shipment.channel_tie_ruling
		  WHERE tenant_id = $1
		    AND decision_id = ANY($2)
		  ORDER BY decision_id`,
		tenant.String(), identifiers,
	)
	if err != nil {
		return nil, fmt.Errorf("list channel tie rulings: %w", err)
	}
	defer rows.Close()
	var rulings []domain.ChannelTieRuling
	for rows.Next() {
		var decision, candidate, basis, ruledBy string
		var ruledAt time.Time
		if err := rows.Scan(&decision, &candidate, &basis, &ruledBy, &ruledAt); err != nil {
			return nil, fmt.Errorf("list channel tie rulings: %w", err)
		}
		decisionID, err := domain.NewChannelSelectionDecisionID(decision)
		if err != nil {
			return nil, fmt.Errorf("list channel tie rulings: %w", err)
		}
		candidateID, err := domain.NewChannelCandidateID(candidate)
		if err != nil {
			return nil, fmt.Errorf("list channel tie rulings: %w", err)
		}
		ruling, err := domain.RehydrateChannelTieRuling(tenant, decisionID, candidateID, basis, ruledBy, ruledAt)
		if err != nil {
			return nil, fmt.Errorf("list channel tie rulings: %w", err)
		}
		rulings = append(rulings, ruling)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list channel tie rulings: %w", err)
	}
	return rulings, nil
}

// ListChannelTieFollowUps 取这几条决定之后的两样事实，连同那件包裹所属的委托与运单号。只对记了包裹的决定作答：没记的对不出
// 之后发生了什么。面单交易册、委托册与决定册同在本上下文的库里，这一问不另立适配器。
func (registry *ChannelSelectionDecisions) ListChannelTieFollowUps(
	ctx context.Context,
	tenant domain.TenantID,
	decisions []domain.ChannelSelectionDecisionID,
) ([]ports.ChannelTieFollowUp, error) {
	if len(decisions) == 0 {
		return nil, nil
	}
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list channel tie follow-ups: %w", err)
	}
	identifiers := make([]string, 0, len(decisions))
	for _, decision := range decisions {
		identifiers = append(identifiers, decision.String())
	}
	rows, err := querier.Query(ctx,
		`SELECT tied.decision_id,
		        `+fmt.Sprintf(channelTieSupersededSQL, "tied")+` AS superseded,
		        (SELECT established.label_transaction_id `+fmt.Sprintf(channelTieEstablishedFromSQL, "tied")+`
		          ORDER BY established.established_at, established.label_transaction_id
		          LIMIT 1) AS established_transaction,
		        owner.shipment_request_id, owner.document_number
		   FROM parcel_shipment.channel_selection_decision AS tied
		   LEFT JOIN LATERAL (
		        SELECT s.shipment_request_id, s.document_number
		          FROM parcel_shipment.shipment_request AS s
		         WHERE s.tenant_id = tied.tenant_id
		           AND s.declared_parcel_ids @> ARRAY[tied.parcel_ref]::text[]
		         ORDER BY s.shipment_request_id
		         LIMIT 1) AS owner ON true
		  WHERE tied.tenant_id = $1
		    AND tied.decision_id = ANY($2)
		    AND tied.parcel_ref IS NOT NULL
		  ORDER BY tied.decision_id`,
		tenant.String(), identifiers,
	)
	if err != nil {
		return nil, fmt.Errorf("list channel tie follow-ups: %w", err)
	}
	defer rows.Close()
	var followUps []ports.ChannelTieFollowUp
	for rows.Next() {
		var decision string
		var superseded bool
		var transaction, request, documentNumber sql.NullString
		if err := rows.Scan(&decision, &superseded, &transaction, &request, &documentNumber); err != nil {
			return nil, fmt.Errorf("list channel tie follow-ups: %w", err)
		}
		followUp := ports.ChannelTieFollowUp{Superseded: superseded, ShipmentRequest: request.String, DocumentNumber: documentNumber.String}
		if followUp.Decision, err = domain.NewChannelSelectionDecisionID(decision); err != nil {
			return nil, fmt.Errorf("list channel tie follow-ups: %w", err)
		}
		if transaction.Valid {
			if followUp.Transaction, err = domain.NewLabelTransactionID(transaction.String); err != nil {
				return nil, fmt.Errorf("list channel tie follow-ups: %w", err)
			}
			followUp.Established = true
		}
		followUps = append(followUps, followUp)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list channel tie follow-ups: %w", err)
	}
	return followUps, nil
}
