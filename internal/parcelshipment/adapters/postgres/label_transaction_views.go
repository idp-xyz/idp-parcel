package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// LabelTransactionViews 实现 ports.LabelTransactionViews：面单交易查阅的只读面。
//
// 它与 LabelTransactions 分立，理由同委托那一对：仓储走聚合重建，读面读的是「登记过什么」。
// 本读面直读状态列与快照文档，不经 RehydrateLabelTransaction——一行因为某个字段坏了而重建
// 不出来时，查阅仍应如实交代这笔交易存在，而不是让整页消失。
//
// 客户账户不是交易的维度（ADR-0084 决定七）：覆盖包裹可以跨委托，把一笔跨客户的交易归给其中一个客户是错的。所以按客户
// 可见范围收窄时按件切（ADR-0385）：一笔交易里有看得见的件才列出来，列出来的只有看得见的那些件。租户维照 ADR-0003 的
// 隔离边界照常在。
type LabelTransactionViews struct {
	db *bentopg.DB
}

func NewLabelTransactionViews(db *bentopg.DB) (*LabelTransactionViews, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel shipment postgres: db is nil")
	}
	return &LabelTransactionViews{db: db}, nil
}

var _ ports.LabelTransactionViews = (*LabelTransactionViews)(nil)

// labelTransactionPages 把 ports.LabelTransactionPages 落到列上。transactionResult 落在存代码的 state 列；q 在交易标识、
// 快照里的渠道账户、覆盖包裹、渠道签发的包裹级标识（管理台叫面单号）与包裹所在各票的单据号、委托号、来源请求键（管理台叫客户
// 单号）上做字面包含。成列的几格都只拼元素、以单元分隔符（chr(31)）隔开：数组的 JSON 文本形里还有引号与逗号，检索它们会命中
// 每一笔交易，那不是对号码的字面包含。parcelResults 在渠道答复之前整键缺席，jsonb_array_elements 对缺席的键得零行，那一格
// 不命中。
//
// 作用域按客户账户收窄时用 customerLabelTransactionPages：凡是逐件看的几格只看得见的件算数。一笔交易可以跨客户，不收的话，
// 拿别家的号来搜，靠答不答得出这一笔就能试出那个号在不在。
var (
	labelTransactionPages         = bindLabelTransactionPages("")
	customerLabelTransactionPages = bindLabelTransactionPages(" AND " + parcelExpressionOfVisibleCustomer("$1", "covered.parcel", "$2"))
)

// bindLabelTransactionPages 按 visible 绑定：它是并在每一格逐件条件后面的一段，件写作 covered.parcel，空串即不收窄。
func bindLabelTransactionPages(visible string) *cataloguepage.Binding {
	// 包裹所在委托那一格逐件去探，不拿覆盖包裹整组去与委托的包裹求交：那个写法用不上 declared_parcel_ids 的索引，几万笔交易时
	// 一次检索要几十秒。
	const covered = "jsonb_array_elements_text(label_transaction.snapshot -> 'coveredParcels') AS covered(parcel)"
	return ports.LabelTransactionPages.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"establishedAt": "established_at", "transactionId": "label_transaction_id"},
		Identity: []string{"label_transaction_id"},
		Filters: map[string]string{
			"transactionResult": "state",
			"channelAccount":    "snapshot->>'channelAccount'",
			"manifestable": `(EXISTS (
		       SELECT 1
		         FROM ` + covered + `
		        WHERE ` + labelManifestableSQL("label_transaction", "covered.parcel") + visible + `))::text`,
		},
		Codes: map[string]func(string) (int64, error){"transactionResult": cataloguepage.Code[domain.LabelTransactionState]},
		Keyword: []string{
			"label_transaction_id",
			"snapshot->>'channelAccount'",
			"(SELECT string_agg(covered.parcel, chr(31)) FROM " + covered + " WHERE true" + visible + ")",
			`(SELECT string_agg(covered.identifier, chr(31))
		       FROM (SELECT result->>'parcel' AS parcel, result->>'identifier' AS identifier
		               FROM jsonb_array_elements(label_transaction.snapshot->'parcelResults') AS result) AS covered
		      WHERE true` + visible + ")",
			`(SELECT string_agg(concat_ws(chr(31), s.document_number, s.shipment_request_id, s.source_request_key), chr(31))
		       FROM ` + covered + `
		       JOIN parcel_shipment.shipment_request s
		         ON s.tenant_id = label_transaction.tenant_id
		        AND s.state = ` + strconv.Itoa(int(domain.ShipmentRequestAccepted)) + `
		        AND s.declared_parcel_ids @> ARRAY[covered.parcel]
		      WHERE true` + visible + ")",
		},
	})
}

// scannedLabelTransaction 是取页读回的一行。establishedAt 取自列而不是快照：游标位置要与 ORDER BY 用的是同一个值，
// 快照里那份带纳秒、列只到微秒（cataloguepage.Finish 头注）。
type scannedLabelTransaction struct {
	id            string
	state         domain.LabelTransactionState
	establishedAt time.Time
	document      labelTransactionDocument
}

// labelTransactionOfVisibleCustomer 是按客户可见范围收窄的那一条：覆盖包裹里至少有一件落在看得见的客户账户上。
var labelTransactionOfVisibleCustomer = `EXISTS (
		       SELECT 1
		         FROM jsonb_array_elements_text(snapshot -> 'coveredParcels') AS covered(parcel)
		        WHERE ` + parcelExpressionOfVisibleCustomer("$1", "covered.parcel", "$2") + `)`

// ListLabelTransactions 按读作用域上列面单交易，按查询的筛选、q 与排序取游标之后的一页；缺省是建立时刻倒序、同刻按交易标识倒序。
// 作用域按客户账户收窄时，只列有看得见的件的交易，每笔只带看得见的件。继续尝试判断只对本页的交易现算。limit 非正是调用方
// 编程错误，判据同 ListVisible。
func (views *LabelTransactionViews) ListLabelTransactions(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.LabelTransactionRecord], error) {
	fail := func(err error) (cataloguepage.Result[ports.LabelTransactionRecord], error) {
		return cataloguepage.Result[ports.LabelTransactionRecord]{}, fmt.Errorf("list label transactions: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	tenant := scope.TenantID()
	base, args := customerScopedQueue(scope, "tenant_id = $1", labelTransactionOfVisibleCustomer)
	pages := labelTransactionPages
	if _, restricted := visibleAccountValues(scope); restricted {
		pages = customerLabelTransactionPages
	}
	plan, err := pages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := views.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}

	const source = "parcel_shipment.label_transaction"
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(source), plan.Args...).Scan(&total); err != nil {
		return fail(err)
	}
	rows, err := querier.Query(ctx, plan.PageSQL("label_transaction_id, state, established_at, snapshot", source), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	var fetched []scannedLabelTransaction
	for rows.Next() {
		var row scannedLabelTransaction
		var state uint8
		var raw []byte
		if err := rows.Scan(&row.id, &state, &row.establishedAt, &raw); err != nil {
			return fail(err)
		}
		if err := json.Unmarshal(raw, &row.document); err != nil {
			return fail(fmt.Errorf("快照不是本适配器写下的形状：%w", err))
		}
		row.state = domain.LabelTransactionState(state)
		fetched = append(fetched, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	rows.Close()

	page, err := cataloguepage.Finish(query, fetched, limit, total, labelTransactionPosition)
	if err != nil {
		return fail(err)
	}

	covered := make([]string, 0)
	listed := make([]string, 0, len(page.Rows))
	for _, transaction := range page.Rows {
		covered = append(covered, transaction.document.CoveredParcels...)
		listed = append(listed, transaction.id)
	}
	if accounts, restricted := visibleAccountValues(scope); restricted {
		visible, err := visibleParcelsAmong(ctx, querier, tenant, covered, accounts)
		if err != nil {
			return fail(err)
		}
		covered = covered[:0]
		for index := range page.Rows {
			page.Rows[index].document = page.Rows[index].document.seenBy(visible)
			covered = append(covered, page.Rows[index].document.CoveredParcels...)
		}
	}
	judgments, err := views.continuedAttemptJudgments(ctx, tenant, covered)
	if err != nil {
		return fail(err)
	}
	manual, err := views.manualEntries(ctx, tenant, listed)
	if err != nil {
		return fail(err)
	}

	parcelIDs := make([]domain.DeclaredParcelID, 0, len(covered))
	for _, raw := range covered {
		parcel, err := domain.NewDeclaredParcelID(raw)
		if err != nil {
			return fail(err)
		}
		parcelIDs = append(parcelIDs, parcel)
	}
	shipments, err := shipmentsOfParcels(ctx, querier, tenant, parcelIDs)
	if err != nil {
		return fail(err)
	}
	manifests, err := manifestStandings(ctx, querier, tenant, listed)
	if err != nil {
		return fail(err)
	}

	records := make([]ports.LabelTransactionRecord, 0, len(page.Rows))
	for _, transaction := range page.Rows {
		record, err := transaction.document.viewRecord(transaction.id, transaction.state, judgments)
		if err != nil {
			return fail(err)
		}
		for index := range record.Parcels {
			row := &record.Parcels[index]
			row.Shipment, row.HasShipment = shipments[row.Parcel]
			standing := manifests[labelOnTransaction{transaction.id, row.Parcel.String()}]
			row.Manifest, row.Manifestable = standing.manifest, standing.free
		}
		for _, entry := range manual[transaction.id] {
			entry.Tenant, entry.Transaction = tenant, record.TransactionID
			record.ManualEntries = append(record.ManualEntries, entry)
		}
		records = append(records, record)
	}
	return cataloguepage.Result[ports.LabelTransactionRecord]{Rows: records, Next: page.Next, Total: page.Total}, nil
}

// labelOnTransaction 指名一笔交易上的一件。
type labelOnTransaction struct{ transaction, parcel string }

// manifestStanding 是一张面单与交接清单的关系：列在哪张没被拒绝的清单上，还能不能列。
type manifestStanding struct {
	manifest string
	free     bool
}

// manifestStandings 给本页各笔交易的每一件答它与交接清单的关系。
func manifestStandings(ctx context.Context, querier bentopg.Querier, tenant domain.TenantID, transactions []string) (map[labelOnTransaction]manifestStanding, error) {
	standings := map[labelOnTransaction]manifestStanding{}
	if len(transactions) == 0 {
		return standings, nil
	}
	rows, err := querier.Query(ctx,
		`SELECT t.label_transaction_id, covered.parcel,
		        coalesce((SELECT entry.manifest_id
		                    FROM parcel_shipment.label_manifest_entry entry
		                    JOIN parcel_shipment.label_manifest manifest
		                      ON manifest.tenant_id = entry.tenant_id AND manifest.manifest_id = entry.manifest_id
		                   WHERE entry.tenant_id = t.tenant_id
		                     AND entry.transaction_id = t.label_transaction_id
		                     AND entry.parcel = covered.parcel
		                     AND manifest.state <> '`+domain.LabelManifestRejected.String()+`'
		                   ORDER BY manifest.established_at DESC
		                   LIMIT 1), ''),
		        `+labelManifestableSQL("t", "covered.parcel")+`
		   FROM parcel_shipment.label_transaction t
		  CROSS JOIN LATERAL jsonb_array_elements_text(t.snapshot -> 'coveredParcels') AS covered(parcel)
		  WHERE t.tenant_id = $1 AND t.label_transaction_id = ANY($2::text[])`,
		tenant.String(), transactions)
	if err != nil {
		return nil, fmt.Errorf("manifest standings: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var at labelOnTransaction
		var standing manifestStanding
		if err := rows.Scan(&at.transaction, &at.parcel, &standing.manifest, &standing.free); err != nil {
			return nil, fmt.Errorf("manifest standings: %w", err)
		}
		standings[at] = standing
	}
	return standings, rows.Err()
}

func labelTransactionPosition(row scannedLabelTransaction, sortField string) cataloguepage.Position {
	value := row.id
	if sortField == "establishedAt" {
		value = cataloguepage.FormatInstant(row.establishedAt)
	}
	return cataloguepage.Position{Value: value, Identity: []string{row.id}}
}

// seenBy 只留读的人看得见的件。覆盖包裹收到看得见的那些——逐件结果与后续动作由 viewRecord 按件取，不用另筛；载荷记录只留
// 盖着的件全都看得见的，没点名包裹的那条盖着整笔，整笔没看全就不留。
func (document labelTransactionDocument) seenBy(visible map[string]bool) labelTransactionDocument {
	whole := true
	covered := make([]string, 0, len(document.CoveredParcels))
	for _, parcel := range document.CoveredParcels {
		if visible[parcel] {
			covered = append(covered, parcel)
		} else {
			whole = false
		}
	}
	if whole {
		return document
	}
	documents := make([]labelDocumentDoc, 0, len(document.LabelDocuments))
	for _, attached := range document.LabelDocuments {
		seen := len(attached.Parcels) > 0
		for _, parcel := range attached.Parcels {
			seen = seen && visible[parcel]
		}
		if seen {
			documents = append(documents, attached)
		}
	}
	document.CoveredParcels, document.LabelDocuments = covered, documents
	return document
}

// viewRecord 把快照摊成查阅记录，逐件覆盖包裹一行。
//
// 定案由 domain.LabelTransactionState.IsChannelResult 派生，不在这里重写一份「是不是那三格」
// ——那条规则的唯一来源是领域包（ADR-0084 决定四）。
func (document labelTransactionDocument) viewRecord(
	transactionID string,
	state domain.LabelTransactionState,
	judgments continuedAttemptJudgments,
) (ports.LabelTransactionRecord, error) {
	id, err := domain.NewLabelTransactionID(transactionID)
	if err != nil {
		return ports.LabelTransactionRecord{}, err
	}
	record := ports.LabelTransactionRecord{
		TransactionID:          id,
		State:                  state,
		Finalized:              state.IsChannelResult(),
		ChannelAccount:         document.ChannelAccount,
		AccountHolder:          document.AccountHolder,
		ServiceProvider:        document.ServiceProvider,
		SettlementCounterparty: document.SettlementCounterparty,
		Contract:               document.Contract,
		Rate:                   document.Rate,
		ResponsibilityBasis:    document.ResponsibilityBasis,
		EstablishedAt:          document.EstablishedAt,
		SubmittedAt:            document.SubmittedAt,
		ResultObservedAt:       document.ResultObservedAt,
	}
	if document.PriorLink != nil {
		record.PriorTransactionID = document.PriorLink.PriorTransactionID
		record.PriorLinkKind = domain.LabelTransactionLinkKind(document.PriorLink.Kind)
	}

	results := make(map[string]labelTransactionParcelResultDoc, len(document.ParcelResults))
	for _, result := range document.ParcelResults {
		results[result.Parcel] = result
	}
	for _, raw := range document.CoveredParcels {
		parcel, err := domain.NewDeclaredParcelID(raw)
		if err != nil {
			return ports.LabelTransactionRecord{}, err
		}
		judgment, err := judgments.judge(parcel)
		if err != nil {
			return ports.LabelTransactionRecord{}, err
		}
		row := ports.LabelTransactionParcelRow{
			Parcel:                  parcel,
			FollowUpKinds:           document.followUpKindsFor(raw),
			ContinuedAttemptOpen:    judgment.open,
			ContinuedAttemptDecided: judgment.decided,
		}
		if result, present := results[raw]; present {
			row.HasResult = true
			row.Accepted = result.Accepted
			row.Identifier = result.Identifier
			row.Reason = result.Reason
		}
		record.Parcels = append(record.Parcels, row)
	}

	for _, raw := range document.LabelDocuments {
		row := ports.LabelTransactionDocumentRow{
			Role:        raw.Role,
			Format:      raw.Format,
			Granularity: domain.LabelDocumentGranularity(raw.Granularity),
			Digest:      raw.Digest,
			// 本体在不在按定位符派生，与聚合上 BodyStored 同一条规则；读面不另存一格。
			BodyStored: raw.Locator != "",
			ObservedAt: raw.ObservedAt,
		}
		for _, rawParcel := range raw.Parcels {
			parcel, err := domain.NewDeclaredParcelID(rawParcel)
			if err != nil {
				return ports.LabelTransactionRecord{}, err
			}
			row.CoveredParcels = append(row.CoveredParcels, parcel)
		}
		record.Documents = append(record.Documents, row)
	}
	return record, nil
}

// followUpKindsFor 收集作用到某件包裹的后续动作种类，按追加顺序。整笔范围的动作作用于每一
// 件覆盖包裹，因此也计入——CONTEXT 说它们「针对明确交易范围或包裹范围形成」，整笔就是把
// 范围划到了全部覆盖包裹上。
func (document labelTransactionDocument) followUpKindsFor(parcel string) []domain.FollowUpActionKind {
	var kinds []domain.FollowUpActionKind
	for _, action := range document.FollowUpActions {
		if len(action.Parcels) == 0 || containsParcel(action.Parcels, parcel) {
			kinds = append(kinds, domain.FollowUpActionKind(action.Kind))
		}
	}
	return kinds
}

func containsParcel(parcels []string, parcel string) bool {
	for _, candidate := range parcels {
		if candidate == parcel {
			return true
		}
	}
	return false
}

// continuedAttemptJudgments 是一批包裹的继续尝试判断输入：各自的决定登记册（没开过册的按空册）
// 与「当前有效终局在不在」。判断本身不在这里算——它只能由聚合的 Judge 现算（CONTEXT「只由有效的
// 关闭、重开决定及当前有效终局结果派生」），读面绕过重建门自己看快照就是把那条规则抄第二份。
type continuedAttemptJudgments struct {
	tenant    domain.TenantID
	registers map[string]domain.ContinuedAttemptRegister
	finals    map[string]bool
}

type continuedAttemptJudgment struct {
	open    bool
	decided bool
}

// judge 对一件包裹现算。没开过册的包裹按一本空册判：空册与非空册同样合法（登记册没有生命周期
// 状态），空册上 Judge 的答案只取决于当前有效终局在不在——这正是登记册落地前那句「恒答开放」
// 的规则本体，现在它拿的是真输入。
//
// 开不出空册（租户或包裹不成立）时报错而不是答一个零值：零值读出来是「受控关闭、无人决定」，
// 一格看着合法的答案会把一行坏数据藏起来。
func (judgments continuedAttemptJudgments) judge(parcel domain.DeclaredParcelID) (continuedAttemptJudgment, error) {
	register, opened := judgments.registers[parcel.String()]
	if !opened {
		empty, err := domain.OpenContinuedAttemptRegister(judgments.tenant, parcel)
		if err != nil {
			return continuedAttemptJudgment{}, fmt.Errorf("continued attempt judgment for %s: %w", parcel, err)
		}
		register = empty
	}
	return continuedAttemptJudgment{
		open:    register.Judge(judgments.finals[parcel.String()]) == domain.ContinuedAttemptOpen,
		decided: register.HasAnyDecision(),
	}, nil
}

// continuedAttemptJudgments 一次取回一批包裹的登记册与当前有效终局在不在。两张表都按（租户 +
// 包裹）取，租户维照 ADR-0003 的隔离边界；终局只看 is_current 那一行——当前有效终局属本上下文的
// ParcelFinalOutcome，读面只问它在不在，不把它抄进登记册（票 label-channel/10 接手点那条告诫）。
func (views *LabelTransactionViews) continuedAttemptJudgments(
	ctx context.Context,
	tenant domain.TenantID,
	parcels []string,
) (continuedAttemptJudgments, error) {
	judgments := continuedAttemptJudgments{
		tenant:    tenant,
		registers: map[string]domain.ContinuedAttemptRegister{},
		finals:    map[string]bool{},
	}
	if len(parcels) == 0 {
		return judgments, nil
	}
	querier, err := views.db.ReadExecutor(ctx)
	if err != nil {
		return judgments, err
	}

	registerRows, err := querier.Query(ctx,
		`SELECT parcel_id, revision, snapshot
		   FROM parcel_shipment.continued_attempt_register
		  WHERE tenant_id = $1 AND parcel_id = ANY($2)`,
		tenant.String(), parcels)
	if err != nil {
		return judgments, fmt.Errorf("continued attempt registers: %w", err)
	}
	defer registerRows.Close()
	for registerRows.Next() {
		var parcel string
		var revision int64
		var raw []byte
		if err := registerRows.Scan(&parcel, &revision, &raw); err != nil {
			return judgments, fmt.Errorf("continued attempt registers: %w", err)
		}
		parcelID, err := domain.NewDeclaredParcelID(parcel)
		if err != nil {
			return judgments, fmt.Errorf("continued attempt registers: %w", err)
		}
		register, err := rehydrateContinuedAttemptRegister(revision, tenant, parcelID, raw)
		if err != nil {
			return judgments, fmt.Errorf("continued attempt registers: %w", err)
		}
		judgments.registers[parcel] = register
	}
	if err := registerRows.Err(); err != nil {
		return judgments, fmt.Errorf("continued attempt registers: %w", err)
	}

	finalRows, err := querier.Query(ctx,
		`SELECT parcel_id
		   FROM parcel_shipment.final_outcome
		  WHERE tenant_id = $1 AND parcel_id = ANY($2) AND is_current`,
		tenant.String(), parcels)
	if err != nil {
		return judgments, fmt.Errorf("current final outcomes: %w", err)
	}
	defer finalRows.Close()
	for finalRows.Next() {
		var parcel string
		if err := finalRows.Scan(&parcel); err != nil {
			return judgments, fmt.Errorf("current final outcomes: %w", err)
		}
		judgments.finals[parcel] = true
	}
	if err := finalRows.Err(); err != nil {
		return judgments, fmt.Errorf("current final outcomes: %w", err)
	}
	return judgments, nil
}

// manualEntries 一次取回本页各笔交易的手工留痕，按交易分好，每笔里按录入时刻排（同刻建立在前）。留痕册与交易本体分表：
// 它只有人经手的那两步才有行，摊进快照就得让择优建立与连接器那两路各写一格「没有」。
func (views *LabelTransactionViews) manualEntries(
	ctx context.Context,
	tenant domain.TenantID,
	transactions []string,
) (map[string][]ports.ManualLabelEntry, error) {
	entries := map[string][]ports.ManualLabelEntry{}
	if len(transactions) == 0 {
		return entries, nil
	}
	querier, err := views.db.ReadExecutor(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := querier.Query(ctx,
		`SELECT label_transaction_id, step, entered_by, original_ref, entered_at
		   FROM parcel_shipment.label_transaction_manual_entry
		  WHERE tenant_id = $1 AND label_transaction_id = ANY($2)
		  ORDER BY label_transaction_id, entered_at, step DESC`,
		tenant.String(), transactions)
	if err != nil {
		return nil, fmt.Errorf("manual label entries: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var transaction, step string
		var entry ports.ManualLabelEntry
		if err := rows.Scan(&transaction, &step, &entry.EnteredBy, &entry.Original, &entry.EnteredAt); err != nil {
			return nil, fmt.Errorf("manual label entries: %w", err)
		}
		entry.Step = ports.ManualLabelEntryStep(step)
		entry.EnteredAt = entry.EnteredAt.UTC()
		entries[transaction] = append(entries[transaction], entry)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("manual label entries: %w", err)
	}
	return entries, nil
}
