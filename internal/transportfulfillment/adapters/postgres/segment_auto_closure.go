package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// SegmentAutoClosures 实现自动关段的规则册，与按规则找段、锁段、关段的那几口（迁移 TF 0068）。规则读回过领域构造门。
type SegmentAutoClosures struct {
	db *bentopg.DB
}

var (
	_ ports.SegmentAutoClosureRuleRegistry = (*SegmentAutoClosures)(nil)
	_ ports.SegmentAutoClosureRuleView     = (*SegmentAutoClosures)(nil)
	_ ports.QuietSegments                  = (*SegmentAutoClosures)(nil)
)

func NewSegmentAutoClosures(db *bentopg.DB) (*SegmentAutoClosures, error) {
	if db == nil {
		return nil, fmt.Errorf("transport fulfillment postgres: db is nil")
	}
	return &SegmentAutoClosures{db: db}, nil
}

const segmentAutoClosureRuleColumns = `tenant_id, version, quiet_hours, registered_by, recorded_at`

func (closures *SegmentAutoClosures) CurrentRule(
	ctx context.Context,
	tenant domain.TenantID,
) (domain.SegmentAutoClosureRule, bool, error) {
	querier, err := closures.db.ReadExecutor(ctx)
	if err != nil {
		return domain.SegmentAutoClosureRule{}, false, fmt.Errorf("current segment auto closure rule: %w", err)
	}
	rule, err := scanSegmentAutoClosureRule(querier.QueryRow(ctx,
		`SELECT `+segmentAutoClosureRuleColumns+`
		   FROM transport_fulfillment.segment_auto_closure_rule
		  WHERE tenant_id = $1
		  ORDER BY version DESC
		  LIMIT 1`,
		tenant.String(),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.SegmentAutoClosureRule{}, false, nil
	}
	if err != nil {
		return domain.SegmentAutoClosureRule{}, false, fmt.Errorf("current segment auto closure rule: %w", err)
	}
	return rule, true, nil
}

// EnabledRules 先取各租户最近一版，再留下开着的：先筛开着的会把停用之前的那一版当成还在用。
func (closures *SegmentAutoClosures) EnabledRules(ctx context.Context) ([]domain.SegmentAutoClosureRule, error) {
	querier, err := closures.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("enabled segment auto closure rules: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT `+segmentAutoClosureRuleColumns+`
		   FROM (SELECT DISTINCT ON (tenant_id) `+segmentAutoClosureRuleColumns+`
		           FROM transport_fulfillment.segment_auto_closure_rule
		          ORDER BY tenant_id, version DESC) AS current
		  WHERE quiet_hours IS NOT NULL
		  ORDER BY tenant_id`)
	if err != nil {
		return nil, fmt.Errorf("enabled segment auto closure rules: %w", err)
	}
	defer rows.Close()
	var rules []domain.SegmentAutoClosureRule
	for rows.Next() {
		rule, err := scanSegmentAutoClosureRule(rows)
		if err != nil {
			return nil, fmt.Errorf("enabled segment auto closure rules: %w", err)
		}
		rules = append(rules, rule)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("enabled segment auto closure rules: %w", err)
	}
	return rules, nil
}

func (closures *SegmentAutoClosures) Append(ctx context.Context, rule domain.SegmentAutoClosureRule) (bool, error) {
	executor, err := closures.db.RequireExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("append segment auto closure rule: %w", err)
	}
	var quietHours *int
	if rule.Enabled() {
		hours := rule.QuietHours()
		quietHours = &hours
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO transport_fulfillment.segment_auto_closure_rule (`+segmentAutoClosureRuleColumns+`)
		 VALUES ($1, $2, $3, $4, $5)
		 ON CONFLICT (tenant_id, version) DO NOTHING`,
		rule.TenantID().String(), rule.Version(), quietHours, rule.RegisteredBy().String(), rule.RecordedAt(),
	)
	if err != nil {
		return false, fmt.Errorf("append segment auto closure rule: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

func scanSegmentAutoClosureRule(row pgx.Row) (domain.SegmentAutoClosureRule, error) {
	var tenantText, registeredBy string
	var version int32
	var quietHours *int32
	var recordedAt time.Time
	if err := row.Scan(&tenantText, &version, &quietHours, &registeredBy, &recordedAt); err != nil {
		return domain.SegmentAutoClosureRule{}, err
	}
	tenant, err := domain.NewTenantID(tenantText)
	if err != nil {
		return domain.SegmentAutoClosureRule{}, err
	}
	operator, err := domain.NewRegistrantReference(registeredBy)
	if err != nil {
		return domain.SegmentAutoClosureRule{}, err
	}
	hours := 0
	if quietHours != nil {
		hours = int(*quietHours)
	}
	return domain.NewSegmentAutoClosureRule(tenant, int(version), hours, operator, recordedAt)
}

// quietSegmentPredicate 是 ports.QuietSegments 所说「安静」在 SQL 上的写法，外层表别名 `segment`，$2 是 quietSince。离段按业务
// 时刻与登记时刻都算：补录的离段业务时刻可能在几天前，而补录的人也许正要登同一段的下一件。
const quietSegmentPredicate = `NOT segment.closed
		    AND EXISTS (
		        SELECT 1
		          FROM transport_fulfillment.fulfillment_participation participation
		         WHERE participation.tenant_id = segment.tenant_id
		           AND participation.segment_ref = segment.segment_ref
		           AND participation.ended_at IS NOT NULL
		           AND ` + effectiveParticipationPredicate + `)
		    AND NOT EXISTS (
		        SELECT 1
		          FROM transport_fulfillment.fulfillment_participation participation
		         WHERE participation.tenant_id = segment.tenant_id
		           AND participation.segment_ref = segment.segment_ref
		           AND (participation.recorded_at > $2
		                OR participation.ended_at > $2
		                OR participation.end_recorded_at > $2
		                OR (` + activeParticipationPredicate + `)))`

func (closures *SegmentAutoClosures) ListQuietSegments(
	ctx context.Context,
	tenant domain.TenantID,
	quietSince time.Time,
	limit int,
) ([]domain.FulfillmentSegmentReference, error) {
	querier, err := closures.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list quiet segments: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT segment.segment_ref
		   FROM transport_fulfillment.actual_fulfillment_segment segment
		  WHERE segment.tenant_id = $1
		    AND `+quietSegmentPredicate+`
		  ORDER BY segment.segment_ref
		  LIMIT $3`,
		tenant.String(), quietSince.UTC(), limit,
	)
	if err != nil {
		return nil, fmt.Errorf("list quiet segments: %w", err)
	}
	defer rows.Close()
	var segments []domain.FulfillmentSegmentReference
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return nil, fmt.Errorf("list quiet segments: %w", err)
		}
		segment, err := domain.NewFulfillmentSegmentReference(raw)
		if err != nil {
			return nil, fmt.Errorf("list quiet segments: %w", err)
		}
		segments = append(segments, segment)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list quiet segments: %w", err)
	}
	return segments, nil
}

// LockQuietSegment 分两句：先锁，再用一条新语句判。READ COMMITTED 下同一句里的子查询按语句开始时的快照求值，等锁期间别人提交的那件
// 货它看不见。
func (closures *SegmentAutoClosures) LockQuietSegment(
	ctx context.Context,
	key ports.FulfillmentSegmentKey,
	quietSince time.Time,
) (bool, error) {
	executor, err := closures.db.RequireExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("lock quiet segment: %w", err)
	}
	if _, err := executor.Exec(ctx,
		`SELECT 1
		   FROM transport_fulfillment.actual_fulfillment_segment
		  WHERE tenant_id = $1 AND segment_ref = $2
		    FOR UPDATE`,
		key.TenantID.String(), key.Segment.String(),
	); err != nil {
		return false, fmt.Errorf("lock quiet segment: %w", err)
	}
	var quiet bool
	if err := executor.QueryRow(ctx,
		`SELECT EXISTS (
		    SELECT 1
		      FROM transport_fulfillment.actual_fulfillment_segment segment
		     WHERE segment.tenant_id = $1
		       AND segment.segment_ref = $3
		       AND `+quietSegmentPredicate+`)`,
		key.TenantID.String(), quietSince.UTC(), key.Segment.String(),
	).Scan(&quiet); err != nil {
		return false, fmt.Errorf("lock quiet segment: %w", err)
	}
	return quiet, nil
}

func (closures *SegmentAutoClosures) CloseSegmentByRule(
	ctx context.Context,
	key ports.FulfillmentSegmentKey,
	closedAt time.Time,
	ruleVersion int,
) (ports.SegmentCloseOutcome, error) {
	executor, err := closures.db.RequireExecutor(ctx)
	if err != nil {
		return ports.SegmentCloseOutcomeInvalid, fmt.Errorf("close segment by rule: %w", err)
	}
	tag, err := executor.Exec(ctx,
		`UPDATE transport_fulfillment.actual_fulfillment_segment
		    SET closed = true, closed_at = $1, closed_by_rule = $2
		  WHERE tenant_id = $3 AND segment_ref = $4 AND closed = false`,
		closedAt.UTC(), ruleVersion, key.TenantID.String(), key.Segment.String(),
	)
	if err != nil {
		return ports.SegmentCloseOutcomeInvalid, fmt.Errorf("close segment by rule: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ports.SegmentAlreadyClosed, nil
	}
	return ports.SegmentClosed, nil
}

// segmentAutoClosureRulePages 把 ports.SegmentAutoClosureRulePages 落到列上。
var segmentAutoClosureRulePages = ports.SegmentAutoClosureRulePages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"version": "version"},
	Identity: []string{"version"},
	Keyword:  []string{"registered_by"},
})

// ListSegmentAutoClosureRules 上列一个租户登过的各版规则，最近一版在前。
func (catalogue *ReviewCatalogue) ListSegmentAutoClosureRules(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[domain.SegmentAutoClosureRule], error) {
	fail := func(err error) (cataloguepage.Result[domain.SegmentAutoClosureRule], error) {
		return cataloguepage.Result[domain.SegmentAutoClosureRule]{}, fmt.Errorf("list segment auto closure rules: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	plan, err := segmentAutoClosureRulePages.Plan(query, "tenant_id = $1", []any{tenant.String()}, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	const source = "transport_fulfillment.segment_auto_closure_rule"
	page, err := readCataloguePage(ctx, querier, query, plan, limit, plan.CountSQL(source),
		plan.PageSQL(segmentAutoClosureRuleColumns, source), scanSegmentAutoClosureRule, segmentAutoClosureRulePosition)
	if err != nil {
		return fail(err)
	}
	return page, nil
}

func segmentAutoClosureRulePosition(rule domain.SegmentAutoClosureRule, _ string) cataloguepage.Position {
	version := cataloguepage.FormatInteger(int64(rule.Version()))
	return cataloguepage.Position{Value: version, Identity: []string{version}}
}
