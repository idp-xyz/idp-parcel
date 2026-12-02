package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// ChannelSelectionSourcings 实现 ports.ChannelSelectionSourcingRegistry：渠道择优取数登记落
// parcel_shipment.channel_selection_sourcing，只增修订。
type ChannelSelectionSourcings struct {
	db *bentopg.DB
}

func NewChannelSelectionSourcings(db *bentopg.DB) (*ChannelSelectionSourcings, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel shipment postgres: db is nil")
	}
	return &ChannelSelectionSourcings{db: db}, nil
}

var _ ports.ChannelSelectionSourcingRegistry = (*ChannelSelectionSourcings)(nil)

// candidateSourcingRow 是各候选的指名在 candidates 列里的形状。
type candidateSourcingRow struct {
	Candidate        string `json:"candidate"`
	Authorization    string `json:"authorization"`
	Agreement        string `json:"agreement"`
	AgreementVersion string `json:"agreementVersion"`
	BuyPlan          string `json:"buyPlan"`
	BuyPlanVersion   string `json:"buyPlanVersion"`
}

// Register 落一条新修订：修订号取该范围已有最大修订加一，同一事务里算与写，并发两笔登记撞主键由一方重试。
func (registry *ChannelSelectionSourcings) Register(ctx context.Context, sourcing domain.ChannelSelectionSourcing, registeredAt time.Time, registeredBy string) (int64, error) {
	executor, err := registry.db.RequireExecutor(ctx)
	if err != nil {
		return 0, fmt.Errorf("register channel selection sourcing: %w", err)
	}
	if registeredBy == "" || registeredAt.IsZero() {
		return 0, fmt.Errorf("register channel selection sourcing: registered-by and registered-at are required")
	}
	allowed := []string{}
	for _, channel := range sourcing.AllowedChannels() {
		allowed = append(allowed, channel.String())
	}
	rows := []candidateSourcingRow{}
	for _, candidate := range sourcing.Candidates() {
		rows = append(rows, candidateSourcingRow{
			Candidate: candidate.Candidate.String(), Authorization: candidate.Authorization, Agreement: candidate.Agreement,
			AgreementVersion: candidate.AgreementVersion, BuyPlan: candidate.BuyPlan, BuyPlanVersion: candidate.BuyPlanVersion,
		})
	}
	allowedRaw, err := json.Marshal(allowed)
	if err != nil {
		return 0, fmt.Errorf("register channel selection sourcing: %w", err)
	}
	candidatesRaw, err := json.Marshal(rows)
	if err != nil {
		return 0, fmt.Errorf("register channel selection sourcing: %w", err)
	}
	var revision int64
	if err := executor.QueryRow(ctx,
		`INSERT INTO parcel_shipment.channel_selection_sourcing
		     (tenant_id, scope_ref, revision, constraint_kind, allowed_channels, pricing_scope, grantee, candidates, registered_at, registered_by)
		 SELECT $1, $2, COALESCE(MAX(revision), 0) + 1, $3, $4, $5, $6, $7, $8, $9
		   FROM parcel_shipment.channel_selection_sourcing
		  WHERE tenant_id = $1 AND scope_ref = $2
		 RETURNING revision`,
		sourcing.Tenant().String(), sourcing.Scope().String(), sourcing.Constraint().String(), allowedRaw,
		sourcing.PricingScope(), sourcing.Grantee(), candidatesRaw, registeredAt.UTC(), registeredBy,
	).Scan(&revision); err != nil {
		return 0, fmt.Errorf("register channel selection sourcing: %w", err)
	}
	return revision, nil
}

const channelSelectionSourcingColumns = `tenant_id, scope_ref, revision, constraint_kind, allowed_channels, pricing_scope, grantee, candidates, registered_at, registered_by`

// FindCurrent 取该范围最新一条修订。
func (registry *ChannelSelectionSourcings) FindCurrent(ctx context.Context, tenant domain.TenantID, scope domain.CommercialScopeReference) (ports.ChannelSelectionSourcingRecord, bool, error) {
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return ports.ChannelSelectionSourcingRecord{}, false, fmt.Errorf("find channel selection sourcing: %w", err)
	}
	record, err := scanChannelSelectionSourcing(querier.QueryRow(ctx,
		`SELECT `+channelSelectionSourcingColumns+`
		   FROM parcel_shipment.channel_selection_sourcing
		  WHERE tenant_id = $1 AND scope_ref = $2
		  ORDER BY revision DESC
		  LIMIT 1`,
		tenant.String(), scope.String()))
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.ChannelSelectionSourcingRecord{}, false, nil
	}
	if err != nil {
		return ports.ChannelSelectionSourcingRecord{}, false, fmt.Errorf("find channel selection sourcing: %w", err)
	}
	return record, true, nil
}

// ListCurrent 列本租户每个范围的最新修订，按范围排序。
func (registry *ChannelSelectionSourcings) ListCurrent(ctx context.Context, tenant domain.TenantID) ([]ports.ChannelSelectionSourcingRecord, error) {
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list channel selection sourcings: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT DISTINCT ON (scope_ref) `+channelSelectionSourcingColumns+`
		   FROM parcel_shipment.channel_selection_sourcing
		  WHERE tenant_id = $1
		  ORDER BY scope_ref, revision DESC`,
		tenant.String())
	if err != nil {
		return nil, fmt.Errorf("list channel selection sourcings: %w", err)
	}
	defer rows.Close()
	records := []ports.ChannelSelectionSourcingRecord{}
	for rows.Next() {
		record, err := scanChannelSelectionSourcing(rows)
		if err != nil {
			return nil, fmt.Errorf("list channel selection sourcings: %w", err)
		}
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list channel selection sourcings: %w", err)
	}
	return records, nil
}

func scanChannelSelectionSourcing(row rowScanner) (ports.ChannelSelectionSourcingRecord, error) {
	none := ports.ChannelSelectionSourcingRecord{}
	var tenantValue, scopeValue, constraint, pricingScope, grantee, registeredBy string
	var revision int64
	var allowedRaw, candidatesRaw []byte
	var registeredAt time.Time
	if err := row.Scan(&tenantValue, &scopeValue, &revision, &constraint, &allowedRaw, &pricingScope, &grantee, &candidatesRaw, &registeredAt, &registeredBy); err != nil {
		return none, err
	}
	spec := domain.ChannelSelectionSourcingSpec{PricingScope: pricingScope, Grantee: grantee}
	var err error
	if spec.Tenant, err = domain.NewTenantID(tenantValue); err != nil {
		return none, err
	}
	if spec.Scope, err = domain.NewCommercialScopeReference(scopeValue); err != nil {
		return none, err
	}
	if spec.Constraint, err = domain.ChannelConstraintKindFromName(constraint); err != nil {
		return none, err
	}
	var allowed []string
	if err := json.Unmarshal(allowedRaw, &allowed); err != nil {
		return none, err
	}
	for _, channel := range allowed {
		candidate, err := domain.NewChannelCandidateID(channel)
		if err != nil {
			return none, err
		}
		spec.AllowedChannels = append(spec.AllowedChannels, candidate)
	}
	var rows []candidateSourcingRow
	if err := json.Unmarshal(candidatesRaw, &rows); err != nil {
		return none, err
	}
	for _, stored := range rows {
		candidate, err := domain.NewChannelCandidateID(stored.Candidate)
		if err != nil {
			return none, err
		}
		spec.Candidates = append(spec.Candidates, domain.ChannelCandidateSourcing{
			Candidate: candidate, Authorization: stored.Authorization, Agreement: stored.Agreement,
			AgreementVersion: stored.AgreementVersion, BuyPlan: stored.BuyPlan, BuyPlanVersion: stored.BuyPlanVersion,
		})
	}
	sourcing, err := domain.NewChannelSelectionSourcing(spec)
	if err != nil {
		return none, err
	}
	return ports.ChannelSelectionSourcingRecord{Sourcing: sourcing, Revision: revision, RegisteredAt: registeredAt, RegisteredBy: registeredBy}, nil
}

// ChannelTieRulings 实现 ports.ChannelTieRulingRegistry：并列裁决落 parcel_shipment.channel_tie_ruling，只追加。
type ChannelTieRulings struct {
	db *bentopg.DB
}

func NewChannelTieRulings(db *bentopg.DB) (*ChannelTieRulings, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel shipment postgres: db is nil")
	}
	return &ChannelTieRulings{db: db}, nil
}

var _ ports.ChannelTieRulingRegistry = (*ChannelTieRulings)(nil)

// Append 落一条裁决。同一条决定已有裁决即主键冲突，原样上抛：裁决与它所裁的决定同笔形成，决定标识每次新铸，撞上只会
// 是有人绕过编排写了库。
func (registry *ChannelTieRulings) Append(ctx context.Context, ruling domain.ChannelTieRuling) error {
	executor, err := registry.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("append channel tie ruling: %w", err)
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO parcel_shipment.channel_tie_ruling (tenant_id, decision_id, candidate, basis, ruled_by, ruled_at)
		 VALUES ($1, $2, $3, $4, $5, $6)`,
		ruling.Tenant().String(), ruling.Decision().String(), ruling.Candidate().String(), ruling.Basis(), ruling.RuledBy(), ruling.RuledAt(),
	); err != nil {
		return fmt.Errorf("append channel tie ruling: %w", err)
	}
	return nil
}

var _ ports.ChannelSelectionParcelFactsSource = (*ShipmentRequests)(nil)

// LoadChannelSelectionParcelFacts 从包裹所属的已接受委托上读择优计价要的申报：寄收件两段的邮编走地址要素，重量尺寸走
// 声明测量，与面单请求内容同一条取数路。
func (repository *ShipmentRequests) LoadChannelSelectionParcelFacts(ctx context.Context, tenant domain.TenantID, parcel domain.DeclaredParcelID) (ports.ChannelSelectionParcelFacts, bool, error) {
	none := ports.ChannelSelectionParcelFacts{}
	request, found, err := repository.findAcceptedRequestCoveringParcel(ctx, tenant, parcel)
	if err != nil {
		return none, false, fmt.Errorf("load channel selection parcel facts: %w", err)
	}
	if !found {
		return none, false, nil
	}
	var facts ports.ChannelSelectionParcelFacts
	addresses, err := request.AddressElementsFor(parcel)
	if err != nil {
		return none, false, fmt.Errorf("load channel selection parcel facts: %w", err)
	}
	if elements, present := addresses.Origin().Elements(); present {
		facts.OriginPostalCode, _ = elements.Value(domain.PostalCodeElement)
	}
	if elements, present := addresses.Destination().Elements(); present {
		facts.DestinationPostalCode, _ = elements.Value(domain.PostalCodeElement)
	}
	measurement, err := request.DeclaredMeasurementFor(parcel)
	if err != nil {
		return none, false, fmt.Errorf("load channel selection parcel facts: %w", err)
	}
	if declared, present := measurement.Measurement(); present {
		facts.WeightValue, facts.WeightUnit = declared.Weight().Value().String(), declared.Weight().Unit().String()
		if dimensions, has := declared.Dimensions(); has {
			facts.Length, facts.Width, facts.Height = dimensions.Length().String(), dimensions.Width().String(), dimensions.Height().String()
			facts.DimensionUnit = dimensions.Unit().String()
		}
	}
	return facts, true, nil
}
