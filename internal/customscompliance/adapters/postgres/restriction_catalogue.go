package postgres

import (
	"context"
	"fmt"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// RestrictionCatalogue 实现 ports.RestrictionCatalogueRead。准入判断按范围逐个问（Restrictions.ListByScope、
// InternalRestrictions.ListInternalByScope），这里按租户上列；读回与那两处走同一条重建路，坏行作错误交回。
type RestrictionCatalogue struct {
	db *bentopg.DB
}

func NewRestrictionCatalogue(db *bentopg.DB) (*RestrictionCatalogue, error) {
	if db == nil {
		return nil, fmt.Errorf("customs compliance postgres: db is nil")
	}
	return &RestrictionCatalogue{db: db}, nil
}

var _ ports.RestrictionCatalogueRead = (*RestrictionCatalogue)(nil)

// 两册的表别名不取 held：按客户收窄的条件里 held 是包裹归属视图的别名，同名会把这里的列遮住。
const (
	regulatoryRestrictionSource = "customs_compliance.regulatory_restriction AS entry"
	internalRestrictionSource   = "customs_compliance.internal_compliance_restriction AS entry"
)

var regulatoryRestrictionPages = ports.RegulatoryRestrictionPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"startedAt": "entry.effective_at"},
	Identity: []string{"entry.restriction_id"},
	Filters:  map[string]string{"inForce": "(entry.released_at IS NULL)::text"},
	Keyword:  []string{"entry.restriction_id", "entry.scope_ref", "entry.decision_id"},
})

// internalRestrictionPages 的 inForce：还有覆盖项没有解除决定。检索也找覆盖项的范围——人拿着报关批次或包裹号来问的。
var internalRestrictionPages = ports.InternalRestrictionPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"startedAt": "entry.started_at"},
	Identity: []string{"entry.restriction_id"},
	Filters: map[string]string{"inForce": `(EXISTS (
		SELECT 1 FROM customs_compliance.internal_restriction_coverage AS covered
		 WHERE covered.tenant_id = entry.tenant_id AND covered.restriction_id = entry.restriction_id
		   AND NOT EXISTS (
			SELECT 1 FROM customs_compliance.internal_restriction_decision_item AS lifted
			 WHERE lifted.tenant_id = covered.tenant_id AND lifted.restriction_id = covered.restriction_id
			   AND lifted.scope_ref = covered.scope_ref AND lifted.action = covered.action AND lifted.kind = 'RELEASE')))::text`},
	Keyword: []string{"entry.restriction_id", "entry.source_ref", "entry.basis_ref", `(
		SELECT string_agg(covered.scope_ref, ' ') FROM customs_compliance.internal_restriction_coverage AS covered
		 WHERE covered.tenant_id = entry.tenant_id AND covered.restriction_id = entry.restriction_id)`},
})

type scannedRestriction[Restriction any] struct {
	restriction Restriction
	id          string
	startedAt   time.Time
}

func restrictionPosition[Restriction any](row scannedRestriction[Restriction], _ string) cataloguepage.Position {
	return cataloguepage.Position{Value: cataloguepage.FormatInstant(row.startedAt), Identity: []string{row.id}}
}

func (catalogue *RestrictionCatalogue) ListRegulatoryRestrictions(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[domain.RegulatoryRestriction], error) {
	fail := func(err error) (cataloguepage.Result[domain.RegulatoryRestriction], error) {
		return cataloguepage.Result[domain.RegulatoryRestriction]{}, fmt.Errorf("list regulatory restrictions: %w", err)
	}
	base, args := customers.Cut("entry.tenant_id = $1", []any{tenant.String()}, visibleScope("entry.scope_ref"))
	page, err := openPage(ctx, catalogue.db, regulatoryRestrictionPages, query, limit, regulatoryRestrictionSource, base, args...)
	if err != nil {
		return fail(err)
	}
	rows, err := page.rows(ctx,
		`entry.restriction_id, entry.decision_id, entry.scope_ref, entry.constrains, entry.effective_at, entry.released_by, entry.released_at`,
		regulatoryRestrictionSource)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	fetched := make([]scannedRestriction[domain.RegulatoryRestriction], 0, limit+1)
	for rows.Next() {
		var (
			row             scannedRestriction[domain.RegulatoryRestriction]
			decision, scope string
			constrains      []byte
			releasedBy      *string
			releasedAt      *time.Time
		)
		if err := rows.Scan(&row.id, &decision, &scope, &constrains, &row.startedAt, &releasedBy, &releasedAt); err != nil {
			return fail(err)
		}
		if row.restriction, err = rebuildRestriction(row.id, decision, scope, constrains, row.startedAt, releasedBy, releasedAt); err != nil {
			return fail(err)
		}
		fetched = append(fetched, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	result, err := cataloguepage.Finish(query, fetched, limit, page.total, restrictionPosition[domain.RegulatoryRestriction])
	if err != nil {
		return fail(err)
	}
	return pageEntries(result,
		func(row scannedRestriction[domain.RegulatoryRestriction]) domain.RegulatoryRestriction {
			return row.restriction
		}), nil
}

func (catalogue *RestrictionCatalogue) ListInternalRestrictions(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[domain.InternalRestriction], error) {
	fail := func(err error) (cataloguepage.Result[domain.InternalRestriction], error) {
		return cataloguepage.Result[domain.InternalRestriction]{}, fmt.Errorf("list internal restrictions: %w", err)
	}
	base, args := customers.Cut("entry.tenant_id = $1", []any{tenant.String()},
		`NOT EXISTS (SELECT 1 FROM customs_compliance.internal_restriction_coverage AS covered
			WHERE covered.tenant_id = entry.tenant_id AND covered.restriction_id = entry.restriction_id
			  AND NOT COALESCE(`+visibleScope("covered.scope_ref")+`, false))`)
	page, err := openPage(ctx, catalogue.db, internalRestrictionPages, query, limit, internalRestrictionSource, base, args...)
	if err != nil {
		return fail(err)
	}
	rows, err := page.rows(ctx, "entry.restriction_id, entry.started_at", internalRestrictionSource)
	if err != nil {
		return fail(err)
	}
	fetched := make([]scannedRestriction[domain.InternalRestriction], 0, limit+1)
	for rows.Next() {
		var row scannedRestriction[domain.InternalRestriction]
		if err := rows.Scan(&row.id, &row.startedAt); err != nil {
			rows.Close()
			return fail(err)
		}
		fetched = append(fetched, row)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	// 覆盖项与决定逐份读回，走准入判断读单份的同一条重建路，不为列表另拼一份。
	for index, row := range fetched {
		restriction, found, err := loadInternalRestriction(ctx, page.querier, tenant, row.id, false)
		if err != nil {
			return fail(err)
		}
		if !found {
			return fail(fmt.Errorf("restriction %q was listed but cannot be read back", row.id))
		}
		fetched[index].restriction = restriction
	}
	result, err := cataloguepage.Finish(query, fetched, limit, page.total, restrictionPosition[domain.InternalRestriction])
	if err != nil {
		return fail(err)
	}
	return pageEntries(result,
		func(row scannedRestriction[domain.InternalRestriction]) domain.InternalRestriction {
			return row.restriction
		}), nil
}
