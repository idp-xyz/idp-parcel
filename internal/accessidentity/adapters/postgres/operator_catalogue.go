package postgres

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

var _ accessidentity.OperatorCatalogue = (*OperatorRegistry)(nil)

// operatorCataloguePages 把 accessidentity.OperatorCataloguePages 落到操作者表 o 的列上。取页语句里 o 先是操作者表、再是
// 取出的本页（子查询同名），两处列名同形，同一份落列在两处都成立。
var operatorCataloguePages = accessidentity.OperatorCataloguePages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"recordedAt": "o.recorded_at"},
	Identity: []string{"o.issuer", "o.subject"},
	Filters: map[string]string{
		"grantStanding": `CASE WHEN EXISTS (SELECT 1 FROM access_identity.operator_grant AS g
		                                     WHERE ` + grantEffectiveNow + `)
		                       THEN '` + accessidentity.OperatorGrantStandingEffective + `'
		                       ELSE '` + accessidentity.OperatorGrantStandingNone + `' END`,
		"effectiveFace": `ARRAY(SELECT DISTINCT g.capability_face FROM access_identity.operator_grant AS g
		                         WHERE ` + grantEffectiveNow + `)`,
	},
	MultiValued: []string{"effectiveFace"},
	Keyword:     []string{"o.subject", "o.basis_ref", "n.name"},
})

// grantEffectiveNow 是 accessidentity.RecordedGrant.EffectiveAt 在读的那一刻的 SQL 写法：区间含起点、不含终点，自撤销时刻起
// （含该时刻）不再生效。g 是授予表，o 是外层的操作者。
const grantEffectiveNow = `g.tenant_id = o.tenant_id AND g.issuer = o.issuer AND g.subject = o.subject
	AND g.effective_starts_at <= now()
	AND (g.effective_ends_at IS NULL OR now() < g.effective_ends_at)
	AND NOT EXISTS (SELECT 1 FROM access_identity.operator_grant_revocation AS r
	                 WHERE r.tenant_id = g.tenant_id AND r.grant_id = g.grant_id AND r.revoked_at <= now())`

// operatorCatalogueSource 把姓名连进来：姓名表的主键就是操作者的主键，连上不多出行；没登姓名的操作者这一格是 NULL。
const operatorCatalogueSource = `access_identity.operator AS o
	LEFT JOIN access_identity.operator_name AS n ON n.issuer = o.issuer AND n.subject = o.subject`

// scannedOperator 是一个操作者扫描回来的排序键列与建好的查阅行：游标位置取列上原样读回的值，不取领域对象里的副本。
type scannedOperator struct {
	issuer, subject string
	name            string
	recordedAt      time.Time
	row             accessidentity.OperatorCatalogueRow
}

// ListOperators 用一条查询取本页操作者连同各自的授予与撤销：一句之内只看一个快照，几句之间看的可以不是同一刻，拆开读就
// 保不住 accessidentity.OperatorCatalogue 头注要的「册上同一刻的样子」（FindOperator 同理）。本页先在操作者表上按
// accessidentity.OperatorCataloguePages 取出（带 LIMIT 的子查询），授予与撤销只随本页的操作者连接，不为翻不到的操作者扫
// 授予。授予在操作者名下按登记时刻排、同刻按授予标识排：管理台显的是「谁先登的」，不是生效先后。总数另起一句：与本页同一组
// 条件，不保证同一快照——要同一刻的是一页里的绑定、授予与撤销，不是页与总数。
// 此刻生不生效不在这里判，理由同 FindOperator。limit 非正是调用方编程错误。
func (registry *OperatorRegistry) ListOperators(
	ctx context.Context,
	tenantID string,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[accessidentity.OperatorCatalogueRow], error) {
	const operation = "list operators"
	fail := func(err error) (cataloguepage.Result[accessidentity.OperatorCatalogueRow], error) {
		return cataloguepage.Result[accessidentity.OperatorCatalogueRow]{}, fmt.Errorf("%s: %w", operation, err)
	}
	tenant := strings.TrimSpace(tenantID)
	if tenant == "" {
		return fail(accessidentity.ErrOperatorCatalogueTenantRequired)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	plan, err := operatorCataloguePages.Plan(query, "o.tenant_id = $1", []any{tenant}, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}

	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(operatorCatalogueSource), plan.Args...).Scan(&total); err != nil {
		return fail(err)
	}
	pageSQL := plan.PageSQL("o.issuer, o.subject, o.tenant_id, o.basis_ref, o.recorded_at, n.name", operatorCatalogueSource)
	rows, err := querier.Query(ctx,
		`SELECT o.issuer, o.subject, o.basis_ref, o.recorded_at, o.name,
		        g.grant_id, g.capability_face, g.effective_starts_at, g.effective_ends_at, g.basis_ref,
		        g.decision_kind, g.work_scope_kind, g.work_scope_ref, g.visibility_kind, g.visibility_ref,
		        g.recorded_at, r.revoked_at, r.basis_ref, r.recorded_at,
            (SELECT jsonb_agg(jsonb_build_object(
                'Kind',a.action_kind,'Revision',a.revision,'Issuer',a.actor_issuer,'Subject',a.actor_subject,
                'Name',an.name,'BatchID',a.batch_id,'Basis',a.basis_ref,'RecordedAt',a.recorded_at
             ) ORDER BY a.sequence_no)
             FROM access_identity.operator_grant_action a
             LEFT JOIN access_identity.operator_name an ON an.tenant_id=a.tenant_id AND an.issuer=a.actor_issuer AND an.subject=a.actor_subject
             WHERE a.tenant_id=g.tenant_id AND a.grant_id=g.grant_id)
		   FROM (`+pageSQL+`) AS o
		   LEFT JOIN access_identity.operator_grant g
		     ON g.issuer = o.issuer AND g.subject = o.subject AND g.tenant_id = o.tenant_id
		   LEFT JOIN access_identity.operator_grant_revocation r
		     ON r.tenant_id = g.tenant_id AND r.grant_id = g.grant_id
		  ORDER BY `+plan.OrderBy+`, g.recorded_at, g.grant_id`,
		plan.PageArgs...,
	)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	// 行按操作者连续到达（ORDER BY 先按操作者的排序键排，键含主键），一个操作者的行攒齐就建一行查阅行。
	var (
		fetched []scannedOperator
		current scannedOperator
		binding accessidentity.OperatorBinding
		grants  []accessidentity.RecordedGrantRow
		open    bool
	)
	flush := func() error {
		if !open {
			return nil
		}
		row, err := accessidentity.NewOperatorCatalogueRow(binding, current.recordedAt, grants)
		if err != nil {
			return err
		}
		current.row = row.Named(current.name)
		fetched = append(fetched, current)
		return nil
	}
	for rows.Next() {
		var (
			issuer, subjectID, basis          string
			name                              *string
			operatorRecordedAt                time.Time
			grantID, face, grantBasis         *string
			startsAt, endsAt, grantRecordedAt *time.Time
			decisionKind, scopeKind, scopeRef *string
			visibilityKind, visibilityRef     *string
			revokedAt                         *time.Time
			revocationBasis                   *string
			revokedRecordedAt                 *time.Time
			actions                           []accessidentity.GrantAction
		)
		if err := rows.Scan(&issuer, &subjectID, &basis, &operatorRecordedAt, &name,
			&grantID, &face, &startsAt, &endsAt, &grantBasis,
			&decisionKind, &scopeKind, &scopeRef, &visibilityKind, &visibilityRef, &grantRecordedAt, &revokedAt, &revocationBasis, &revokedRecordedAt, &actions,
		); err != nil {
			return fail(err)
		}
		if !open || issuer != current.issuer || subjectID != current.subject {
			if err := flush(); err != nil {
				return fail(err)
			}
			subject, err := accessidentity.NewOperatorSubject(issuer, subjectID)
			if err != nil {
				return fail(err)
			}
			binding, err = accessidentity.NewOperatorBinding(subject, tenant, basis)
			if err != nil {
				return fail(err)
			}
			current = scannedOperator{issuer: issuer, subject: subjectID, recordedAt: operatorRecordedAt}
			if name != nil {
				current.name = *name
			}
			grants, open = nil, true
		}
		if grantID == nil {
			continue
		}
		recorded, err := recordedGrantFromRow(tenant, binding.Subject(),
			*grantID, *face, decisionKind, scopeKind, scopeRef, visibilityKind, visibilityRef, *startsAt, endsAt, *grantBasis, revokedAt, revocationBasis)
		if err != nil {
			return fail(fmt.Errorf("授予 %s：%w", *grantID, err))
		}
		row, err := accessidentity.NewRecordedGrantRow(recorded, *grantRecordedAt)
		if err != nil {
			return fail(fmt.Errorf("授予 %s：%w", *grantID, err))
		}
		var revokedRegistration time.Time
		if revokedRecordedAt != nil {
			revokedRegistration = *revokedRecordedAt
		}
		grants = append(grants, row.WithHistory(actions, revokedRegistration))
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	if err := flush(); err != nil {
		return fail(err)
	}

	page, err := cataloguepage.Finish(query, fetched, limit, total, operatorPosition)
	if err != nil {
		return fail(err)
	}
	listed := make([]accessidentity.OperatorCatalogueRow, 0, len(page.Rows))
	for _, scanned := range page.Rows {
		listed = append(listed, scanned.row)
	}
	return cataloguepage.Result[accessidentity.OperatorCatalogueRow]{Rows: listed, Next: page.Next, Total: page.Total}, nil
}

// operatorPosition 取本页末个操作者扫描回来的列值：登记时刻与（发行方、主体）都从 o 的列上原样读回，与 ORDER BY 用的是
// 同一份。排序维参数不读：位置值一律取登记时刻，OperatorCataloguePages 加了可排维，这里就得按维取值。
func operatorPosition(row scannedOperator, _ string) cataloguepage.Position {
	return cataloguepage.Position{
		Value:    cataloguepage.FormatInstant(row.recordedAt),
		Identity: []string{row.issuer, row.subject},
	}
}

// FindGrant 按（租户、授予标识）取一笔授予连同撤销，给在线撤销口在写入前判防锁死（ADR-0363 决定三）。别的租户拿同一个
// 授予标识读不到这一笔。
func (registry *OperatorRegistry) FindGrant(
	ctx context.Context,
	tenantID, grantID string,
) (accessidentity.RecordedGrant, bool, error) {
	const operation = "find operator grant"
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return accessidentity.RecordedGrant{}, false, fmt.Errorf("%s: %w", operation, err)
	}
	var (
		issuer, subjectID, face, basis string
		startsAt                       time.Time
		endsAt, revokedAt              *time.Time
		decisionKind                   *string
		scopeKind, scopeRef            *string
		visibilityKind, visibilityRef  *string
		revocationBasis                *string
	)
	err = querier.QueryRow(ctx,
		`SELECT g.issuer, g.subject, g.capability_face, g.effective_starts_at, g.effective_ends_at, g.basis_ref,
		        g.decision_kind, g.work_scope_kind, g.work_scope_ref, g.visibility_kind, g.visibility_ref,
		        r.revoked_at, r.basis_ref
		   FROM access_identity.operator_grant g
		   LEFT JOIN access_identity.operator_grant_revocation r
		     ON r.tenant_id = g.tenant_id AND r.grant_id = g.grant_id
		  WHERE g.tenant_id = $1 AND g.grant_id = $2`,
		strings.TrimSpace(tenantID), strings.TrimSpace(grantID),
	).Scan(&issuer, &subjectID, &face, &startsAt, &endsAt, &basis,
		&decisionKind, &scopeKind, &scopeRef, &visibilityKind, &visibilityRef, &revokedAt, &revocationBasis)
	if errors.Is(err, pgx.ErrNoRows) {
		return accessidentity.RecordedGrant{}, false, nil
	}
	if err != nil {
		return accessidentity.RecordedGrant{}, false, fmt.Errorf("%s: %w", operation, err)
	}
	subject, err := accessidentity.NewOperatorSubject(issuer, subjectID)
	if err != nil {
		return accessidentity.RecordedGrant{}, false, fmt.Errorf("%s: %w", operation, err)
	}
	recorded, err := recordedGrantFromRow(strings.TrimSpace(tenantID), subject,
		strings.TrimSpace(grantID), face, decisionKind, scopeKind, scopeRef, visibilityKind, visibilityRef, startsAt, endsAt, basis, revokedAt, revocationBasis)
	if err != nil {
		return accessidentity.RecordedGrant{}, false, fmt.Errorf("%s: 授予 %s：%w", operation, grantID, err)
	}
	return recorded, true, nil
}
