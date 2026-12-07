package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 渠道产品目录读口挂在 OperationsCatalogue 上：上列各渠道产品的最新登记修订，修订链按单个渠道产品展开。翻页、排序与
// q 照 ADR-0144，声明在 ports.ChannelProductPages。
var _ ports.ChannelProductCatalogueRead = (*OperationsCatalogue)(nil)

const channelProductColumns = `tenant_id, channel_product_id, revision, name, provider_party_id, carrier_party_id,
		        basis_ref, effective_starts_at, effective_ends_at, recorded_at`

var channelProductListed = `WITH listed AS (
        SELECT DISTINCT ON (channel_product_id) ` + channelProductColumns + `
          FROM party_commercial.channel_product_registration
         WHERE tenant_id = $1
         ORDER BY channel_product_id, revision DESC
     )`

// channelProductRead：q 覆盖标识、名称、服务方、承运商与依据。
var channelProductRead = catalogueRead[ports.ChannelProductRow]{
	binding: ports.ChannelProductPages.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"registeredAt": "recorded_at", "channelProductId": "channel_product_id"},
		Identity: []string{"channel_product_id"},
		Filters:  map[string]string{"providerId": "provider_party_id", "carrierId": "carrier_party_id"},
		Keyword:  []string{"channel_product_id", "name", "provider_party_id", "carrier_party_id", "basis_ref"},
	}),
	listed:    channelProductListed,
	selection: channelProductColumns,
	scan:      scanChannelProduct,
	position:  channelProductPosition,
}

// ListChannelProducts 上列渠道产品的最新修订。
func (catalogue *OperationsCatalogue) ListChannelProducts(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ChannelProductRow], error) {
	return channelProductRead.page(ctx, catalogue.db, "list channel products", limit, query, tenant.String())
}

func scanChannelProduct(rows pgx.Rows) (ports.ChannelProductRow, error) {
	var row ports.ChannelProductRow
	var carrier *string
	var endsAt *time.Time
	if err := rows.Scan(
		&row.TenantID, &row.ChannelProductID, &row.Revision, &row.Name, &row.ProviderPartyID, &carrier,
		&row.Basis, &row.EffectiveStartsAt, &endsAt, &row.RegisteredAt,
	); err != nil {
		return row, err
	}
	if carrier != nil {
		row.CarrierPartyID = *carrier
	}
	if endsAt != nil {
		row.EffectiveEndsAt = *endsAt
		row.HasEffectiveEnd = true
	}
	return row, nil
}

func channelProductPosition(row ports.ChannelProductRow, sort string) cataloguepage.Position {
	if sort == "channelProductId" {
		return cataloguepage.Position{Value: row.ChannelProductID, Identity: []string{row.ChannelProductID}}
	}
	return cataloguepage.Position{Value: cataloguepage.FormatInstant(row.RegisteredAt), Identity: []string{row.ChannelProductID}}
}

// ListChannelProductRevisions 交回一个渠道产品在登记册上的全部修订，按修订号升序；不在册交回空切片。
func (catalogue *OperationsCatalogue) ListChannelProductRevisions(
	ctx context.Context,
	tenant domain.TenantID,
	channel domain.ChannelProductReference,
) ([]ports.ChannelProductRow, error) {
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list channel product revisions: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT `+channelProductColumns+`
		   FROM party_commercial.channel_product_registration
		  WHERE tenant_id = $1 AND channel_product_id = $2
		  ORDER BY revision ASC`,
		tenant.String(), channel.String(),
	)
	if err != nil {
		return nil, fmt.Errorf("list channel product revisions: %w", err)
	}
	defer rows.Close()
	revisions := make([]ports.ChannelProductRow, 0)
	for rows.Next() {
		row, err := scanChannelProduct(rows)
		if err != nil {
			return nil, fmt.Errorf("list channel product revisions: %w", err)
		}
		revisions = append(revisions, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list channel product revisions: %w", err)
	}
	return revisions, nil
}
