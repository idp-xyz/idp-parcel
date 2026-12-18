// Package postgres 在调用方自己的表中保存版本，标识符由所属模块在装配时提供。
package postgres

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/ruleversion"
)

type Book struct {
	decide                  ruleversion.Decide
	db                      *bentopg.DB
	table, active, required string
}

func NewBook(db *bentopg.DB, schema, table, required string, decide ruleversion.Decide) *Book {
	return &Book{db: db, decide: decide, active: pgx.Identifier{schema, "active_" + table}.Sanitize(), table: pgx.Identifier{schema, table}.Sanitize(), required: pgx.Identifier{required}.Sanitize()}
}

func (b *Book) History(ctx context.Context, tenant string) ([]ruleversion.Row, error) {
	q, err := b.db.ReadExecutor(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := q.Query(ctx, `SELECT revision,state,requires_distinct_subjects,COALESCE(`+b.required+`,''),registered_at,COALESCE(registered_by,''),
 CASE WHEN effective_at='-infinity' THEN registered_at ELSE effective_at END,events FROM `+b.table+` WHERE tenant_id=$1 ORDER BY revision`, tenant)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[ruleversion.Row])
}

// 复核或撤销只能追加一次处理事实，正文与登记人不被覆盖。到期的预约不能再取消。
func (b *Book) Save(ctx context.Context, tenant string, v ruleversion.Row) error {
	q, err := b.db.RequireExecutor(ctx)
	if err != nil {
		return err
	}
	if len(v.Events) == 1 {
		_, err = q.Exec(ctx, `INSERT INTO `+b.table+`(tenant_id,revision,state,requires_distinct_subjects,`+b.required+`,registered_at,registered_by,effective_at,events)
   VALUES ($1,$2,$3,$4,NULLIF($5,''),$6,$7,$8,$9)`, tenant, v.Version, v.State, v.Distinct, v.Required, v.RegisteredAt, v.RegisteredBy, v.EffectiveAt, v.Events)
		return err
	}
	if len(v.Events) < 2 {
		return fmt.Errorf("missing version event")
	}
	tag, err := q.Exec(ctx, `UPDATE `+b.table+` SET state=$3,effective_at=$4,events=events || $5::jsonb
   WHERE tenant_id=$1 AND revision=$2 AND jsonb_array_length(events)=$6
   AND (state='PENDING' OR (state='APPROVED' AND effective_at>clock_timestamp() AND $3='CANCELLED'))`,
		tenant, v.Version, v.State, v.EffectiveAt, v.Events[len(v.Events)-1:], len(v.Events)-1)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("version is no longer editable")
	}
	return nil
}

// Dedicated 仅查当前审批入口所需的权限，不在操作者授权自查时读取历史与经办信息。
func (b *Book) Dedicated(ctx context.Context, tenant string) (bool, error) {
	q, err := b.db.ReadExecutor(ctx)
	if err != nil {
		return false, err
	}
	var dedicated bool
	err = q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM `+b.active+` WHERE tenant_id=$1 AND jsonb_array_length(events)>0)`, tenant).Scan(&dedicated)
	return dedicated, err
}

func (b *Book) Prepare(tenant string, history []ruleversion.Row, request ruleversion.Request) (ruleversion.Commit, string) {
	row, problem := b.decide(tenant, history, request)
	if problem != "" {
		return nil, problem
	}
	return func(ctx context.Context) error { return b.Save(ctx, tenant, row) }, ""
}

// 管理变更独占这一租户的锁。审批事务取共享锁后才发起选版查询，等待中的撤回提交后可读到新快照。
const tenantLockKey = "hashtextextended('approval-policy:'||$1,0)"

func LockChange(ctx context.Context, tx bentopg.Executor, tenant string) error {
	_, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock("+tenantLockKey+")", tenant)
	return err
}
func LockDecision(ctx context.Context, q bentopg.Querier, tenant string) error {
	return q.QueryRow(ctx, "SELECT 1 FROM pg_advisory_xact_lock_shared("+tenantLockKey+")", tenant).Scan(new(int))
}
