package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// Projections 实现 ports.ProjectionStore。版本行只增不改写（ADR-0065）：Save 追加
// 版本行并把 tracking_projection_current 的显式标记指向它，原版本连同条目、映射
// 版本与派生时间留存，按版本读得回；读当前版走标记直取，不扫描历史。
//
// 同一适配器一并实现 ports.OperationsProjectionRead（ADR-0076）：运营查阅读的就是
// 这份投影库,不是第二份数据;ListCurrent 是查阅面独有的列表读法。
type Projections struct {
	db *bentopg.DB
}

var _ ports.OperationsProjectionRead = (*Projections)(nil)

func NewProjections(db *bentopg.DB) (*Projections, error) {
	if db == nil {
		return nil, fmt.Errorf("visibility exception postgres: db is nil")
	}
	return &Projections{db: db}, nil
}

type projectionEntryRow struct {
	Source      string    `json:"source"`
	Parcel      string    `json:"parcel"`
	Fact        string    `json:"fact"`
	Kind        string    `json:"kind"`
	Version     string    `json:"version"`
	OccurredAt  time.Time `json:"occurredAt"`
	EffectiveAt time.Time `json:"effectiveAt"`
	ReceivedAt  time.Time `json:"receivedAt"`
	Mapping     string    `json:"mapping"`
	Milestone   string    `json:"milestone,omitempty"`
}

func (repository *Projections) FindCurrent(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.TrackedParcelReference,
) (domain.TrackingProjection, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return domain.TrackingProjection{}, false, fmt.Errorf("find current projection: %w", err)
	}

	var versionID string
	var derivedAt time.Time
	var priorVersion *string
	var entriesRaw []byte
	err = querier.QueryRow(ctx,
		`SELECT v.version_id, v.derived_at, v.prior_version, v.entries
		   FROM visibility_exception.tracking_projection_current AS c
		   JOIN visibility_exception.tracking_projection_version AS v
		     ON v.tenant_id = c.tenant_id
		    AND v.parcel_ref = c.parcel_ref
		    AND v.version_id = c.version_id
		  WHERE c.tenant_id = $1 AND c.parcel_ref = $2`,
		tenant.String(), parcel.String(),
	).Scan(&versionID, &derivedAt, &priorVersion, &entriesRaw)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.TrackingProjection{}, false, nil
	}
	if err != nil {
		return domain.TrackingProjection{}, false, fmt.Errorf("find current projection: %w", err)
	}

	projection, err := rebuildProjection(versionID, parcel, derivedAt, priorVersion, entriesRaw)
	if err != nil {
		return domain.TrackingProjection{}, false, fmt.Errorf("rebuild projection: %w", err)
	}
	return projection, true, nil
}

// LockCurrent 读回当前投影，并对当前标记持共享锁到环境事务结束：同一包裹的下一版投影要移标记，
// 就得等这笔事务提交。客户视图派生的消费链用它——判过「信封宣告的仍是当前版」之后，读客户视图、
// 写回视图都还在这笔事务里；读已提交下后继投影若能在这段里整段提交，连同它那封信先把视图带到
// 新投影，这一路再按旧投影写回，视图写口的乐观锁拦不住（它读到的当前版正是后继刚写的那一版）。
// 运营查阅与其余读面走 FindCurrent，不排这把锁。
//
// 锁与读分两条语句：带连接的 FOR SHARE 撞上并发移标记时，读已提交只对被锁的标记行取最新版重核，
// 连接进来的版本行仍是原先那一行，两边对不上整行被滤掉，读回的会是「没有当前投影」。先锁标记、
// 再按它指名的版本取行，第二条语句的快照必然看得见那一版（版本行与标记同一事务落库）。
func (repository *Projections) LockCurrent(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.TrackedParcelReference,
) (domain.TrackingProjection, bool, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return domain.TrackingProjection{}, false, fmt.Errorf("lock current projection: %w", err)
	}

	var versionID string
	err = executor.QueryRow(ctx,
		`SELECT version_id
		   FROM visibility_exception.tracking_projection_current
		  WHERE tenant_id = $1 AND parcel_ref = $2
		    FOR SHARE`,
		tenant.String(), parcel.String(),
	).Scan(&versionID)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.TrackingProjection{}, false, nil
	}
	if err != nil {
		return domain.TrackingProjection{}, false, fmt.Errorf("lock current projection: %w", err)
	}

	var derivedAt time.Time
	var priorVersion *string
	var entriesRaw []byte
	err = executor.QueryRow(ctx,
		`SELECT derived_at, prior_version, entries
		   FROM visibility_exception.tracking_projection_version
		  WHERE tenant_id = $1 AND parcel_ref = $2 AND version_id = $3`,
		tenant.String(), parcel.String(), versionID,
	).Scan(&derivedAt, &priorVersion, &entriesRaw)
	if err != nil {
		// 标记经外键只能指名存下来的版本行，查无同样是读失败，不折成「没有当前投影」。
		return domain.TrackingProjection{}, false, fmt.Errorf("lock current projection version: %w", err)
	}

	projection, err := rebuildProjection(versionID, parcel, derivedAt, priorVersion, entriesRaw)
	if err != nil {
		return domain.TrackingProjection{}, false, fmt.Errorf("rebuild projection: %w", err)
	}
	return projection, true, nil
}

// trackingProjectionPages 把 ports.TrackingProjectionPages 落到列上。可排维与标识都取版本行上的列：包裹引用在两表上相等（联接
// 条件），取版本行那份，键集比较才落在同一张表的索引列上。q 在包裹与版本标识上做字面包含。最近一次动静取自 trackingProjectionSource
// 那个侧联。
var trackingProjectionPages = ports.TrackingProjectionPages.MustBind(cataloguepage.Columns{
	Sorts:     map[string]string{"derivedAt": "v.derived_at", "lastMovedAt": "moved.last_moved_at", "parcel": "v.parcel_ref"},
	Identity:  []string{"v.parcel_ref"},
	Filters:   map[string]string{"parcel": "v.parcel_ref", "standing": projectionStanding},
	Keyword:   []string{"v.parcel_ref", "v.version_id"},
	KeywordOr: "parcel",
})

// projectionStanding 是 domain.TrackingProjection.Standing 落在存下来的条目上的同一句话。
var projectionStanding = fmt.Sprintf(`CASE WHEN v.entries @> '[{"source":"%s","kind":"%s"}]' THEN '%s' WHEN v.entries @> '[{"kind":"%s"}]' THEN '%s' ELSE '%s' END`,
	domain.SourceParcelShipment, domain.FinalOutcomeAdoptedFactKind, domain.ProjectionConcluded,
	domain.EffectiveDeliveryFactKind, domain.ProjectionDelivered, domain.ProjectionMoving)

const (
	trackingProjectionSource = `visibility_exception.tracking_projection_current AS c
		JOIN visibility_exception.tracking_projection_version AS v
		  ON v.tenant_id = c.tenant_id
		 AND v.parcel_ref = c.parcel_ref
		 AND v.version_id = c.version_id`
	// lastMovedLateral 要把每一行的条目都拆开，只在按它排的时候连。
	lastMovedLateral = `
		CROSS JOIN LATERAL (
		    SELECT max((entry->>'occurredAt')::timestamptz) AS last_moved_at
		      FROM jsonb_array_elements(v.entries) AS entry) AS moved`
)

// scannedProjection 是取页读回的一行。parcel 与 derivedAt 取自 ORDER BY 用的列，游标位置与排序是同一个值
// （cataloguepage.Finish 头注）。
type scannedProjection struct {
	parcel      string
	derivedAt   time.Time
	lastMovedAt *time.Time
	projection  domain.TrackingProjection
}

// ListCurrent 按租户列出各包裹的当前投影版本（运营追踪查阅的列表读面,ADR-0076），按查询的 q 与排序取游标之后的一页；缺省是
// 新派生的在前、同刻按包裹引用倒序。limit 非正是调用方编程错误——静默答一页会把「忘了传」变成一个没人决定过的页大小（判据与
// 委托查阅读口同款）。答复只含当前标记指名的那一版;留存的历史版仍由 FindByVersion 按版本读回。
func (repository *Projections) ListCurrent(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[domain.TrackingProjection], error) {
	source, lastMoved := trackingProjectionSource, "NULL::timestamptz"
	if query.Sort.Field == "lastMovedAt" {
		source, lastMoved = trackingProjectionSource+lastMovedLateral, "moved.last_moved_at"
	}
	page, err := readVisiblePage(ctx, repository.db, trackingProjectionPages, query, tenant, "c.tenant_id = $1", customers,
		customerscope.Parcel("c.parcel_ref"), limit,
		pageSources{
			count:     trackingProjectionSource,
			page:      source,
			selection: "v.version_id, v.parcel_ref, v.derived_at, v.prior_version, v.entries, " + lastMoved,
		},
		scanProjection, trackingProjectionPosition)
	if err != nil {
		return cataloguepage.Result[domain.TrackingProjection]{}, fmt.Errorf("list current projections: %w", err)
	}
	projections := make([]domain.TrackingProjection, 0, len(page.Rows))
	for _, row := range page.Rows {
		projections = append(projections, row.projection)
	}
	return cataloguepage.Result[domain.TrackingProjection]{Rows: projections, Next: page.Next, Total: page.Total}, nil
}

func scanProjection(rows pgx.Rows) (scannedProjection, error) {
	var row scannedProjection
	var versionID string
	var priorVersion *string
	var entriesRaw []byte
	if err := rows.Scan(&versionID, &row.parcel, &row.derivedAt, &priorVersion, &entriesRaw, &row.lastMovedAt); err != nil {
		return scannedProjection{}, err
	}
	parcel, err := domain.NewTrackedParcelReference(row.parcel)
	if err != nil {
		return scannedProjection{}, fmt.Errorf("rebuild projection: %w", err)
	}
	if row.projection, err = rebuildProjection(versionID, parcel, row.derivedAt, priorVersion, entriesRaw); err != nil {
		return scannedProjection{}, fmt.Errorf("rebuild projection: %w", err)
	}
	return row, nil
}

func trackingProjectionPosition(row scannedProjection, sortField string) cataloguepage.Position {
	value := row.parcel
	switch {
	case sortField == "derivedAt":
		value = cataloguepage.FormatInstant(row.derivedAt)
	case sortField == "lastMovedAt" && row.lastMovedAt != nil:
		value = cataloguepage.FormatInstant(*row.lastMovedAt)
	}
	return cataloguepage.Position{Value: value, Identity: []string{row.parcel}}
}

// FindByVersion 按版本读回留存的任一版——当前版或已被更新的历史版皆可（ADR-0065）。
func (repository *Projections) FindByVersion(
	ctx context.Context,
	tenant domain.TenantID,
	version domain.ProjectionVersionID,
) (domain.TrackingProjection, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return domain.TrackingProjection{}, false, fmt.Errorf("find projection by version: %w", err)
	}

	var parcelRef string
	var derivedAt time.Time
	var priorVersion *string
	var entriesRaw []byte
	err = querier.QueryRow(ctx,
		`SELECT parcel_ref, derived_at, prior_version, entries
		   FROM visibility_exception.tracking_projection_version
		  WHERE tenant_id = $1 AND version_id = $2`,
		tenant.String(), version.String(),
	).Scan(&parcelRef, &derivedAt, &priorVersion, &entriesRaw)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.TrackingProjection{}, false, nil
	}
	if err != nil {
		return domain.TrackingProjection{}, false, fmt.Errorf("find projection by version: %w", err)
	}

	parcel, err := domain.NewTrackedParcelReference(parcelRef)
	if err != nil {
		return domain.TrackingProjection{}, false, fmt.Errorf("rebuild projection: %w", err)
	}
	projection, err := rebuildProjection(version.String(), parcel, derivedAt, priorVersion, entriesRaw)
	if err != nil {
		return domain.TrackingProjection{}, false, fmt.Errorf("rebuild projection: %w", err)
	}
	return projection, true, nil
}

func (repository *Projections) Save(
	ctx context.Context,
	tenant domain.TenantID,
	projection domain.TrackingProjection,
) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("save projection: %w", err)
	}

	entriesRaw, err := marshalProjectionEntries(projection.Entries())
	if err != nil {
		return fmt.Errorf("save projection: %w", err)
	}
	var prior *string
	if version, ok := projection.PriorVersion(); ok {
		prior = stringPointer(version.String())
	}

	// 版本只增：不带 ON CONFLICT，同版本号重写以主键冲突报错暴露，不静默覆盖
	// （ADR-0065「不得覆盖」）。
	_, err = executor.Exec(ctx,
		`INSERT INTO visibility_exception.tracking_projection_version
			(tenant_id, parcel_ref, version_id, derived_at, prior_version, entries)
		 VALUES ($1, $2, $3, $4, $5, $6)`,
		tenant.String(),
		projection.Parcel().String(),
		projection.Version().String(),
		projection.DerivedAt(),
		prior,
		entriesRaw,
	)
	if err != nil {
		return fmt.Errorf("save projection version: %w", err)
	}

	// 标记是唯一的可变处：当前版由它指名。并发重派生时后写者赢标记（与旧整行
	// UPSERT 同一竞态语义），但两个版本行都留存，输掉标记的那一版仍按版本读得回。
	_, err = executor.Exec(ctx,
		`INSERT INTO visibility_exception.tracking_projection_current
			(tenant_id, parcel_ref, version_id)
		 VALUES ($1, $2, $3)
		 ON CONFLICT (tenant_id, parcel_ref) DO UPDATE SET
			version_id = EXCLUDED.version_id`,
		tenant.String(),
		projection.Parcel().String(),
		projection.Version().String(),
	)
	if err != nil {
		return fmt.Errorf("save projection current marker: %w", err)
	}
	return nil
}

func marshalProjectionEntries(entries []domain.MilestoneClassification) ([]byte, error) {
	rows := make([]projectionEntryRow, 0, len(entries))
	for _, entry := range entries {
		fact := entry.Fact()
		row := projectionEntryRow{
			Source:      fact.Source().String(),
			Parcel:      fact.Parcel().String(),
			Fact:        fact.Fact().String(),
			Kind:        fact.Kind().String(),
			Version:     fact.Version().String(),
			OccurredAt:  fact.OccurredAt(),
			EffectiveAt: fact.EffectiveAt(),
			ReceivedAt:  fact.ReceivedAt(),
			Mapping:     entry.MappingVersion().String(),
		}
		if milestone, classified := entry.Milestone(); classified {
			row.Milestone = milestone.String()
		}
		rows = append(rows, row)
	}
	return json.Marshal(rows)
}

func rebuildProjection(
	versionID string,
	parcel domain.TrackedParcelReference,
	derivedAt time.Time,
	priorVersion *string,
	entriesRaw []byte,
) (domain.TrackingProjection, error) {
	version, err := domain.NewProjectionVersionID(versionID)
	if err != nil {
		return domain.TrackingProjection{}, err
	}
	var rows []projectionEntryRow
	if err := json.Unmarshal(entriesRaw, &rows); err != nil {
		return domain.TrackingProjection{}, fmt.Errorf("entries: %w", err)
	}
	entries := make([]domain.MilestoneClassification, 0, len(rows))
	for _, row := range rows {
		source, err := sourceContextFrom(row.Source)
		if err != nil {
			return domain.TrackingProjection{}, err
		}
		factParcel, err := domain.NewTrackedParcelReference(row.Parcel)
		if err != nil {
			return domain.TrackingProjection{}, err
		}
		factRef, err := domain.NewSourceFactReference(row.Fact)
		if err != nil {
			return domain.TrackingProjection{}, err
		}
		if strings.TrimSpace(row.Kind) == "" {
			return domain.TrackingProjection{}, fmt.Errorf("projection entry missing source fact kind")
		}
		factKind, err := domain.NewSourceFactKind(row.Kind)
		if err != nil {
			return domain.TrackingProjection{}, err
		}
		factVersion, err := domain.NewSourceFactVersion(row.Version)
		if err != nil {
			return domain.TrackingProjection{}, err
		}
		fact, err := domain.NewAcceptedSourceFact(domain.AcceptedSourceFactSpec{
			Source:      source,
			Parcel:      factParcel,
			Fact:        factRef,
			Kind:        factKind,
			Version:     factVersion,
			OccurredAt:  row.OccurredAt,
			EffectiveAt: row.EffectiveAt,
			ReceivedAt:  row.ReceivedAt,
		})
		if err != nil {
			return domain.TrackingProjection{}, err
		}
		mapping, err := domain.NewMappingVersionReference(row.Mapping)
		if err != nil {
			return domain.TrackingProjection{}, err
		}
		var classification domain.MilestoneClassification
		if row.Milestone == "" {
			classification, err = domain.LeaveUnclassified(fact, mapping)
		} else {
			var milestone domain.MilestoneReference
			milestone, err = domain.NewMilestoneReference(row.Milestone)
			if err != nil {
				return domain.TrackingProjection{}, err
			}
			classification, err = domain.ClassifyMilestone(fact, milestone, mapping)
		}
		if err != nil {
			return domain.TrackingProjection{}, err
		}
		entries = append(entries, classification)
	}
	var prior domain.ProjectionVersionID
	if priorVersion != nil {
		if prior, err = domain.NewProjectionVersionID(*priorVersion); err != nil {
			return domain.TrackingProjection{}, err
		}
	}
	return domain.RehydrateTrackingProjection(version, parcel, entries, derivedAt, prior)
}

func (repository *Projections) ReadCurrent(
	ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility, parcel domain.TrackedParcelReference,
) (domain.TrackingProjection, bool, error) {
	return repository.visibleProjection(ctx, tenant, customers)(repository.FindCurrent(ctx, tenant, parcel))
}

func (repository *Projections) ReadByVersion(
	ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility, version domain.ProjectionVersionID,
) (domain.TrackingProjection, bool, error) {
	return repository.visibleProjection(ctx, tenant, customers)(repository.FindByVersion(ctx, tenant, version))
}

// visibleProjection 把别家客户的投影答成没有。
func (repository *Projections) visibleProjection(
	ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility,
) func(domain.TrackingProjection, bool, error) (domain.TrackingProjection, bool, error) {
	return func(projection domain.TrackingProjection, found bool, err error) (domain.TrackingProjection, bool, error) {
		if err != nil || !found || customers.All() {
			return projection, found, err
		}
		querier, err := repository.db.ReadExecutor(ctx)
		if err != nil {
			return domain.TrackingProjection{}, false, fmt.Errorf("read visible projection: %w", err)
		}
		condition, args := customers.Condition([]any{tenant.String(), projection.Parcel().String()}, customerscope.Parcel("$2::text"))
		var visible bool
		if err := querier.QueryRow(ctx, "SELECT "+condition, args...).Scan(&visible); err != nil {
			return domain.TrackingProjection{}, false, fmt.Errorf("read visible projection: %w", err)
		}
		if !visible {
			return domain.TrackingProjection{}, false, nil
		}
		return projection, true, nil
	}
}
