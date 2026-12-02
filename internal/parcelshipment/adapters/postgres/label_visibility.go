package postgres

import (
	"context"
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件是面单这一族按客户可见范围收窄用的几句读（ADR-0385）：一笔交易、一张清单可以带着几个客户的件，所以都按件答。
// 包裹归哪个客户只有一个来源——它所属委托的客户账户，与 parcelOfVisibleCustomer 同一条连法，不限委托状态。

var (
	_ ports.LabelOperationTargetView = (*LabelTransactionViews)(nil)
	_ ports.LabelDocumentVisibility  = (*LabelTransactionViews)(nil)
)

// labelParcelOwnerJoin 把一列包裹号连到它所属委托的客户账户上；parcel 是给出包裹号的表达式，租户恒为 $1。
func labelParcelOwnerJoin(parcel string) string {
	return `LEFT JOIN parcel_shipment.shipment_request owner
		     ON owner.tenant_id = $1 AND owner.declared_parcel_ids @> ARRAY[` + parcel + `]::text[]`
}

// FindLabelTransactionParcelOwners 交回一笔面单交易覆盖的各件与它们所属委托的客户账户。交易不在即空。
func (views *LabelTransactionViews) FindLabelTransactionParcelOwners(
	ctx context.Context,
	tenant domain.TenantID,
	transaction domain.LabelTransactionID,
) ([]ports.LabelParcelOwner, error) {
	owners, err := views.parcelOwners(ctx,
		`SELECT covered.parcel, owner.customer_account_id
		   FROM parcel_shipment.label_transaction established
		  CROSS JOIN LATERAL jsonb_array_elements_text(established.snapshot -> 'coveredParcels') AS covered(parcel)
		   `+labelParcelOwnerJoin("covered.parcel")+`
		  WHERE established.tenant_id = $1 AND established.label_transaction_id = $2`,
		tenant.String(), transaction.String())
	if err != nil {
		return nil, fmt.Errorf("find label transaction parcel owners: %w", err)
	}
	return owners, nil
}

// FindLabelManifestParcelOwners 交回一张渠道交接清单上的各件与它们所属委托的客户账户。清单不在即空。
func (views *LabelTransactionViews) FindLabelManifestParcelOwners(
	ctx context.Context,
	tenant domain.TenantID,
	manifest domain.LabelManifestID,
) ([]ports.LabelParcelOwner, error) {
	owners, err := views.parcelOwners(ctx,
		`SELECT entry.parcel, owner.customer_account_id
		   FROM parcel_shipment.label_manifest_entry entry
		   `+labelParcelOwnerJoin("entry.parcel")+`
		  WHERE entry.tenant_id = $1 AND entry.manifest_id = $2`,
		tenant.String(), manifest.String())
	if err != nil {
		return nil, fmt.Errorf("find label manifest parcel owners: %w", err)
	}
	return owners, nil
}

// FindParcelOwners 交回点名的各件所属委托的客户账户，逐件都有一行。
func (views *LabelTransactionViews) FindParcelOwners(
	ctx context.Context,
	tenant domain.TenantID,
	parcels []domain.DeclaredParcelID,
) ([]ports.LabelParcelOwner, error) {
	if len(parcels) == 0 {
		return nil, nil
	}
	values := make([]string, len(parcels))
	for index, parcel := range parcels {
		values[index] = parcel.String()
	}
	owners, err := views.parcelOwners(ctx,
		`SELECT named.parcel, owner.customer_account_id
		   FROM unnest($2::text[]) AS named(parcel)
		   `+labelParcelOwnerJoin("named.parcel"),
		tenant.String(), values)
	if err != nil {
		return nil, fmt.Errorf("find parcel owners: %w", err)
	}
	return owners, nil
}

func (views *LabelTransactionViews) parcelOwners(ctx context.Context, statement string, args ...any) ([]ports.LabelParcelOwner, error) {
	querier, err := views.db.ReadExecutor(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := querier.Query(ctx, statement, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var owners []ports.LabelParcelOwner
	for rows.Next() {
		var parcel string
		var account *string
		if err := rows.Scan(&parcel, &account); err != nil {
			return nil, err
		}
		owner := ports.LabelParcelOwner{}
		if owner.Parcel, err = domain.NewDeclaredParcelID(parcel); err != nil {
			return nil, err
		}
		if account != nil {
			if owner.Account, err = domain.NewCustomerAccountID(*account); err != nil {
				return nil, err
			}
			owner.Owned = true
		}
		owners = append(owners, owner)
	}
	return owners, rows.Err()
}

// visibleParcelsAmong 从一批包裹号里挑出落在看得见的客户账户上的那些。
func visibleParcelsAmong(ctx context.Context, querier bentopg.Querier, tenant domain.TenantID, parcels, accounts []string) (map[string]bool, error) {
	visible := map[string]bool{}
	if len(parcels) == 0 {
		return visible, nil
	}
	rows, err := querier.Query(ctx,
		`SELECT named.parcel
		   FROM unnest($2::text[]) AS named(parcel)
		  WHERE `+parcelExpressionOfVisibleCustomer("$1", "named.parcel", "$3"),
		tenant.String(), parcels, accounts)
	if err != nil {
		return nil, fmt.Errorf("visible parcels: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var parcel string
		if err := rows.Scan(&parcel); err != nil {
			return nil, fmt.Errorf("visible parcels: %w", err)
		}
		visible[parcel] = true
	}
	return visible, rows.Err()
}

// LabelDocumentVisible 答一份文件给不给这位读的人。两处会指着一个摘要：面单交易上的载荷记录（盖着它点名的那几件，没点名
// 即整笔覆盖的各件）与定局的渠道交接清单（盖着整张）。有一处指着它、而那一处盖着的件全都看得见，就给。
func (views *LabelTransactionViews) LabelDocumentVisible(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	digest domain.LabelDocumentDigest,
) (bool, error) {
	accounts, restricted := visibleAccountValues(scope)
	if !restricted {
		return true, nil
	}
	querier, err := views.db.ReadExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("label document visibility: %w", err)
	}
	var visible bool
	err = querier.QueryRow(ctx,
		`SELECT EXISTS (
		        SELECT 1
		          FROM parcel_shipment.label_transaction established
		         CROSS JOIN LATERAL jsonb_array_elements(established.snapshot -> 'labelDocuments') AS document
		         WHERE established.tenant_id = $1
		           AND document ->> 'digest' = $2
		           AND NOT EXISTS (
		               SELECT 1
		                 FROM jsonb_array_elements_text(
		                          CASE WHEN jsonb_typeof(document -> 'parcels') = 'array'
		                               THEN CASE WHEN jsonb_array_length(document -> 'parcels') > 0
		                                         THEN document -> 'parcels'
		                                         ELSE established.snapshot -> 'coveredParcels' END
		                               ELSE established.snapshot -> 'coveredParcels' END) AS covered(parcel)
		                WHERE NOT `+parcelExpressionOfVisibleCustomer("$1", "covered.parcel", "$3")+`))
		    OR EXISTS (
		        SELECT 1
		          FROM parcel_shipment.label_manifest manifest
		         WHERE manifest.tenant_id = $1
		           AND manifest.document_digest = $2
		           AND NOT EXISTS (
		               SELECT 1
		                 FROM parcel_shipment.label_manifest_entry entry
		                WHERE entry.tenant_id = $1
		                  AND entry.manifest_id = manifest.manifest_id
		                  AND NOT `+parcelExpressionOfVisibleCustomer("$1", "entry.parcel", "$3")+`))`,
		scope.TenantID().String(), digest.String(), accounts,
	).Scan(&visible)
	if err != nil {
		return false, fmt.Errorf("label document visibility: %w", err)
	}
	return visible, nil
}
