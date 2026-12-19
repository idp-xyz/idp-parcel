package docnumberpg

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
)

// 同一公司对时区和规则的变更串行核对，不锁别的公司的登记。
func (store *Store) LockChanges(ctx context.Context, tenant string) error {
	db, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return err
	}
	_, err = db.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext('document_numbering'),hashtext($1))", tenant)
	return err
}

// 撤回只追加一条事实。主键保留已撤回时刻，阻止旧请求误重放成新计划。
func (store *Store) Withdraw(ctx context.Context, tenant string, code docnumber.TypeCode, at time.Time, actor, reason string) error {
	db, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return err
	}
	tag, err := db.Exec(ctx, `
 WITH moment AS (SELECT clock_timestamp() AS instant)
 INSERT INTO document_numbering.schedule_withdrawal
     (tenant_id,type_code,effective_from,withdrawn_at,withdrawn_by,reason)
 SELECT $1,$2,$3,instant,$4,$5 FROM moment
 WHERE instant<$3 AND (
  ($2='' AND EXISTS(SELECT 1 FROM document_numbering.numbering_time_zone_version WHERE tenant_id=$1 AND effective_from=$3))
  OR ($2<>'' AND EXISTS(SELECT 1 FROM document_numbering.rule_version WHERE tenant_id=$1 AND type_code=$2 AND effective_from=$3)))
 ON CONFLICT DO NOTHING`, tenant, string(code), at, actor, reason)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return docnumber.ErrScheduleClosed
	}
	return nil
}

// FindSeries 在租户范围内先过滤再分页，不能只从总览的最近几条过滤。
func (store *Store) FindSeries(ctx context.Context, tenant string, q docnumber.UsageQuery) ([]docnumber.SeriesUsage, error) {
	db, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := db.Query(ctx, `
 SELECT series,period,last_sequence,COALESCE(last_number,''),last_issued_at
 FROM document_numbering.series_usage
 WHERE tenant_id=$1 AND type_code=$2 AND ($3='' OR period=$3)
   AND ($4='' OR strpos(lower(series),lower($4))>0)
 ORDER BY last_issued_at DESC,period DESC,series
 LIMIT $5 OFFSET $6`, tenant, string(q.Type), q.Period, q.Series, docnumber.UsagePageSize+1, q.Offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []docnumber.SeriesUsage
	for rows.Next() {
		row := docnumber.SeriesUsage{Type: q.Type}
		if err := rows.Scan(&row.Series, &row.Period, &row.LastSequence, &row.LastNumber, &row.LastIssuedAt); err != nil {
			return nil, err
		}
		list = append(list, row)
	}
	return list, rows.Err()
}

// 同公司的不同取号事务仍可并发，只与规则册变更互斥。
func (store *Store) LockForIssue(ctx context.Context, tenant string) error {
	db, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return err
	}
	_, err = db.Exec(ctx, "SELECT pg_advisory_xact_lock_shared(hashtext('document_numbering'),hashtext($1))", tenant)
	return err
}
