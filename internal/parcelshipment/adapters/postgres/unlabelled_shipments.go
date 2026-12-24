package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 本文件在 ShipmentRequestViews 上立 ports.UnlabelledShipments：还有件要出面单的委托，一票一行。放在委托查阅适配器上，理由同各
// 委托队列——读的是同一张表、同一套作用域。
var _ ports.UnlabelledShipments = (*ShipmentRequestViews)(nil)

// unlabelledShipmentPages 落列在 unlabelledSource 导出的行上，那一段照委托表原名起别名，所以 q 直接用 shipmentRequestKeyword。
var unlabelledShipmentPages = ports.UnlabelledShipmentPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"submittedAt": "submitted_at", "shipmentRequestId": "shipment_request_id"},
	Identity: []string{"shipment_request_id"},
	Filters: map[string]string{
		"customerAccountId": "customer_account_id",
		"serviceProduct":    "coalesce(snapshot #>> '{currentVersion,requestedProduct}', '" + ports.UndeclaredServiceProduct + "')",
	},
	Keyword: shipmentRequestKeyword,
})

// unlabelledSource 是取行的来源：每票已接受的委托配上它还要出面单的那几件，一件都不剩的票不在里面。$1 是租户，$2 是继续尝试受控
// 关闭着的包裹，按客户账户收窄时 $3 是看得见的账户集。
//
// 便宜的几格排在前面：大多数委托早有终局，走到那一格就停，不去翻面单交易。OFFSET 0 不让外层的筛选与 q 落进来——它们要打开快照，
// 落进来就得把每一票的快照都读一遍。
func unlabelledSource(restricted bool) string {
	visible := ""
	if restricted {
		visible = " AND r.customer_account_id = ANY($3)"
	}
	return fmt.Sprintf(`(SELECT r.*, open.parcels AS open_parcels
		   FROM parcel_shipment.shipment_request r
		  CROSS JOIN LATERAL (
		        SELECT array_agg(member.parcel_id ORDER BY member.position) AS parcels
		          FROM unnest(r.declared_parcel_ids) WITH ORDINALITY AS member(parcel_id, position)
		         WHERE NOT EXISTS (
		                   SELECT 1
		                     FROM parcel_shipment.final_outcome f
		                    WHERE f.tenant_id = r.tenant_id AND f.parcel_id = member.parcel_id AND f.is_current)
		           AND NOT EXISTS (
		                   SELECT 1
		                     FROM parcel_shipment.parcel_cancellation c
		                    WHERE c.tenant_id = r.tenant_id AND c.parcel_id = member.parcel_id AND %[1]s)
		           AND NOT (member.parcel_id = ANY($2))
		           AND NOT EXISTS (
		                   SELECT 1
		                     FROM parcel_shipment.label_transaction t
		                    WHERE t.tenant_id = r.tenant_id
		                      AND (t.snapshot -> 'coveredParcels') @> jsonb_build_array(member.parcel_id)
		                      AND (%[2]s OR %[3]s))
		           AND coalesce((SELECT d.direction
		                           FROM parcel_shipment.post_intake_disposition_decision d
		                          WHERE d.tenant_id = r.tenant_id AND d.parcel_id = member.parcel_id
		                          ORDER BY d.version DESC
		                          LIMIT 1), '') NOT IN ('%[4]s', '%[5]s', '%[6]s')) AS open
		  WHERE r.tenant_id = $1 AND r.state = %[7]d%[8]s AND open.parcels IS NOT NULL
		 OFFSET 0) AS shipment_request`,
		effectiveCancellation, labelInFlightSQL("t"), labelStandsSQL("t", "member.parcel_id"),
		domain.PostIntakeIntercept, domain.PostIntakeReturn, domain.PostIntakeTerminateService,
		domain.ShipmentRequestAccepted, visible)
}

// scannedUnlabelledShipment 是取页读回的一行，快照只取这一行要的几段。
type scannedUnlabelledShipment struct {
	summary       summaryRow
	parcels       []string
	acceptedAt    time.Time
	product       string
	parcelNumbers []customerParcelNumberDocument
	revision      int64
	snapshot      []byte
}

// destination 答这一票的收件国家与邮编，走 AddressElementsFor——买面单用的那一条：客户改过地址以后，列表上的与面单上的是同一处。
// 两条修订待复核、没报或清空了的答空。收件资料是委托级的，问哪一件都一样。
func (row scannedUnlabelledShipment) destination() (country, postalCode string, err error) {
	request, err := rehydratedRequest(row.snapshot, row.revision, row.summary.state, row.summary.documentNumbering)
	if err != nil {
		return "", "", err
	}
	parcel, err := domain.NewDeclaredParcelID(row.parcels[0])
	if err != nil {
		return "", "", err
	}
	addresses, err := request.AddressElementsFor(parcel)
	if err != nil {
		return "", "", err
	}
	elements, _ := addresses.Destination().Elements()
	country, _ = elements.Value(domain.CountryCodeElement)
	postalCode, _ = elements.Value(domain.PostalCodeElement)
	return country, postalCode, nil
}

// ListUnlabelledShipments 按作用域取还要出面单的委托的一页，缺省等得最久的在前。limit 非正是调用方编程错误，判据同 ListVisible。
func (views *ShipmentRequestViews) ListUnlabelledShipments(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.UnlabelledShipmentRecord], error) {
	fail := func(err error) (cataloguepage.Result[ports.UnlabelledShipmentRecord], error) {
		return cataloguepage.Result[ports.UnlabelledShipmentRecord]{}, fmt.Errorf("list unlabelled shipments: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	querier, err := views.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	closed, err := closedContinuedAttempts(ctx, querier, scope.TenantID())
	if err != nil {
		return fail(err)
	}
	args := []any{scope.TenantID().String(), closed}
	accounts, restricted := visibleAccountValues(scope)
	if restricted {
		args = append(args, accounts)
	}
	plan, err := unlabelledShipmentPages.Plan(query, "", args, limit)
	if err != nil {
		return fail(err)
	}
	source := unlabelledSource(restricted)
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(source), plan.Args...).Scan(&total); err != nil {
		return fail(err)
	}
	fetched, err := scanUnlabelledShipments(ctx, querier, plan.PageSQL(summaryColumns+`, open_parcels,
		        (snapshot #>> '{decision,decidedAt}')::timestamptz,
		        coalesce(snapshot #>> '{currentVersion,requestedProduct}', ''),
		        coalesce(snapshot -> 'customerParcelNumbers', '[]'::jsonb),
		        revision, snapshot`, source), plan.PageArgs)
	if err != nil {
		return fail(err)
	}

	page, err := cataloguepage.Finish(query, fetched, limit, total, func(row scannedUnlabelledShipment, sortField string) cataloguepage.Position {
		value := row.summary.shipmentRequestID
		if sortField == "submittedAt" {
			value = cataloguepage.FormatInstant(row.summary.submittedAt)
		}
		return cataloguepage.Position{Value: value, Identity: []string{row.summary.shipmentRequestID}}
	})
	if err != nil {
		return fail(err)
	}
	records, err := unlabelledRecords(ctx, querier, scope.TenantID(), page.Rows)
	if err != nil {
		return fail(err)
	}
	return cataloguepage.Result[ports.UnlabelledShipmentRecord]{Rows: records, Next: page.Next, Total: page.Total}, nil
}

func scanUnlabelledShipments(ctx context.Context, querier bentopg.Querier, statement string, args []any) ([]scannedUnlabelledShipment, error) {
	rows, err := querier.Query(ctx, statement, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var fetched []scannedUnlabelledShipment
	for rows.Next() {
		var row scannedUnlabelledShipment
		var numbers []byte
		if err := rows.Scan(append(row.summary.targets(), &row.parcels, &row.acceptedAt, &row.product, &numbers, &row.revision, &row.snapshot)...); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(numbers, &row.parcelNumbers); err != nil {
			return nil, fmt.Errorf("快照不是本适配器写下的形状：%w", err)
		}
		fetched = append(fetched, row)
	}
	return fetched, rows.Err()
}

// unlabelledRecords 给本页的委托逐件挂上最近那一笔面单交易、最近那一次择优与客户要停的时刻。
func unlabelledRecords(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	page []scannedUnlabelledShipment,
) ([]ports.UnlabelledShipmentRecord, error) {
	var parcels []string
	for _, row := range page {
		parcels = append(parcels, row.parcels...)
	}
	transactions, err := lastLabelTransactions(ctx, querier, tenant, parcels)
	if err != nil {
		return nil, err
	}
	selections, err := lastChannelSelections(ctx, querier, tenant, parcels)
	if err != nil {
		return nil, err
	}
	stops, err := unansweredStops(ctx, querier, tenant, parcels)
	if err != nil {
		return nil, err
	}
	records := make([]ports.UnlabelledShipmentRecord, 0, len(page))
	for _, row := range page {
		summary, err := row.summary.record()
		if err != nil {
			return nil, err
		}
		country, postalCode, err := row.destination()
		if err != nil {
			return nil, err
		}
		record := ports.UnlabelledShipmentRecord{
			ShipmentRequestSummaryRecord: summary,
			AcceptedAt:                   row.acceptedAt,
			ServiceProduct:               row.product,
			DestinationCountry:           country,
			DestinationPostalCode:        postalCode,
		}
		numbers := make(map[string]string, len(row.parcelNumbers))
		for _, declared := range row.parcelNumbers {
			numbers[declared.Parcel] = declared.Number
		}
		for _, raw := range row.parcels {
			parcel, err := domain.NewDeclaredParcelID(raw)
			if err != nil {
				return nil, err
			}
			record.Parcels = append(record.Parcels, ports.UnlabelledParcelRecord{
				Parcel:               parcel,
				CustomerParcelNumber: numbers[raw],
				StopRequestedAt:      stops[raw],
				LastTransaction:      transactions[raw],
				LastSelection:        selections[raw],
			})
		}
		records = append(records, record)
	}
	return records, nil
}

// closedContinuedAttempts 取租户下继续尝试受控关闭着、还没有当前终局的包裹。关没关由登记册聚合现算（ContinuedAttemptRegister.Judge），
// SQL 不另写一份；有终局的那些由取行的条件挡掉，不必读。
func closedContinuedAttempts(ctx context.Context, querier bentopg.Querier, tenant domain.TenantID) ([]string, error) {
	rows, err := querier.Query(ctx,
		`SELECT c.parcel_id, c.revision, c.snapshot
		   FROM parcel_shipment.continued_attempt_register c
		  WHERE c.tenant_id = $1
		    AND NOT EXISTS (
		        SELECT 1
		          FROM parcel_shipment.final_outcome f
		         WHERE f.tenant_id = c.tenant_id AND f.parcel_id = c.parcel_id AND f.is_current)`,
		tenant.String())
	if err != nil {
		return nil, fmt.Errorf("closed continued attempts: %w", err)
	}
	defer rows.Close()
	closed := []string{}
	for rows.Next() {
		var raw string
		var revision int64
		var snapshot []byte
		if err := rows.Scan(&raw, &revision, &snapshot); err != nil {
			return nil, fmt.Errorf("closed continued attempts: %w", err)
		}
		parcel, err := domain.NewDeclaredParcelID(raw)
		if err != nil {
			return nil, fmt.Errorf("closed continued attempts: %w", err)
		}
		register, err := rehydrateContinuedAttemptRegister(revision, tenant, parcel, snapshot)
		if err != nil {
			return nil, fmt.Errorf("closed continued attempts: %w", err)
		}
		if register.Judge(false) != domain.ContinuedAttemptOpen {
			closed = append(closed, raw)
		}
	}
	return closed, rows.Err()
}

// lastLabelTransactions 逐件取最近建立的那一笔交易落在它上面的结果。不写成逐件取一行的 LIMIT 1：那样规划器会改走按建立时刻排的
// 索引，没出过面单的件每件都要把整本册翻完。
func lastLabelTransactions(ctx context.Context, querier bentopg.Querier, tenant domain.TenantID, parcels []string) (map[string]*ports.LastLabelTransaction, error) {
	found := map[string]*ports.LastLabelTransaction{}
	if len(parcels) == 0 {
		return found, nil
	}
	rows, err := querier.Query(ctx,
		`SELECT DISTINCT ON (asked.parcel_id) asked.parcel_id, t.label_transaction_id, t.state, t.established_at, t.snapshot
		   FROM unnest($2::text[]) AS asked(parcel_id)
		   JOIN parcel_shipment.label_transaction t
		     ON t.tenant_id = $1 AND (t.snapshot -> 'coveredParcels') @> jsonb_build_array(asked.parcel_id)
		  ORDER BY asked.parcel_id, t.established_at DESC, t.label_transaction_id DESC`,
		tenant.String(), parcels)
	if err != nil {
		return nil, fmt.Errorf("last label transactions: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var parcel, id string
		var state uint8
		var raw []byte
		last := &ports.LastLabelTransaction{}
		if err := rows.Scan(&parcel, &id, &state, &last.EstablishedAt, &raw); err != nil {
			return nil, fmt.Errorf("last label transactions: %w", err)
		}
		var document labelTransactionDocument
		if err := json.Unmarshal(raw, &document); err != nil {
			return nil, fmt.Errorf("last label transactions: 快照不是本适配器写下的形状：%w", err)
		}
		if last.TransactionID, err = domain.NewLabelTransactionID(id); err != nil {
			return nil, fmt.Errorf("last label transactions: %w", err)
		}
		last.State = domain.LabelTransactionState(state)
		last.ChannelAccount = document.ChannelAccount
		last.FollowUpKinds = document.followUpKindsFor(parcel)
		for _, result := range document.ParcelResults {
			if result.Parcel == parcel {
				last.Accepted, last.Identifier, last.Reason = result.Accepted, result.Identifier, result.Reason
			}
		}
		found[parcel] = last
	}
	return found, rows.Err()
}

// lastChannelSelections 逐件取最近的一次择优。先后与择优清单判「有没有更新的决定」同一口径：决定时刻，同刻按标识。
func lastChannelSelections(ctx context.Context, querier bentopg.Querier, tenant domain.TenantID, parcels []string) (map[string]*ports.LastChannelSelection, error) {
	found := map[string]*ports.LastChannelSelection{}
	if len(parcels) == 0 {
		return found, nil
	}
	rows, err := querier.Query(ctx,
		`SELECT DISTINCT ON (parcel_ref) parcel_ref, decision_id, conclusion, mapping_ref, decided_at
		   FROM parcel_shipment.channel_selection_decision
		  WHERE tenant_id = $1 AND parcel_ref = ANY($2::text[])
		  ORDER BY parcel_ref, decided_at DESC, decision_id DESC`,
		tenant.String(), parcels)
	if err != nil {
		return nil, fmt.Errorf("last channel selections: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var parcel, id, conclusion string
		last := &ports.LastChannelSelection{}
		if err := rows.Scan(&parcel, &id, &conclusion, &last.Mapping, &last.DecidedAt); err != nil {
			return nil, fmt.Errorf("last channel selections: %w", err)
		}
		if last.DecisionID, err = domain.NewChannelSelectionDecisionID(id); err != nil {
			return nil, fmt.Errorf("last channel selections: %w", err)
		}
		code, err := cataloguepage.Code[domain.ChannelSelectionConclusion](conclusion)
		if err != nil {
			return nil, fmt.Errorf("last channel selections: %w", err)
		}
		last.Conclusion = domain.ChannelSelectionConclusion(code)
		found[parcel] = last
	}
	return found, rows.Err()
}

// unansweredStops 逐件取客户申请停下而还没有人回应的最早时刻，与收寄后处置那一队同一口径。
func unansweredStops(ctx context.Context, querier bentopg.Querier, tenant domain.TenantID, parcels []string) (map[string]time.Time, error) {
	found := map[string]time.Time{}
	if len(parcels) == 0 {
		return found, nil
	}
	rows, err := querier.Query(ctx,
		`WITH r AS (`+postIntakeRequestSource+`)
		 SELECT r.parcel_id, min(r.decided_at)
		   FROM r
		  WHERE r.parcel_id = ANY($2::text[]) AND `+unansweredPostIntakeRequest+`
		  GROUP BY r.parcel_id`,
		tenant.String(), parcels)
	if err != nil {
		return nil, fmt.Errorf("unanswered stops: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var parcel string
		var at time.Time
		if err := rows.Scan(&parcel, &at); err != nil {
			return nil, fmt.Errorf("unanswered stops: %w", err)
		}
		found[parcel] = at
	}
	return found, rows.Err()
}
