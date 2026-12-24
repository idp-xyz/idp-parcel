package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	pspartycommercial "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// ShipmentRequestViews 实现 ports.ShipmentRequestViews：委托查阅的只读面。
//
// 它与 ShipmentRequests 分立而不是再挂两个方法：仓储走聚合重建，一行过不了重建门的坏快照读不回，
// 而查阅必须把每一行如实交代。本读面直读投影列与快照文档，不经 RehydrateShipmentRequest——
// 读的是「登记过什么」，不是「聚合此刻能不能重建」。
//
// 可见性过滤在 SQL 键上（CONTEXT「授权查询作用域」）：租户与客户账户集合进 WHERE，
// 读口因此答不出作用域外的行；否定结果不区分「不存在」与「作用域外」（`统一不可见
// 结果`），两者都是零行命中。
type ShipmentRequestViews struct {
	db *bentopg.DB
}

func NewShipmentRequestViews(db *bentopg.DB) (*ShipmentRequestViews, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel shipment postgres: db is nil")
	}
	return &ShipmentRequestViews{db: db}, nil
}

var _ ports.ShipmentRequestViews = (*ShipmentRequestViews)(nil)

// shipmentRequestKeyword 是委托查阅与各委托队列共用的 q 落列：委托号、单据号（运单号）、来源请求键、名下各件包裹号，以及这些
// 包裹上登过的外部号（客户包裹号、渠道包裹号、平台箱标）——做字面包含。单据号与外部号可空，空的那一格不命中。换过渠道、已作废的旧号
// 照样找得到：客户手里拿的常是旧号。共用这一份，操作者在哪一页搜同一个号都命中同样的行。表不带别名，子查询里外层的列要写表名。
var shipmentRequestKeyword = []string{
	"shipment_request_id", "document_number", "source_request_key",
	"array_to_string(declared_parcel_ids, ' ')",
	`(SELECT string_agg(relation.identifier_number, ' ')
	    FROM parcel_shipment.external_identifier_relation AS relation
	   WHERE relation.tenant_id = shipment_request.tenant_id
	     AND relation.object_kind = 'PARCEL'
	     AND relation.object_ref = ANY(shipment_request.declared_parcel_ids))`,
}

// shipmentRequestViewPages 把 ports.ShipmentRequestViewPages 落到列上。state 落在存代码的 state 列。
var shipmentRequestViewPages = ports.ShipmentRequestViewPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"submittedAt": "submitted_at", "shipmentRequestId": "shipment_request_id"},
	Identity: []string{"shipment_request_id"},
	Filters: map[string]string{
		"state": "state", "customerAccountId": "customer_account_id", "hasCancelledParcel": hasCancelledParcel,
		"waitingOn": waitingOn,
	},
	Codes: map[string]func(string) (int64, error){
		"state":     cataloguepage.Code[domain.ShipmentRequestState],
		"waitingOn": cataloguepage.Code[domain.ResumePath],
	},
	Keyword: shipmentRequestKeyword,
})

// waitingOn 与 attachWaiting 同一口径：只有`已提交`的委托在等人，复核已录完成的不算在等复核人。写成 CASE 是为了只在等复核的那几行
// 上打开快照。
var waitingOn = fmt.Sprintf(`(CASE WHEN state <> %d THEN %[2]d
	WHEN task_waiting_on = %[3]d AND snapshot #> '{acceptanceTask,reviewCompletion}' IS NOT NULL THEN %[2]d
	ELSE task_waiting_on END)`,
	domain.ShipmentRequestSubmitted, domain.ResumePathInvalid, domain.ResumeByManualReview)

// hasCancelledParcel 与 attachCompletions 数取消同一口径：只看已接受的委托，有效取消、且这件没有当前终局。表不带别名，子查询
// 里的列要写表名，否则 tenant_id 会落到里层的取消或终局表上。
var hasCancelledParcel = `(shipment_request.state = ` + strconv.Itoa(int(domain.ShipmentRequestAccepted)) + ` AND EXISTS (
	SELECT 1
	  FROM unnest(shipment_request.declared_parcel_ids) AS member(parcel_id)
	 WHERE EXISTS (
	           SELECT 1
	             FROM parcel_shipment.parcel_cancellation c
	            WHERE c.tenant_id = shipment_request.tenant_id
	              AND c.parcel_id = member.parcel_id
	              AND ` + effectiveCancellation + `)
	   AND NOT EXISTS (
	           SELECT 1
	             FROM parcel_shipment.final_outcome f
	            WHERE f.tenant_id = shipment_request.tenant_id
	              AND f.parcel_id = member.parcel_id
	              AND f.is_current)))::text`

// visibleRequests 是作用域那一段固定条件：租户与可见客户账户集合进 WHERE，读面答不出作用域外的行（`统一不可见结果`）。
const visibleRequests = "tenant_id = $1 AND customer_account_id = ANY($2)"

// ListVisible 按作用域取委托概要的一页：缺省提交时刻倒序、同刻按委托标识倒序。limit 非正是调用方编程错误——静默答一页
// 会把「忘了传」变成一个没人决定过的页大小。
func (views *ShipmentRequestViews) ListVisible(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ShipmentRequestSummaryRecord], error) {
	fail := func(err error) (cataloguepage.Result[ports.ShipmentRequestSummaryRecord], error) {
		return cataloguepage.Result[ports.ShipmentRequestSummaryRecord]{}, fmt.Errorf("list shipment request views: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	where, args, _ := readScopeSQL(scope)
	plan, err := shipmentRequestViewPages.Plan(query, where, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := views.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(shipmentRequestTable), plan.Args...).Scan(&total); err != nil {
		return fail(err)
	}
	rows, err := querier.Query(ctx, plan.PageSQL(summaryColumns, shipmentRequestTable), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	records, err := collectSummaries(rows)
	if err != nil {
		return fail(err)
	}
	if err := attachStanding(ctx, querier, scope.TenantID(), records); err != nil {
		return fail(err)
	}
	page, err := cataloguepage.Finish(query, records, limit, total, summaryPosition)
	if err != nil {
		return fail(err)
	}
	return page, nil
}

const shipmentRequestTable = "parcel_shipment.shipment_request"

// summaryPosition 给出一份概要在排序维上的位置。提交时刻与委托号都是概要直接从列上读回的值（collectSummaries），与 ORDER BY
// 用的是同一份。
func summaryPosition(summary ports.ShipmentRequestSummaryRecord, sortField string) cataloguepage.Position {
	value := summary.ShipmentRequestID.String()
	if sortField == "submittedAt" {
		value = cataloguepage.FormatInstant(summary.SubmittedAt)
	}
	return cataloguepage.Position{Value: value, Identity: []string{summary.ShipmentRequestID.String()}}
}

// ListVisibleByDocumentNumber 按（作用域 + 单据号）取回概要，逐字比对、不折算大小写或空白（号由编号规则渲染，折算就是另一个号）。
// 作用域过滤同在 WHERE 上，作用域外的同号委托与没有同一个答案。
func (views *ShipmentRequestViews) ListVisibleByDocumentNumber(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	number domain.ShipmentDocumentNumber,
) ([]ports.ShipmentRequestSummaryRecord, error) {
	querier, err := views.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list shipment request views by document number: %w", err)
	}
	where, args, next := readScopeSQL(scope)
	rows, err := querier.Query(ctx,
		fmt.Sprintf(`SELECT `+summaryColumns+`
		   FROM parcel_shipment.shipment_request
		  WHERE %s
		    AND document_number = $%d
		  ORDER BY submitted_at DESC, shipment_request_id DESC`, where, next),
		append(args, number.String())...,
	)
	if err != nil {
		return nil, fmt.Errorf("list shipment request views by document number: %w", err)
	}
	records, err := collectSummaries(rows)
	if err != nil {
		return nil, fmt.Errorf("list shipment request views by document number: %w", err)
	}
	if err := attachStanding(ctx, querier, scope.TenantID(), records); err != nil {
		return nil, fmt.Errorf("list shipment request views by document number: %w", err)
	}
	return records, nil
}

// ListVisibleByIDs 按（作用域 + 一组委托标识）取回概要。作用域过滤与标识集合同在 WHERE 上：作用域外的与不存在的都是零行，
// 读口答不出缺的那一份是哪一种。重复的标识只命中一行。一组多大由接入面按渠道契约裁决；空组不发查询。
func (views *ShipmentRequestViews) ListVisibleByIDs(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	requestIDs []domain.ShipmentRequestID,
) ([]ports.ShipmentRequestSummaryRecord, error) {
	if len(requestIDs) == 0 {
		return nil, nil
	}
	ids := make([]string, len(requestIDs))
	for index, requestID := range requestIDs {
		ids[index] = requestID.String()
	}
	querier, err := views.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list shipment request views by ids: %w", err)
	}
	where, args, next := readScopeSQL(scope)
	rows, err := querier.Query(ctx,
		fmt.Sprintf(`SELECT `+summaryColumns+`
		   FROM parcel_shipment.shipment_request
		  WHERE %s
		    AND shipment_request_id = ANY($%d)
		  ORDER BY submitted_at DESC, shipment_request_id DESC`, where, next),
		append(args, ids)...,
	)
	if err != nil {
		return nil, fmt.Errorf("list shipment request views by ids: %w", err)
	}
	records, err := collectSummaries(rows)
	if err != nil {
		return nil, fmt.Errorf("list shipment request views by ids: %w", err)
	}
	if err := attachStanding(ctx, querier, scope.TenantID(), records); err != nil {
		return nil, fmt.Errorf("list shipment request views by ids: %w", err)
	}
	return records, nil
}

// attachStanding 给一页概要挂上「走到哪一步」：已接受的挂完成摘要，还没决定的挂在等谁。
func attachStanding(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	records []ports.ShipmentRequestSummaryRecord,
) error {
	if err := attachCompletions(ctx, querier, tenant, records); err != nil {
		return err
	}
	return attachWaiting(ctx, querier, tenant, records)
}

// attachWaiting 给仍停在`已提交`的委托挂上在等谁。上一次停在哪读处理尝试表（taskViewRecords），与各委托队列同一个读法。
func attachWaiting(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	records []ports.ShipmentRequestSummaryRecord,
) error {
	at := make(map[string]int, len(records))
	var ids []string
	for index, record := range records {
		if record.State == domain.ShipmentRequestSubmitted {
			at[record.ShipmentRequestID.String()] = index
			ids = append(ids, record.ShipmentRequestID.String())
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := querier.Query(ctx,
		`SELECT shipment_request_id, snapshot->'acceptanceTask'
		   FROM parcel_shipment.shipment_request
		  WHERE tenant_id = $1
		    AND shipment_request_id = ANY($2::text[])`,
		tenant.String(), ids)
	if err != nil {
		return fmt.Errorf("waiting: %w", err)
	}
	sources, err := waitingSources(rows, at, records)
	if err != nil {
		return fmt.Errorf("waiting: %w", err)
	}
	tasks, err := taskViewRecords(ctx, querier, tenant, sources)
	if err != nil {
		return fmt.Errorf("waiting: %w", err)
	}
	for position, source := range sources {
		index := at[source.request.String()]
		records[index].Waiting = waitingRecord(source.task, tasks[position], records[index].SubmittedAt)
	}
	return nil
}

// waitingRecord 由任务文档与任务视图得出在等谁、从什么时候等起。列表、单份与各委托队列都照它写，同一票在哪里看等的都是同样久。
func waitingRecord(document taskDocument, task ports.AcceptanceTaskViewRecord, submittedAt time.Time) *ports.ShipmentWaitingRecord {
	waiting := ports.ShipmentWaitingRecord{On: task.WaitingOn, Since: stalledSince(document)}
	if task.ReviewCompleted && task.WaitingOn == domain.ResumeByManualReview {
		waiting.On = domain.ResumePathInvalid
	}
	// 定了让客户补的，从定下那一刻起才等客户；之前等的是有权的人。
	if task.Disposition != nil {
		waiting.Since = task.Disposition.DisposedAt
	}
	if waiting.Since.IsZero() {
		waiting.Since = submittedAt
	}
	if task.HasAttempt {
		waiting.LastAttemptReason = task.LastAttemptReason
		waiting.LastAttemptSettlementReason = task.LastAttemptSettlementReason
	}
	return &waiting
}

// waitingSources 读完并关掉游标：任务视图要另读处理尝试表，同一个执行器上不套第二个游标。
func waitingSources(
	rows pgx.Rows,
	at map[string]int,
	records []ports.ShipmentRequestSummaryRecord,
) ([]taskViewSource, error) {
	defer rows.Close()
	var sources []taskViewSource
	for rows.Next() {
		var request string
		var raw []byte
		if err := rows.Scan(&request, &raw); err != nil {
			return nil, err
		}
		index, known := at[request]
		if !known {
			continue
		}
		var task taskDocument
		if err := json.Unmarshal(raw, &task); err != nil {
			return nil, fmt.Errorf("快照不是本适配器写下的形状：%w", err)
		}
		sources = append(sources, taskViewSource{request: records[index].ShipmentRequestID, task: task})
	}
	return sources, rows.Err()
}

// attachCompletions 给已接受的委托挂上完成摘要。成员的结果来自两处，与终局形成时的派生同一口径（application 的
// deriveCompletion）：当前有效的终局，没有终局时看有效取消。逐件读回再交领域的 DeriveShipmentCompletion 派生，本读面不另数一套。
// 不是已接受的委托不派生：取消与终局只对已接受的委托开放。
func attachCompletions(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	records []ports.ShipmentRequestSummaryRecord,
) error {
	at := make(map[string]int, len(records))
	var ids []string
	for index, record := range records {
		if record.State == domain.ShipmentRequestAccepted {
			at[record.ShipmentRequestID.String()] = index
			ids = append(ids, record.ShipmentRequestID.String())
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := querier.Query(ctx,
		`SELECT r.shipment_request_id, member.parcel_id, f.outcome_kind,
		        EXISTS (
		            SELECT 1
		              FROM parcel_shipment.parcel_cancellation c
		             WHERE c.tenant_id = r.tenant_id
		               AND c.parcel_id = member.parcel_id
		               AND `+effectiveCancellation+`)
		   FROM parcel_shipment.shipment_request r
		  CROSS JOIN LATERAL unnest(r.declared_parcel_ids) AS member(parcel_id)
		   LEFT JOIN parcel_shipment.final_outcome f
		          ON f.tenant_id = r.tenant_id
		         AND f.parcel_id = member.parcel_id
		         AND f.is_current
		  WHERE r.tenant_id = $1
		    AND r.shipment_request_id = ANY($2::text[])`,
		tenant.String(), ids)
	if err != nil {
		return fmt.Errorf("completion: %w", err)
	}
	defer rows.Close()
	members := make(map[int][]domain.MemberFinalState, len(ids))
	delivered := make(map[int]int, len(ids))
	for rows.Next() {
		var (
			request, parcel string
			outcomeKind     *string
			cancelled       bool
		)
		if err := rows.Scan(&request, &parcel, &outcomeKind, &cancelled); err != nil {
			return fmt.Errorf("completion: %w", err)
		}
		index, known := at[request]
		if !known {
			continue
		}
		member, err := domain.NewDeclaredParcelID(parcel)
		if err != nil {
			return fmt.Errorf("completion: %w", err)
		}
		// 有当前终局就按终局算；取消只在没有终局时才算数，免得一件既有终局又有取消的被数成取消。
		state := domain.MemberFinalState{Parcel: member, Finalized: outcomeKind != nil}
		if !state.Finalized && cancelled {
			state.Finalized, state.Cancelled = true, true
		}
		if outcomeKind != nil && *outcomeKind == domain.EffectiveDeliveryOutcome.String() {
			delivered[index]++
		}
		members[index] = append(members[index], state)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("completion: %w", err)
	}
	for index, states := range members {
		summary, err := domain.DeriveShipmentCompletion(states)
		if err != nil {
			return fmt.Errorf("completion of %s: %w", records[index].ShipmentRequestID, err)
		}
		records[index].Completion = summary
		records[index].HasCompletion = true
		records[index].DeliveredParcels = delivered[index]
	}
	return nil
}

// collectSummaries 把一条概要查询的结果逐行过 summaryRow.record 收齐，并关掉结果集。
func collectSummaries(rows pgx.Rows) ([]ports.ShipmentRequestSummaryRecord, error) {
	defer rows.Close()
	var records []ports.ShipmentRequestSummaryRecord
	for rows.Next() {
		var row summaryRow
		if err := rows.Scan(row.targets()...); err != nil {
			return nil, err
		}
		record, err := row.record()
		if err != nil {
			return nil, err
		}
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return records, nil
}

// FindVisibleByID 按（作用域 + 委托标识）取回查阅详情。作用域过滤与标识同在 WHERE 上，
// 零行即不可见——「不存在」与「属别的作用域」在这条 SQL 里天然同答。
func (views *ShipmentRequestViews) FindVisibleByID(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	requestID domain.ShipmentRequestID,
) (ports.ShipmentRequestDetailRecord, bool, error) {
	querier, err := views.db.ReadExecutor(ctx)
	if err != nil {
		return ports.ShipmentRequestDetailRecord{}, false, fmt.Errorf("find shipment request view: %w", err)
	}

	var row summaryRow
	var raw []byte
	var revision int64
	where, args, next := readScopeSQL(scope)
	err = querier.QueryRow(ctx,
		fmt.Sprintf(`SELECT `+summaryColumns+`,
		        snapshot, revision
		   FROM parcel_shipment.shipment_request
		  WHERE %s
		    AND shipment_request_id = $%d`, where, next),
		append(args, requestID.String())...,
	).Scan(append(row.targets(), &raw, &revision)...)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.ShipmentRequestDetailRecord{}, false, nil
	}
	if err != nil {
		return ports.ShipmentRequestDetailRecord{}, false, fmt.Errorf("find shipment request view: %w", err)
	}

	summary, err := row.record()
	if err != nil {
		return ports.ShipmentRequestDetailRecord{}, false, fmt.Errorf("find shipment request view: %w", err)
	}
	summaries := []ports.ShipmentRequestSummaryRecord{summary}
	if err := attachStanding(ctx, querier, scope.TenantID(), summaries); err != nil {
		return ports.ShipmentRequestDetailRecord{}, false, fmt.Errorf("find shipment request view: %w", err)
	}
	summary = summaries[0]
	var document requestDocument
	if err := json.Unmarshal(raw, &document); err != nil {
		return ports.ShipmentRequestDetailRecord{}, false,
			fmt.Errorf("find shipment request view: 快照不是本适配器写下的形状：%w", err)
	}
	tasks, err := taskViewRecords(ctx, querier, scope.TenantID(),
		[]taskViewSource{{request: summary.ShipmentRequestID, task: document.AcceptanceTask}})
	if err != nil {
		return ports.ShipmentRequestDetailRecord{}, false, fmt.Errorf("find shipment request view: %w", err)
	}
	detail, err := detailRecord(summary, document, tasks[0])
	if err != nil {
		return ports.ShipmentRequestDetailRecord{}, false, fmt.Errorf("find shipment request view: %w", err)
	}
	if err := attachTrackingNumbers(ctx, querier, scope.TenantID(), detail.DeclaredParcels); err != nil {
		return ports.ShipmentRequestDetailRecord{}, false, fmt.Errorf("find shipment request view: %w", err)
	}
	if summary.State == domain.ShipmentRequestAccepted {
		if err := attachParcelCancellations(ctx, querier, scope.TenantID(), detail.DeclaredParcels); err != nil {
			return ports.ShipmentRequestDetailRecord{}, false, fmt.Errorf("find shipment request view: %w", err)
		}
		if err := attachParcelDispositions(ctx, querier, scope.TenantID(), detail.DeclaredParcels); err != nil {
			return ports.ShipmentRequestDetailRecord{}, false, fmt.Errorf("find shipment request view: %w", err)
		}
		request, err := rehydratedRequest(raw, revision, row.state, row.documentNumbering)
		if err != nil {
			return ports.ShipmentRequestDetailRecord{}, false, fmt.Errorf("find shipment request view: %w", err)
		}
		if err := attachAcceptedReferences(ctx, querier, scope.TenantID(), request, &detail); err != nil {
			return ports.ShipmentRequestDetailRecord{}, false, fmt.Errorf("find shipment request view: %w", err)
		}
	}
	if detail.OnBehalf, err = loadOnBehalfRecords(ctx, querier, scope.TenantID(), detail.ShipmentRequestID); err != nil {
		return ports.ShipmentRequestDetailRecord{}, false, fmt.Errorf("find shipment request view: %w", err)
	}
	// 财务控制结论按当前提交版本取，用的是 LoadRecordedJudgments 那一个 loadFinancialControl（ADR-0379 决定三）：复核详情与
	// 委托详情读同一张表同一条 SQL，另写一条迟早一边取最近、一边取最早。作用域已在上面的 WHERE 上过了，这里按租户与委托取。
	detail.FinancialControl, err = loadFinancialControl(ctx, querier, scope.TenantID(), detail.ShipmentRequestID, detail.SubmissionVersionID)
	if err != nil {
		return ports.ShipmentRequestDetailRecord{}, false, fmt.Errorf("find shipment request view: %w", err)
	}
	return detail, true, nil
}

// attachAcceptedReferences 给已接受委托的详情带上回指、商业范围与收件地点三格引用。回指与收件地点走聚合自己的答法，与按包裹的
// 两个读口（LoadCommercialResolutionReference、LoadDeliveryPlaceReference）同一条路，不在这里另读快照；两问都按委托答，问接受
// 基线里的哪一件都一样，取第一件答得出的。商业范围读客户账户的解析键里这票委托接受时用的那一版：那份闭包按它解析，账户
// 后来登的新版不改它。
func attachAcceptedReferences(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	request domain.ShipmentRequest,
	detail *ports.ShipmentRequestDetailRecord,
) error {
	for _, parcel := range detail.DeclaredParcels {
		resolution, present, err := request.CommercialResolutionReferenceFor(parcel.Parcel)
		if err != nil {
			return err
		}
		if !present {
			continue
		}
		detail.CommercialResolution = resolution.String()
		place, err := request.DeliveryPlaceReferenceFor(parcel.Parcel)
		if err != nil {
			return err
		}
		if reference, referenced := place.Reference(); referenced {
			detail.DeliveryPlace = reference.String()
		}
		break
	}
	asOf := pspartycommercial.ResolutionKeyAsOfShipment(request)
	if asOf.SubmittedAt.IsZero() {
		return nil
	}
	key, found, err := findResolutionKey(ctx, querier, tenant.String(), detail.CustomerAccountID.String(), asOf)
	if err != nil || !found {
		return err
	}
	detail.CommercialScope = key.Scope
	return nil
}

// attachParcelCancellations 给已取消的各件标上取消时刻。「已取消」与完成摘要同一口径（attachCompletions）：有有效取消、且
// 没有当前终局——一件既有终局又有取消的按终局算，不标成取消。一件上有几份有效取消时取最早的那一份。只对已接受的委托调：
// 取消只对已接受的委托开放。
func attachParcelCancellations(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	parcels []ports.DeclaredParcelViewRecord,
) error {
	if len(parcels) == 0 {
		return nil
	}
	refs := make([]string, len(parcels))
	at := make(map[string]int, len(parcels))
	for index, parcel := range parcels {
		refs[index] = parcel.Parcel.String()
		at[refs[index]] = index
	}
	rows, err := querier.Query(ctx,
		`SELECT c.parcel_id, min(c.decided_at)
		   FROM parcel_shipment.parcel_cancellation c
		  WHERE c.tenant_id = $1
		    AND c.parcel_id = ANY($2::text[])
		    AND `+effectiveCancellation+`
		    AND NOT EXISTS (
		        SELECT 1
		          FROM parcel_shipment.final_outcome f
		         WHERE f.tenant_id = c.tenant_id
		           AND f.parcel_id = c.parcel_id
		           AND f.is_current)
		  GROUP BY c.parcel_id`,
		tenant.String(), refs)
	if err != nil {
		return fmt.Errorf("parcel cancellations: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var parcel string
		var decidedAt time.Time
		if err := rows.Scan(&parcel, &decidedAt); err != nil {
			return fmt.Errorf("parcel cancellations: %w", err)
		}
		if index, known := at[parcel]; known {
			parcels[index].Cancelled = true
			parcels[index].CancelledAt = decidedAt
		}
	}
	return rows.Err()
}

// attachParcelDispositions 给转成待处置的各件标上客户申请停下的时刻，给有处置决定的各件标上当前那一份决定（版本最大的那一份，
// 后一份决定取代前一份）。哪些取消转成了待处置照 postIntakeRequestSource：收寄之后才申请的，与先后冲突裁定不成立的那一种都算。
// 一件上有几份时取最早的那一份：客户最先开口要停的时刻。
func attachParcelDispositions(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	parcels []ports.DeclaredParcelViewRecord,
) error {
	if len(parcels) == 0 {
		return nil
	}
	refs := make([]string, len(parcels))
	at := make(map[string]int, len(parcels))
	for index, parcel := range parcels {
		refs[index] = parcel.Parcel.String()
		at[refs[index]] = index
	}
	rows, err := querier.Query(ctx,
		`SELECT p.parcel_id,
		        (SELECT min(r.decided_at) FROM (`+postIntakeRequestSource+`) AS r WHERE r.parcel_id = p.parcel_id),
		        d.direction, d.version, d.decided_at
		   FROM unnest($2::text[]) AS p(parcel_id)
		   LEFT JOIN LATERAL (
		        SELECT direction, version, decided_at
		          FROM parcel_shipment.post_intake_disposition_decision
		         WHERE tenant_id = $1 AND parcel_id = p.parcel_id
		         ORDER BY version DESC
		         LIMIT 1) d ON true`,
		tenant.String(), refs)
	if err != nil {
		return fmt.Errorf("parcel dispositions: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var parcel string
		var stopRequestedAt, decidedAt *time.Time
		var direction *string
		var version *int
		if err := rows.Scan(&parcel, &stopRequestedAt, &direction, &version, &decidedAt); err != nil {
			return fmt.Errorf("parcel dispositions: %w", err)
		}
		index, known := at[parcel]
		if !known {
			continue
		}
		if stopRequestedAt != nil {
			parcels[index].StopRequestedAt = *stopRequestedAt
		}
		if direction == nil {
			continue
		}
		// 册上的去向认不出就是库与本构建不同步，报错而不是跳过——跳过会让一件退运中的包裹看起来照常在走。
		parsed, err := domain.ParsePostIntakeDispositionDirection(*direction)
		if err != nil {
			return fmt.Errorf("parcel dispositions: %w", err)
		}
		parcels[index].Disposition = &ports.ParcelDispositionViewRecord{Direction: parsed, Version: *version, DecidedAt: *decidedAt}
	}
	return rows.Err()
}

// loadOnBehalfRecords 读这份委托上的运单代录留痕，按记下的先后。册上的命令种类认不出就是库与本构建不同步，报错而不是
// 跳过——跳过会让一次代录看起来没有人办过。
func loadOnBehalfRecords(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	requestID domain.ShipmentRequestID,
) ([]ports.OnBehalfRecord, error) {
	rows, err := querier.Query(ctx,
		`SELECT command_kind, request_key, parcel_id, customer_account_id, recorded_by, original, recorded_at
		   FROM parcel_shipment.on_behalf_record
		  WHERE tenant_id = $1
		    AND shipment_request_id = $2
		  ORDER BY recorded_at, command_kind, parcel_id`,
		tenant.String(), requestID.String())
	if err != nil {
		return nil, fmt.Errorf("on-behalf records: %w", err)
	}
	defer rows.Close()
	var records []ports.OnBehalfRecord
	for rows.Next() {
		var kind, account string
		record := ports.OnBehalfRecord{TenantID: tenant, ShipmentRequestID: requestID}
		if err := rows.Scan(&kind, &record.RequestKey, &record.Parcel, &account, &record.RecordedBy, &record.Original, &record.RecordedAt); err != nil {
			return nil, fmt.Errorf("on-behalf records: %w", err)
		}
		var known bool
		if record.Kind, known = domain.OnBehalfCommandKindNamed(kind); !known {
			return nil, fmt.Errorf("on-behalf records: 命令种类不是本上下文的取值：%q", kind)
		}
		if record.CustomerAccount, err = domain.NewCustomerAccountID(account); err != nil {
			return nil, fmt.Errorf("on-behalf records: %w", err)
		}
		records = append(records, record)
	}
	return records, rows.Err()
}

// attachTrackingNumbers 给每件包裹挂上此刻仍适用的渠道包裹件号（界面词「跟踪号」，ADR-0374 决定六）。号在外部标识关联册里，不在
// 委托快照里：渠道随面单交易签发，与委托分开写下。已有终态（作废、被替代）的关联不算，与按号核对同一条判法。
func attachTrackingNumbers(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	parcels []ports.DeclaredParcelViewRecord,
) error {
	if len(parcels) == 0 {
		return nil
	}
	refs := make([]string, len(parcels))
	at := make(map[string]int, len(parcels))
	for index, parcel := range parcels {
		refs[index] = parcel.Parcel.String()
		at[refs[index]] = index
	}
	rows, err := querier.Query(ctx,
		`SELECT relation.object_ref, relation.identifier_number
		   FROM parcel_shipment.external_identifier_relation AS relation
		  WHERE relation.tenant_id = $1
		    AND relation.identifier_kind = $2
		    AND relation.object_kind = 'PARCEL'
		    AND relation.object_ref = ANY($3::text[])
		    AND NOT EXISTS (
		        SELECT 1
		          FROM parcel_shipment.external_identifier_relation_change AS change
		         WHERE change.tenant_id = relation.tenant_id
		           AND change.identifier_kind = relation.identifier_kind
		           AND change.allocator = relation.allocator
		           AND change.identifier_number = relation.identifier_number
		           AND change.object_ref = relation.object_ref
		           AND change.basis = relation.basis)
		  ORDER BY relation.object_ref, relation.formed_at, relation.identifier_number`,
		tenant.String(), domain.ChannelParcelNumber.String(), refs)
	if err != nil {
		return fmt.Errorf("tracking numbers: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var parcel, number string
		if err := rows.Scan(&parcel, &number); err != nil {
			return fmt.Errorf("tracking numbers: %w", err)
		}
		if index, known := at[parcel]; known {
			parcels[index].TrackingNumbers = append(parcels[index].TrackingNumbers, number)
		}
	}
	return rows.Err()
}

// readScopeSQL 把作用域折成 WHERE 的前半与参数。restricted 为假时只有租户，下一个占位从 $2 起；
// 为真时再加上客户账户集，下一个占位从 $3 起。账户集为空时 ANY 不匹配任何行：那是什么都看不见，不是全部。
func readScopeSQL(scope domain.ShipmentReadScope) (where string, args []any, next int) {
	args = []any{scope.TenantID().String()}
	accounts, restricted := scope.RestrictedAccounts()
	if !restricted {
		return "tenant_id = $1", args, 2
	}
	values := make([]string, len(accounts))
	for index, account := range accounts {
		values[index] = account.String()
	}
	return visibleRequests, append(args, values), 3
}

// summaryColumns 是委托概要的列面，查阅列表、单份与各队列共用；扫描目标由 summaryRow.targets 按同一顺序给出，两处一起改。
const summaryColumns = `customer_account_id, source, source_request_key,
		        shipment_request_id, state, submitted_at,
		        current_submission_version_id, cardinality(declared_parcel_ids),
		        document_number, document_number_absence`

// summaryRow 是各条查询共用的列面。逐字段过领域构造函数（record）：库里一行坏数据在
// 这道门上暴露，不会变成一条看起来合法的概要——与仓储读回侧同一条纪律（ADR-0028）。
type summaryRow struct {
	customerAccountID   string
	source              string
	sourceRequestKey    string
	shipmentRequestID   string
	state               uint8
	submittedAt         time.Time
	submissionVersionID string
	declaredParcelCount int
	documentNumbering   documentNumberingColumns
}

// targets 是 summaryColumns 的扫描目标，顺序与它逐列对应。
func (row *summaryRow) targets() []any {
	return []any{
		&row.customerAccountID, &row.source, &row.sourceRequestKey,
		&row.shipmentRequestID, &row.state, &row.submittedAt,
		&row.submissionVersionID, &row.declaredParcelCount,
		&row.documentNumbering.number, &row.documentNumbering.absence,
	}
}

func (row summaryRow) record() (ports.ShipmentRequestSummaryRecord, error) {
	customer, err := domain.NewCustomerAccountID(row.customerAccountID)
	if err != nil {
		return ports.ShipmentRequestSummaryRecord{}, err
	}
	source, err := domain.NewSource(row.source)
	if err != nil {
		return ports.ShipmentRequestSummaryRecord{}, err
	}
	requestKey, err := domain.NewSourceRequestKey(row.sourceRequestKey)
	if err != nil {
		return ports.ShipmentRequestSummaryRecord{}, err
	}
	requestID, err := domain.NewShipmentRequestID(row.shipmentRequestID)
	if err != nil {
		return ports.ShipmentRequestSummaryRecord{}, err
	}
	versionID, err := domain.NewSubmissionVersionID(row.submissionVersionID)
	if err != nil {
		return ports.ShipmentRequestSummaryRecord{}, err
	}
	state := domain.ShipmentRequestState(row.state)
	if state.String() == "" {
		return ports.ShipmentRequestSummaryRecord{}, fmt.Errorf("状态列不是本上下文的取值：%d", row.state)
	}
	numbering, err := row.documentNumbering.numbering()
	if err != nil {
		return ports.ShipmentRequestSummaryRecord{}, err
	}
	return ports.ShipmentRequestSummaryRecord{
		DocumentNumbering:   numbering,
		CustomerAccountID:   customer,
		Source:              source,
		SourceRequestKey:    requestKey,
		ShipmentRequestID:   requestID,
		State:               state,
		SubmissionVersionID: versionID,
		DeclaredParcelCount: row.declaredParcelCount,
		SubmittedAt:         row.submittedAt,
	}, nil
}

// detailRecord 从快照文档摊出详情。只读文档已有的字段，不另立判断；唯一派生的是在用的货物明细，交给领域的
// GoodsDetailsInEffect 判，与聚合的采用判断同一段。文档里没有的（如撤回记录明细）如实缺席，不代拟。任务视图由调用方经
// taskViewRecords 读好交进来：「上次处理」不在文档里。
func detailRecord(
	summary ports.ShipmentRequestSummaryRecord,
	document requestDocument,
	task ports.AcceptanceTaskViewRecord,
) (ports.ShipmentRequestDetailRecord, error) {
	batchID, err := domain.NewSubmissionBatchID(document.BatchID)
	if err != nil {
		return ports.ShipmentRequestDetailRecord{}, err
	}

	parcels, err := declaredParcelRecords(document.CurrentVersion)
	if err != nil {
		return ports.ShipmentRequestDetailRecord{}, err
	}
	numbers := make(map[string]string, len(document.CustomerParcelNumbers))
	for _, declaration := range document.CustomerParcelNumbers {
		numbers[declaration.Parcel] = declaration.Number
	}
	labels := make(map[string]string, len(document.PlatformBoxLabels))
	for _, label := range document.PlatformBoxLabels {
		labels[label.Parcel] = label.Number
	}
	for index := range parcels {
		parcels[index].CustomerParcelNumber = numbers[parcels[index].Parcel.String()]
		parcels[index].PlatformBoxLabel = labels[parcels[index].Parcel.String()]
	}
	submitted, err := document.CurrentVersion.Goods.goods()
	if err != nil {
		return ports.ShipmentRequestDetailRecord{}, err
	}
	versions := make([]domain.CustomerSourceDataVersion, 0, len(document.SourceDataVersions))
	for _, raw := range document.SourceDataVersions {
		version, err := raw.version()
		if err != nil {
			return ports.ShipmentRequestDetailRecord{}, err
		}
		versions = append(versions, version)
	}
	var root domain.SubmissionVersionID
	if document.Baseline != nil {
		if root, err = domain.NewSubmissionVersionID(document.Baseline.SubmissionVersion); err != nil {
			return ports.ShipmentRequestDetailRecord{}, err
		}
	}
	goods, standing := domain.GoodsDetailsInEffect(submitted, versions, root)
	shipment, err := document.PlatformShipment.declaration()
	if err != nil {
		return ports.ShipmentRequestDetailRecord{}, err
	}

	detail := ports.ShipmentRequestDetailRecord{
		ShipmentRequestSummaryRecord: summary,
		BatchID:                      batchID,
		OccurredAt:                   document.CurrentVersion.Source.OccurredAt,
		ReceivedAt:                   document.CurrentVersion.Source.ReceivedAt,
		DeclaredParcels:              parcels,
		PriorVersionCount:            len(document.PriorVersions),
		Task:                         task,
		Goods:                        goods,
		GoodsStanding:                standing,
		PlatformShipment:             shipment,
		Origin:                       addressPlaceOf(document.CurrentVersion.Elements, true),
		Destination:                  addressPlaceOf(document.CurrentVersion.Elements, false),
		RequestedServiceProduct:      document.CurrentVersion.RequestedProduct,
	}
	if document.Decision != nil {
		decisionID, err := domain.NewAcceptanceDecisionID(document.Decision.DecisionID)
		if err != nil {
			return ports.ShipmentRequestDetailRecord{}, err
		}
		detail.HasDecision = true
		detail.Decision = ports.AcceptanceDecisionViewRecord{
			DecisionID: decisionID,
			Accepted:   document.Decision.Accepted,
			DecidedAt:  document.Decision.DecidedAt,
		}
		for _, check := range document.Decision.Checks {
			if domain.CheckOutcome(check.Outcome) != domain.CheckFailed {
				continue
			}
			detail.Decision.FailedChecks = append(detail.Decision.FailedChecks, ports.FailedAcceptanceCheckView{
				Group:  domain.AcceptanceCheckGroup(check.Group),
				Parcel: check.ParcelID,
				Reason: check.Reason,
			})
		}
		if document.Decision.ActiveRejection != nil {
			detail.Decision.ActiveRejectionReason = document.Decision.ActiveRejection.Reason
		}
	}
	return detail, nil
}

func addressPlaceOf(elements *elementsDocument, sender bool) ports.AddressPlaceViewRecord {
	if elements == nil {
		return ports.AddressPlaceViewRecord{}
	}
	var place *addressElementsDocument
	if sender {
		place = elements.Sender
	} else {
		place = elements.Delivery
	}
	if place == nil {
		return ports.AddressPlaceViewRecord{}
	}
	return ports.AddressPlaceViewRecord{
		PostalCode:    place.PostalCode,
		CountryCode:   place.CountryCode,
		Region:        place.Region,
		City:          place.City,
		AddressLine:   place.AddressLine,
		ContactName:   place.ContactName,
		ContactPhone:  place.ContactPhone,
		AddressNature: place.AddressNature,
	}
}

func declaredParcelRecords(version versionDocument) ([]ports.DeclaredParcelViewRecord, error) {
	profiles := make(map[string]profileDocument, len(version.Profiles))
	for _, profile := range version.Profiles {
		profiles[profile.Parcel] = profile
	}

	records := make([]ports.DeclaredParcelViewRecord, 0, len(version.DeclaredParcelIDs))
	for _, raw := range version.DeclaredParcelIDs {
		parcel, err := domain.NewDeclaredParcelID(raw)
		if err != nil {
			return nil, err
		}
		record := ports.DeclaredParcelViewRecord{Parcel: parcel}
		if profile, declared := profiles[raw]; declared {
			record.WeightValue = profile.Weight.Value
			record.WeightUnit = profile.Weight.Unit
			if profile.Dimensions != nil {
				record.HasDimensions = true
				record.Length = profile.Dimensions.Length
				record.Width = profile.Dimensions.Width
				record.Height = profile.Dimensions.Height
				record.DimensionsUnit = profile.Dimensions.Unit
			}
		}
		records = append(records, record)
	}
	return records, nil
}

// taskViewSource 是取一份任务视图要的料：任务文档，与它在处理尝试表上的键（委托，任务所属的提交版本）。
type taskViewSource struct {
	request domain.ShipmentRequestID
	task    taskDocument
}

// lastAttemptRecord 是处理尝试表上这一版任务最近的一条。
type lastAttemptRecord struct {
	reason           string
	resumePath       domain.ResumePath
	continuation     string
	attemptedAt      time.Time
	settlementReason string
	serviceProduct   string
	estimateGapCodes []string
}

// taskViewRecords 是委托详情与各委托队列（人工复核、授权处置、受控补充）取任务视图的唯一入口：处理尝试从它实际
// 落库的那一处读（ADR-0383 决定四），这几处读面一起读、一起变。快照文档里曾有一份处理尝试列表，生产从没写过它，
// 这几处读面却从它取「上次处理」，于是一律空着。
//
// 一页委托一次读回各自最近的一条，不逐行点读；调用方须在委托那一页的游标关掉之后再调——同一个执行器上不套第二个游标。
func taskViewRecords(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	sources []taskViewSource,
) ([]ports.AcceptanceTaskViewRecord, error) {
	attempts, err := lastAttempts(ctx, querier, tenant, sources)
	if err != nil {
		return nil, err
	}
	records := make([]ports.AcceptanceTaskViewRecord, 0, len(sources))
	for _, source := range sources {
		attempt, found := attempts[source.request.String()]
		record, err := taskViewRecord(source.task, attempt, found)
		if err != nil {
			return nil, err
		}
		records = append(records, record)
	}
	return records, nil
}

// lastAttempts 按委托取当前这一版任务最近落下的那条处理尝试。
//
// 「这一版」凭版本列认；迁移 0038 之前落下的旧行没有版本，按任务建立时刻圈定——旧任务的尝试都早于新版本立起新任务的
// 那一刻。最近按发生时刻取，同一时刻再按续办引用定先后：（委托、续办引用、发生时刻）是主键，两条并列时总有一个确定的
// 答案，不随扫描顺序变。
//
// 每份委托各取一条即止（LATERAL 里两支各 LIMIT 1，走迁移 0038 的 acceptance_processing_attempt_latest）：每封售价卡的
// 「参数已登记」都给每份仍在等的委托添一条尝试，按全部尝试去重排序会随停等的轮数无界地变慢。
func lastAttempts(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	sources []taskViewSource,
) (map[string]lastAttemptRecord, error) {
	if len(sources) == 0 {
		return nil, nil
	}
	requests := make([]string, len(sources))
	versions := make([]string, len(sources))
	established := make([]time.Time, len(sources))
	for index, source := range sources {
		requests[index] = source.request.String()
		versions[index] = source.task.SubmissionVersionID
		established[index] = source.task.EstablishedAt.UTC()
	}
	rows, err := querier.Query(ctx,
		`SELECT task.shipment_request_id, latest.reason_ref, latest.resume_path, latest.continuation_ref,
		        latest.attempted_at, latest.settlement_reason, latest.service_product, latest.estimate_gap_codes
		   FROM unnest($2::text[], $3::text[], $4::timestamptz[]) AS task(shipment_request_id, submission_version, established_at)
		  CROSS JOIN LATERAL (
		        SELECT candidate.*
		          FROM ((SELECT reason_ref, resume_path, continuation_ref, attempted_at, settlement_reason, service_product, estimate_gap_codes
		                   FROM parcel_shipment.acceptance_processing_attempt
		                  WHERE tenant_id = $1
		                    AND shipment_request_id = task.shipment_request_id
		                    AND submission_version = task.submission_version
		                  ORDER BY attempted_at DESC, continuation_ref DESC
		                  LIMIT 1)
		                UNION ALL
		                (SELECT reason_ref, resume_path, continuation_ref, attempted_at, settlement_reason, service_product, estimate_gap_codes
		                   FROM parcel_shipment.acceptance_processing_attempt
		                  WHERE tenant_id = $1
		                    AND shipment_request_id = task.shipment_request_id
		                    AND submission_version IS NULL
		                    AND attempted_at >= task.established_at
		                  ORDER BY attempted_at DESC, continuation_ref DESC
		                  LIMIT 1)) AS candidate
		         ORDER BY candidate.attempted_at DESC, candidate.continuation_ref DESC
		         LIMIT 1
		  ) AS latest`,
		tenant.String(), requests, versions, established)
	if err != nil {
		return nil, fmt.Errorf("last processing attempts: %w", err)
	}
	defer rows.Close()
	attempts := make(map[string]lastAttemptRecord, len(sources))
	for rows.Next() {
		var (
			request, path             string
			attempt                   lastAttemptRecord
			settlementReason, product *string
		)
		if err := rows.Scan(&request, &attempt.reason, &path, &attempt.continuation,
			&attempt.attemptedAt, &settlementReason, &product, &attempt.estimateGapCodes); err != nil {
			return nil, fmt.Errorf("last processing attempts: %w", err)
		}
		if attempt.resumePath, err = resumePathNamed(path); err != nil {
			return nil, fmt.Errorf("last processing attempts: %w", err)
		}
		if settlementReason != nil {
			attempt.settlementReason = *settlementReason
		}
		if product != nil {
			attempt.serviceProduct = *product
		}
		attempts[request] = attempt
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("last processing attempts: %w", err)
	}
	return attempts, nil
}

// resumePathNamed 把库里的续办方原词认回领域取值。表上的 CHECK 已把它圈在封闭集里，认不出就是库与本构建不同步，
// 报错而不是读成缺席——缺席会让一条等运营登记的尝试看起来不等任何人。
func resumePathNamed(name string) (domain.ResumePath, error) {
	for path := domain.ResumePath(1); path.String() != ""; path++ {
		if path.String() == name {
			return path, nil
		}
	}
	return domain.ResumePathInvalid, fmt.Errorf("处理尝试的续办方不是本上下文的取值：%q", name)
}

func taskViewRecord(document taskDocument, attempt lastAttemptRecord, attempted bool) (ports.AcceptanceTaskViewRecord, error) {
	state := domain.AcceptanceTaskState(document.State)
	if state.String() == "" {
		return ports.AcceptanceTaskViewRecord{}, fmt.Errorf("任务状态不是本上下文的取值：%d", document.State)
	}
	record := ports.AcceptanceTaskViewRecord{State: state}
	if attempted {
		record.HasAttempt = true
		record.LastAttemptReason = attempt.reason
		record.LastAttemptResumePath = attempt.resumePath
		record.LastAttemptContinuation = attempt.continuation
		record.LastAttemptedAt = attempt.attemptedAt
		record.LastAttemptSettlementReason = attempt.settlementReason
		record.LastAttemptServiceProduct = attempt.serviceProduct
		record.LastAttemptEstimateGapCodes = attempt.estimateGapCodes
	}
	// 等待态值域在读面也查一道（判据同重建侧）：越界值不校会被读成缺席——「这任务
	// 不等任何人」——而不是被拒成一行坏数据。零值即缺席，照实留零。
	if document.WaitingOn != 0 {
		waiting := domain.ResumePath(document.WaitingOn)
		if waiting.String() == "" {
			return ports.AcceptanceTaskViewRecord{}, fmt.Errorf("任务等待态不是本上下文的取值：%d", document.WaitingOn)
		}
		record.WaitingOn = waiting
	}
	for _, gap := range document.SupplementGaps {
		group := domain.AcceptanceCheckGroup(gap.Group)
		if group.String() == "" {
			return ports.AcceptanceTaskViewRecord{}, fmt.Errorf("补充缺口的判组不是本上下文的取值：%d", gap.Group)
		}
		record.SupplementGaps = append(record.SupplementGaps, ports.SupplementGapViewRecord{Group: group, Parcel: gap.Parcel, Reason: gap.Reason})
	}
	if document.ReviewCompletion != nil {
		record.ReviewCompleted = true
		record.ReviewAuthority = document.ReviewCompletion.Authority
		record.ReviewReviewer = document.ReviewCompletion.Reviewer
		record.ReviewEvidence = document.ReviewCompletion.Evidence
		record.ReviewCompletedAt = document.ReviewCompletion.CompletedAt
	}
	if disposition := document.AuthorizedDisposition; disposition != nil {
		record.Disposition = &ports.TaskDispositionViewRecord{
			Choice:     disposition.Choice,
			Disposer:   disposition.Disposer,
			Reason:     disposition.Reason,
			DisposedAt: disposition.DisposedAt,
		}
	}
	return record, nil
}
