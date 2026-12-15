package postgres

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

var _ ports.SupplierBillVersionRead = (*StatementCatalogue)(nil)

// SupplierBillVersions 读（供应商，账单号）标识的那份主张与它已接收的各版。
//
// 标识哪份主张先看供应商账单号册。册上没有时再认一种：接收口还没有账单号一格的那段时间，页面把主张标识生成为
// 「供应商/账单号」，这种主张不在账单号册上，但它就是这张账单——更正后重发要落回它，不能另立一份。只在它确有这家供应商
// 的接收行时才认，凭空拼出来的标识不算。各版按落库先后排，不带 LIMIT。
func (catalogue *StatementCatalogue) SupplierBillVersions(
	ctx context.Context,
	tenant domain.TenantID,
	supplier domain.SupplierPartyReference,
	number domain.SupplierBillNumber,
) (ports.SupplierBillVersions, error) {
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return ports.SupplierBillVersions{}, fmt.Errorf("read supplier bill versions: %w", err)
	}
	var claim string
	err = querier.QueryRow(ctx,
		`SELECT claim_id FROM settlement_accounting.supplier_bill_number
		  WHERE tenant_id = $1 AND supplier_ref = $2 AND bill_number = $3`,
		tenant.String(), supplier.String(), number.String(),
	).Scan(&claim)
	if errors.Is(err, pgx.ErrNoRows) {
		claim, err = supplier.String()+"/"+number.String(), nil
	}
	if err != nil {
		return ports.SupplierBillVersions{}, fmt.Errorf("read supplier bill versions: %w", err)
	}

	rows, err := querier.Query(ctx,
		`SELECT claim_version FROM settlement_accounting.supplier_bill_reception
		  WHERE tenant_id = $1 AND claim_id = $2 AND supplier_ref = $3
		  ORDER BY recorded_at, claim_version`,
		tenant.String(), claim, supplier.String(),
	)
	if err != nil {
		return ports.SupplierBillVersions{}, fmt.Errorf("read supplier bill versions: %w", err)
	}
	defer rows.Close()
	var versions []string
	for rows.Next() {
		var version string
		if err := rows.Scan(&version); err != nil {
			return ports.SupplierBillVersions{}, fmt.Errorf("read supplier bill versions: %w", err)
		}
		versions = append(versions, version)
	}
	if err := rows.Err(); err != nil {
		return ports.SupplierBillVersions{}, fmt.Errorf("read supplier bill versions: %w", err)
	}
	if len(versions) == 0 {
		// 号在册上却没有接收行不该出现；出现了也按新账单答，接收口自己会按账单号册判冲突。
		return ports.SupplierBillVersions{}, nil
	}
	return ports.SupplierBillVersions{Claim: claim, Versions: versions}, nil
}
