// Package dispatchpg 是停放表（migrate.SchemaEventDispatch）的 PostgreSQL 适配器：派发器在落 ABANDONED 的同一笔事务里
// 停放，重投一拍认领与写回，装配缺口按此刻的发布通道自动了结，运维页面查阅与请求重新投递。
//
// 各写口都走 RequireExecutor，无事务即拒，事务由调用方开：Park 在框架落 ABANDONED 的那一笔里（dispatch.AbandonmentLedger），
// 认领与写回在重投一拍各自的一笔里（dispatch.Redriver），装配缺口在 dispatch.AssemblyGapSettler 开的一笔里，重新投递在
// dispatch.TransactionalBook 开的一笔里。只有查阅不要事务。
package dispatchpg

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
)

const table = migrate.SchemaEventDispatch + ".parked_delivery"

// maxErrorRunes 只挡失控的错误正文；消费方写的停站与未决原因是一两句话。
const maxErrorRunes = 2000

// ParkedDeliveries 实现停放表的三半边。
type ParkedDeliveries struct {
	db *bentopg.DB
}

var (
	_ dispatch.AbandonmentLedger  = (*ParkedDeliveries)(nil)
	_ dispatch.ParkedDeliveries   = (*ParkedDeliveries)(nil)
	_ dispatch.ParkedDeliveryBook = (*ParkedDeliveries)(nil)
	_ dispatch.AssemblyGapBook    = (*ParkedDeliveries)(nil)
)

// NewParkedDeliveries 构造停放表。db 必须与 outbox 存储是同一个 *bentopg.DB：框架按 DB 认事务归属，停放才并得进落
// ABANDONED 的那一笔。
func NewParkedDeliveries(db *bentopg.DB) (*ParkedDeliveries, error) {
	if db == nil {
		return nil, errors.New("dispatch postgres: db is nil")
	}
	return &ParkedDeliveries{db: db}, nil
}

// Park 停放一份刚落 ABANDONED 的投递。同一份信封只停放一次：它在 outbox 里已不会再被认领，再来一次只可能是重放，
// 已有的那一行（可能已在重投、已有人请求过）不被覆盖。
func (store *ParkedDeliveries) Park(ctx context.Context, abandonment dispatch.Abandonment) error {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return err
	}
	envelope := abandonment.Delivery.Envelope
	document, err := envelope.MarshalJSON()
	if err != nil {
		return fmt.Errorf("dispatch postgres: encode envelope: %w", err)
	}
	status := dispatch.ParkedAbandoned
	var nextAttemptAt pgtype.Timestamptz
	if !abandonment.RedriveAt.IsZero() {
		status = dispatch.ParkedWaiting
		nextAttemptAt = timestamp(abandonment.RedriveAt)
	}
	cause := ""
	if abandonment.Cause != nil {
		cause = abandonment.Cause.Error()
	}
	at := micro(abandonment.At)
	_, err = executor.Exec(ctx, `INSERT INTO `+table+` (
    source, event_id, scope, event_type, subject, envelope,
    parked_at, parked_code, status, next_attempt_at, horizon_from,
    last_attempted_at, last_code, last_error
)
VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $7, $7, $8, $11)
ON CONFLICT (source, event_id) DO NOTHING`,
		envelope.Source, string(envelope.ID), envelope.Scope, string(envelope.Type), envelope.Subject, string(document),
		at, string(abandonment.Code), string(status), nextAttemptAt, clip(cause))
	return err
}

// ClaimDue 认领到点的 WAITING 行：把下一次的时刻推到租约末尾，几个派发进程并跑时各领各的（SKIP LOCKED）。
func (store *ParkedDeliveries) ClaimDue(ctx context.Context, now, leaseUntil time.Time, limit int) ([]dispatch.ParkedDelivery, error) {
	if limit <= 0 {
		return nil, errors.New("dispatch postgres: claim limit must be positive")
	}
	lease := micro(leaseUntil)
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := executor.Query(ctx, `UPDATE `+table+` AS p
SET next_attempt_at = $2
FROM (
    SELECT source, event_id
    FROM `+table+`
    WHERE status = 'WAITING' AND next_attempt_at <= $1
    ORDER BY next_attempt_at, source, event_id
    LIMIT $3
    FOR UPDATE SKIP LOCKED
) AS due
WHERE p.source = due.source AND p.event_id = due.event_id
RETURNING p.envelope, p.redrive_attempts, p.hard_failures, p.horizon_from`, now.UTC(), lease, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var claimed []dispatch.ParkedDelivery
	for rows.Next() {
		var document []byte
		var attempts, hard int32
		var horizonFrom time.Time
		if err := rows.Scan(&document, &attempts, &hard, &horizonFrom); err != nil {
			return nil, err
		}
		var envelope eventing.Envelope
		if err := envelope.UnmarshalJSON(document); err != nil {
			return nil, fmt.Errorf("dispatch postgres: decode parked envelope: %w", err)
		}
		claimed = append(claimed, dispatch.ParkedDelivery{
			Envelope:        envelope,
			RedriveAttempts: uint32(attempts),
			HardFailures:    uint32(hard),
			HorizonFrom:     horizonFrom,
			LeaseUntil:      lease,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return claimed, nil
}

// RecordRedrive 写回一次重投。只落在租约还是认领时那一刻的行上：认领之后有人请求了重新投递，人的请求不被这一次覆盖。
func (store *ParkedDeliveries) RecordRedrive(ctx context.Context, outcome dispatch.RedriveOutcome) error {
	status := dispatch.ParkedWaiting
	var nextAttemptAt, deliveredAt pgtype.Timestamptz
	switch {
	case outcome.Delivered:
		status = dispatch.ParkedDelivered
		deliveredAt = timestamp(outcome.At)
	case outcome.NextAttemptAt.IsZero():
		status = dispatch.ParkedAbandoned
	default:
		nextAttemptAt = timestamp(outcome.NextAttemptAt)
	}
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return err
	}
	_, err = executor.Exec(ctx, `UPDATE `+table+`
SET status = $4, next_attempt_at = $5, delivered_at = $6,
    redrive_attempts = $7, hard_failures = $8, last_attempted_at = $9,
    last_code = CASE WHEN $10 = '' THEN last_code ELSE $10 END,
    last_error = CASE WHEN $10 = '' THEN last_error ELSE $11 END
WHERE source = $1 AND event_id = $2 AND status = 'WAITING' AND next_attempt_at = $3`,
		outcome.Source, string(outcome.EventID), micro(outcome.LeaseUntil),
		string(status), nextAttemptAt, deliveredAt,
		int32(outcome.RedriveAttempts), int32(outcome.HardFailures), micro(outcome.At),
		string(outcome.Code), clip(outcome.Cause))
	return err
}

// RequestRedelivery 把本租户一份还没送到的停放投递排到此刻：期限与两道预算从此刻重新起算，留下请求人与原因。
func (store *ParkedDeliveries) RequestRedelivery(ctx context.Context, request dispatch.RedeliveryRequest) (dispatch.RedeliveryOutcome, error) {
	if strings.TrimSpace(request.Reason) == "" {
		return "", dispatch.ErrRedeliveryReasonRequired
	}
	if strings.TrimSpace(request.RequestedBy) == "" || strings.TrimSpace(request.Scope) == "" || request.At.IsZero() {
		return "", errors.New("dispatch postgres: redelivery request needs a scope, a requester and a time")
	}
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return "", err
	}
	tag, err := executor.Exec(ctx, `UPDATE `+table+`
SET status = 'WAITING', next_attempt_at = $4, horizon_from = $4, redrive_attempts = 0, hard_failures = 0,
    redelivery_requested_by = $5, redelivery_reason = $6, redelivery_requested_at = $4
WHERE `+scopeVisibleCondition(1, 7, 8)+` AND source = $2 AND event_id = $3 AND status IN ('WAITING', 'ABANDONED')`,
		request.Scope, request.Source, request.EventID, micro(request.At),
		strings.TrimSpace(request.RequestedBy), strings.TrimSpace(request.Reason),
		request.Customers.All, visibleAccounts(request.Customers))
	if err != nil {
		return "", err
	}
	if tag.RowsAffected() == 1 {
		return dispatch.RedeliveryScheduled, nil
	}
	var status string
	err = executor.QueryRow(ctx, `SELECT status FROM `+table+` WHERE `+scopeVisibleCondition(1, 4, 5)+` AND source = $2 AND event_id = $3`,
		request.Scope, request.Source, request.EventID, request.Customers.All, visibleAccounts(request.Customers)).Scan(&status)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return dispatch.RedeliveryNotFound, nil
	case err != nil:
		return "", err
	case status == string(dispatch.ParkedDelivered):
		return dispatch.RedeliveryAlreadyDelivered, nil
	}
	return "", fmt.Errorf("dispatch postgres: redelivery found status %q", status)
}

// ListParked 查本租户的停放投递，新停放的在前。
func (store *ParkedDeliveries) ListParked(ctx context.Context, query dispatch.ParkedQuery) (dispatch.ParkedPage, error) {
	if strings.TrimSpace(query.Scope) == "" || query.Limit <= 0 {
		return dispatch.ParkedPage{}, errors.New("dispatch postgres: list needs a scope and a positive limit")
	}
	statuses := make([]string, 0, len(query.Statuses))
	for _, status := range query.Statuses {
		statuses = append(statuses, string(status))
	}
	if len(statuses) == 0 {
		statuses = []string{string(dispatch.ParkedWaiting), string(dispatch.ParkedAbandoned)}
	}
	reader, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return dispatch.ParkedPage{}, err
	}
	rows, err := reader.Query(ctx, `SELECT source, event_id, event_type, subject, status, parked_at, parked_code,
       redrive_attempts, hard_failures, next_attempt_at, last_attempted_at, last_code, last_error, delivered_at,
       redelivery_requested_by, redelivery_reason, redelivery_requested_at, automatic_cause, automatic_cause_at, count(*) OVER ()
FROM `+table+`
WHERE `+scopeVisibleCondition(1, 4, 5)+` AND status = ANY($2)
ORDER BY parked_at DESC, source, event_id
LIMIT $3`, query.Scope, statuses, query.Limit, query.Customers.All, visibleAccounts(query.Customers))
	if err != nil {
		return dispatch.ParkedPage{}, err
	}
	defer rows.Close()
	var page dispatch.ParkedPage
	for rows.Next() {
		var entry dispatch.ParkedEntry
		var status string
		var attempts, hard int32
		var next, last, delivered, requestedAt pgtype.Timestamptz
		var requestedBy, reason, automaticCause pgtype.Text
		var automaticAt pgtype.Timestamptz
		var total int64
		if err := rows.Scan(&entry.Source, &entry.EventID, &entry.EventType, &entry.Subject, &status, &entry.ParkedAt,
			&entry.ParkedCode, &attempts, &hard, &next, &last, &entry.LastCode, &entry.LastError, &delivered,
			&requestedBy, &reason, &requestedAt, &automaticCause, &automaticAt, &total); err != nil {
			return dispatch.ParkedPage{}, err
		}
		entry.Status = dispatch.ParkedStatus(status)
		entry.RedriveAttempts, entry.HardFailures = uint32(attempts), uint32(hard)
		entry.NextAttemptAt, entry.LastAttemptedAt, entry.DeliveredAt = timeOf(next), timeOf(last), timeOf(delivered)
		entry.RedeliveryRequestedBy, entry.RedeliveryReason, entry.RedeliveryRequestedAt = requestedBy.String, reason.String, timeOf(requestedAt)
		entry.AutomaticCause, entry.AutomaticCauseAt = dispatch.AutomaticCause(automaticCause.String), timeOf(automaticAt)
		page.Entries = append(page.Entries, entry)
		page.Total = int(total)
	}
	if err := rows.Err(); err != nil {
		return dispatch.ParkedPage{}, err
	}
	return page, nil
}

// scopeVisibleCondition 是 dispatch.CustomerVisibility.Sees 的 SQL 写法：作用域的租户段是 $tenant，没有客户账户段（租户作用域），
// 或出示者看得见全部客户（$all），或客户账户段在点名的那几个里（$accounts）。按 dispatch.ScopeParts 的写法拆，不用 LIKE：
// 租户标识里的 `%`、`_` 会被当成通配。三格是占位符的序号。
func scopeVisibleCondition(tenant, all, accounts int) string {
	return fmt.Sprintf(`(split_part(scope, '/', 1) = $%d AND (strpos(scope, '/') = 0 OR $%d::boolean OR substr(scope, strpos(scope, '/') + 1) = ANY($%d::text[])))`,
		tenant, all, accounts)
}

// visibleAccounts 交给 ANY 的点名账户：nil 送成空数组，ANY 对它恒假。
func visibleAccounts(visibility dispatch.CustomerVisibility) []string {
	if visibility.Accounts == nil {
		return []string{}
	}
	return visibility.Accounts
}

// gapCondition 是装配缺口那几行：等人、最近一次因为没有接收方。与 parked_delivery_gap_idx 的谓词同一句。
const gapCondition = `status = 'ABANDONED' AND last_code = 'dispatch.no_subscriber'`

// AssemblyGapTypes 交回此刻停着装配缺口的各类事件。跨租户：装配是整个部署的，不分租户。
func (store *ParkedDeliveries) AssemblyGapTypes(ctx context.Context) ([]eventing.EventType, error) {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := executor.Query(ctx, `SELECT DISTINCT event_type FROM `+table+` WHERE `+gapCondition+` ORDER BY event_type`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var types []eventing.EventType
	for rows.Next() {
		var eventType string
		if err := rows.Scan(&eventType); err != nil {
			return nil, err
		}
		types = append(types, eventing.EventType(eventType))
	}
	return types, rows.Err()
}

// ResolveAssemblyGaps 把有路的那几类排回 WAITING（下一拍就送，期限与两道预算从此刻起算，同人请求重新投递一样），把登为
// 终局的那几类了结成 DELIVERED，各记自动理由。人请求重新投递的留痕原样留着：那是另一件事。
func (store *ParkedDeliveries) ResolveAssemblyGaps(ctx context.Context, resolution dispatch.AssemblyGapResolution) (dispatch.AssemblyGapOutcome, error) {
	if resolution.At.IsZero() {
		return dispatch.AssemblyGapOutcome{}, errors.New("dispatch postgres: assembly gap resolution needs a time")
	}
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return dispatch.AssemblyGapOutcome{}, err
	}
	at := micro(resolution.At)
	var outcome dispatch.AssemblyGapOutcome
	if len(resolution.Routed) > 0 {
		tag, err := executor.Exec(ctx, `UPDATE `+table+`
SET status = 'WAITING', next_attempt_at = $2, horizon_from = $2, redrive_attempts = 0, hard_failures = 0,
    automatic_cause = $3, automatic_cause_at = $2
WHERE `+gapCondition+` AND event_type = ANY($1)`, typeNames(resolution.Routed), at, string(dispatch.CauseRouteWired))
		if err != nil {
			return dispatch.AssemblyGapOutcome{}, err
		}
		outcome.Requeued = int(tag.RowsAffected())
	}
	if len(resolution.Terminal) > 0 {
		tag, err := executor.Exec(ctx, `UPDATE `+table+`
SET status = 'DELIVERED', next_attempt_at = NULL, delivered_at = $2, automatic_cause = $3, automatic_cause_at = $2
WHERE `+gapCondition+` AND event_type = ANY($1)`, typeNames(resolution.Terminal), at, string(dispatch.CauseDeclaredTerminal))
		if err != nil {
			return dispatch.AssemblyGapOutcome{}, err
		}
		outcome.Settled = int(tag.RowsAffected())
	}
	return outcome, nil
}

func typeNames(types []eventing.EventType) []string {
	names := make([]string, 0, len(types))
	for _, eventType := range types {
		names = append(names, string(eventType))
	}
	return names
}

// micro 把时刻取到库的精度（微秒、UTC）：租约要拿写下去的那个值原样比回来。
func micro(at time.Time) time.Time { return at.UTC().Truncate(time.Microsecond) }

func timestamp(at time.Time) pgtype.Timestamptz {
	return pgtype.Timestamptz{Time: micro(at), Valid: true}
}

func timeOf(value pgtype.Timestamptz) time.Time {
	if !value.Valid {
		return time.Time{}
	}
	return value.Time
}

// clip 截掉过长的错误正文，不切开一个字。
func clip(text string) string {
	if utf8.RuneCountInString(text) <= maxErrorRunes {
		return text
	}
	runes := []rune(text)
	return string(runes[:maxErrorRunes]) + "…"
}
