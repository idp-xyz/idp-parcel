package postgres

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// TrackingSources 实现 ports.TrackingSourceRead：把有效时间规则、连接器端点与轨迹事实三本册子按源的词合到一处。各册怎么取当前版
// 仍归各自的读法，这里只合并。
type TrackingSources struct {
	rules     *EffectiveTimeRuleCatalogue
	endpoints *TrackingPulls
	facts     *ExternalTrackingFacts
}

var _ ports.TrackingSourceRead = (*TrackingSources)(nil)

func NewTrackingSources(db *bentopg.DB) (*TrackingSources, error) {
	rules, err := NewEffectiveTimeRuleCatalogue(db)
	if err != nil {
		return nil, err
	}
	endpoints, err := NewTrackingPulls(db)
	if err != nil {
		return nil, err
	}
	facts, err := NewExternalTrackingFacts(db)
	if err != nil {
		return nil, err
	}
	return &TrackingSources{rules: rules, endpoints: endpoints, facts: facts}, nil
}

func (sources *TrackingSources) ListTrackingSources(
	ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility,
) ([]ports.TrackingSourceOverview, error) {
	fail := func(err error) ([]ports.TrackingSourceOverview, error) {
		return nil, fmt.Errorf("list tracking sources: %w", err)
	}
	found := map[string]*ports.TrackingSourceOverview{}
	at := func(source string) *ports.TrackingSourceOverview {
		if found[source] == nil {
			found[source] = &ports.TrackingSourceOverview{Source: source}
		}
		return found[source]
	}
	rules, err := sources.rules.ListCurrent(ctx, tenant)
	if err != nil {
		return fail(err)
	}
	for _, record := range rules {
		at(record.Key.Source.String()).Rule = &record
	}
	endpoints, err := sources.endpoints.ListCurrent(ctx, tenant)
	if err != nil {
		return fail(err)
	}
	for _, record := range endpoints {
		at(record.Endpoint.Source().String()).Endpoint = &record
	}
	received, err := sources.facts.lastReceivedBySource(ctx, tenant, customers)
	if err != nil {
		return fail(err)
	}
	for source, last := range received {
		at(source).LastReceivedAt = &last
	}
	pending, err := sources.facts.ListPendingEffectiveTimeSources(ctx, tenant, customers)
	if err != nil {
		return fail(err)
	}
	for _, source := range pending {
		overview := at(source.Source)
		overview.Pending, overview.OldestPendingAt = source.Pending, &source.OldestReceivedAt
	}
	listed := make([]ports.TrackingSourceOverview, 0, len(found))
	for _, overview := range found {
		listed = append(listed, *overview)
	}
	slices.SortFunc(listed, func(left, right ports.TrackingSourceOverview) int {
		if (left.OldestPendingAt == nil) != (right.OldestPendingAt == nil) {
			if left.OldestPendingAt == nil {
				return 1
			}
			return -1
		}
		if left.OldestPendingAt != nil {
			if order := left.OldestPendingAt.Compare(*right.OldestPendingAt); order != 0 {
				return order
			}
		}
		return cmp.Compare(left.Source, right.Source)
	})
	return listed, nil
}

// lastReceivedBySource 数各家源最近一条看得见的轨迹几时收到。源只有个位数到几十家，事实却按事件计量：先沿（租户，源）的索引一家跳到
// 下一家，不扫整册；再各取一条。
func (repository *ExternalTrackingFacts) lastReceivedBySource(
	ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility,
) (map[string]time.Time, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, err
	}
	visible, args := customers.Condition([]any{tenant.String()}, customerscope.Object("fact.object_ref"))
	rows, err := querier.Query(ctx, `
		WITH RECURSIVE seen(source_ref) AS (
		    (SELECT min(source_ref) FROM transport_fulfillment.external_carrier_tracking_fact WHERE tenant_id = $1)
		    UNION ALL
		    SELECT (SELECT min(later.source_ref) FROM transport_fulfillment.external_carrier_tracking_fact AS later
		             WHERE later.tenant_id = $1 AND later.source_ref > seen.source_ref)
		      FROM seen WHERE seen.source_ref IS NOT NULL)
		SELECT seen.source_ref, last.received_at
		  FROM seen
		 CROSS JOIN LATERAL (
		    SELECT fact.received_at
		      FROM transport_fulfillment.external_carrier_tracking_fact AS fact
		     WHERE fact.tenant_id = $1 AND fact.source_ref = seen.source_ref AND `+visible+`
		     ORDER BY fact.occurred_at DESC, fact.fact_ref DESC, fact.version DESC
		     LIMIT 1) AS last
		 WHERE seen.source_ref IS NOT NULL`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	received := map[string]time.Time{}
	for rows.Next() {
		var source string
		var at time.Time
		if err := rows.Scan(&source, &at); err != nil {
			return nil, err
		}
		received[source] = at.UTC()
	}
	return received, rows.Err()
}
