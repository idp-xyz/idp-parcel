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

// 渠道账号使用授权目录读口挂在 OperationsCatalogue 上：上列各笔授权的最新修订，修订链按单笔授权展开（0018）。翻页、排序与 q 照 ADR-0144，声明在
// ports.ChannelAccountUsePages。
var _ ports.ChannelAccountUseCatalogueRead = (*OperationsCatalogue)(nil)

const channelAccountUseColumns = `tenant_id, authorization_id, revision, channel_account_id, grantor_party_id, grantee_party_id,
		        channel_ref, scope_ref, effective_starts_at, effective_ends_at, status, published_at, revoked_at, revoked_on,
		        recorded_at`

var channelAccountUseListed = `WITH listed AS (
        SELECT DISTINCT ON (authorization_id) ` + channelAccountUseColumns + `
          FROM party_commercial.channel_account_use_authorization
         WHERE tenant_id = $1
         ORDER BY authorization_id, revision DESC
     )`

// channelAccountUseRead：q 覆盖授权标识、账号、授权双方、渠道与范围。
var channelAccountUseRead = catalogueRead[ports.ChannelAccountUseRow]{
	binding: ports.ChannelAccountUsePages.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"registeredAt": "recorded_at", "authorizationId": "authorization_id"},
		Identity: []string{"authorization_id"},
		Filters: map[string]string{
			"channelProductId": "channel_ref", "accountId": "channel_account_id", "granteeId": "grantee_party_id",
		},
		Keyword: []string{"authorization_id", "channel_account_id", "grantor_party_id", "grantee_party_id", "channel_ref", "scope_ref"},
	}),
	listed:    channelAccountUseListed,
	selection: channelAccountUseColumns,
	scan:      scanChannelAccountUse,
	position:  channelAccountUsePosition,
}

// ListChannelAccountUses 上列渠道账号使用授权的最新修订。
func (catalogue *OperationsCatalogue) ListChannelAccountUses(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ChannelAccountUseRow], error) {
	return channelAccountUseRead.page(ctx, catalogue.db, "list channel account uses", limit, query, tenant.String())
}

func scanChannelAccountUse(rows pgx.Rows) (ports.ChannelAccountUseRow, error) {
	var row ports.ChannelAccountUseRow
	var endsAt, revokedAt *time.Time
	var revokedOn *string
	if err := rows.Scan(
		&row.TenantID, &row.AuthorizationID, &row.Revision, &row.ChannelAccountID, &row.GrantorPartyID, &row.GranteePartyID,
		&row.ChannelProductID, &row.Scope, &row.EffectiveStartsAt, &endsAt, &row.Status, &row.PublishedAt, &revokedAt, &revokedOn,
		&row.RegisteredAt,
	); err != nil {
		return row, err
	}
	if endsAt != nil {
		row.EffectiveEndsAt = *endsAt
		row.HasEffectiveEnd = true
	}
	if revokedAt != nil && revokedOn != nil {
		row.HasRevocation = true
		row.RevokedAt = *revokedAt
		row.RevocationBasis = *revokedOn
	}
	return row, nil
}

// ListChannelAccountUseRevisions 交回一笔授权在登记册上的全部修订，按修订号升序；不在册交回空切片。
func (catalogue *OperationsCatalogue) ListChannelAccountUseRevisions(
	ctx context.Context,
	tenant domain.TenantID,
	authorization domain.ChannelAccountUseAuthorizationID,
) ([]ports.ChannelAccountUseRow, error) {
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list channel account use revisions: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT `+channelAccountUseColumns+`
		   FROM party_commercial.channel_account_use_authorization
		  WHERE tenant_id = $1 AND authorization_id = $2
		  ORDER BY revision ASC`,
		tenant.String(), authorization.String(),
	)
	if err != nil {
		return nil, fmt.Errorf("list channel account use revisions: %w", err)
	}
	defer rows.Close()
	revisions := make([]ports.ChannelAccountUseRow, 0)
	for rows.Next() {
		row, err := scanChannelAccountUse(rows)
		if err != nil {
			return nil, fmt.Errorf("list channel account use revisions: %w", err)
		}
		revisions = append(revisions, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list channel account use revisions: %w", err)
	}
	return revisions, nil
}

func channelAccountUsePosition(row ports.ChannelAccountUseRow, sort string) cataloguepage.Position {
	if sort == "authorizationId" {
		return cataloguepage.Position{Value: row.AuthorizationID, Identity: []string{row.AuthorizationID}}
	}
	return cataloguepage.Position{Value: cataloguepage.FormatInstant(row.RegisteredAt), Identity: []string{row.AuthorizationID}}
}
