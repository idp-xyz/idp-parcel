package postgres

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

var _ ports.BusinessPartyContactBookRead = (*BusinessPartyProfiles)(nil)

// businessPartyContactListed 是通讯录总数与取页共用的前半句。哪一版此刻生效是 domain.EffectiveBusinessPartyProfileRevision 的
// 镜像，公司主体所在的单位不取这本册上的资料，两条都与 businessPartyListed 的 sources 一段同一口径：名录行上的联系人数与
// 通讯录里列出来的人才对得上。
var businessPartyContactListed = `WITH ` + companyVersionsSQL + `, effective AS (
        SELECT DISTINCT ON (party_id) party_id, snapshot
          FROM party_commercial.business_party_profile_revision
         WHERE tenant_id = $1 AND effective_from <= now()
         ORDER BY party_id, revision DESC
     ), listed AS (
        SELECT effective.party_id, effective.snapshot,
               (SELECT string_agg(
                           concat_ws(' ', entry.value ->> 'name', entry.value ->> 'phone', entry.value ->> 'email'), chr(31))
                  FROM jsonb_array_elements(effective.snapshot -> 'contacts') AS entry(value)) AS contact_text
          FROM effective
         WHERE NOT EXISTS (SELECT 1 FROM company_version WHERE company_version.party_id = effective.party_id)
     )`

var businessPartyContactRead = catalogueRead[ports.BusinessPartyContactRow]{
	binding: ports.BusinessPartyContactPages.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"partyId": "party_id"},
		Identity: []string{"party_id"},
		Keyword:  []string{"party_id", "contact_text"},
	}),
	listed:    businessPartyContactListed,
	selection: "party_id, snapshot",
	scan:      scanBusinessPartyContact,
	position: func(row ports.BusinessPartyContactRow, _ string) cataloguepage.Position {
		return cataloguepage.Position{Value: row.PartyID, Identity: []string{row.PartyID}}
	},
}

// ListBusinessPartyContacts 按单位编码升序交回一页通讯录。
func (repository *BusinessPartyProfiles) ListBusinessPartyContacts(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.BusinessPartyContactRow], error) {
	return businessPartyContactRead.page(ctx, repository.db, "list business party contacts", limit, query, tenant.String())
}

func scanBusinessPartyContact(rows pgx.Rows) (ports.BusinessPartyContactRow, error) {
	var row ports.BusinessPartyContactRow
	var raw []byte
	if err := rows.Scan(&row.PartyID, &raw); err != nil {
		return ports.BusinessPartyContactRow{}, err
	}
	revision, err := businessPartyProfileFromSnapshot(raw)
	if err != nil {
		return ports.BusinessPartyContactRow{}, fmt.Errorf("往来单位 %s 的资料：%w", row.PartyID, err)
	}
	parts := revision.Content().Parts()
	row.ProfileRevision, row.Names, row.Contacts = revision.Revision(), parts.Names, parts.Contacts
	return row, nil
}
