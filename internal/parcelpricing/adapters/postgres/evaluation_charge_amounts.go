package postgres

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

var _ ports.EvaluationChargeAmounts = (*Evaluations)(nil)

// ChargeAmountsOf 直接从快照里取费用行，不逐份重建评价：结算出记账凭证时一次要几万份，每份只要代码与金额两格。
//
// 仓储评价从某一版起才记每个代码各收多少；早先的只有代码清单，清单上只有一个代码时合计就是它的，几个代码的说不出各多少，不答。
func (repository *Evaluations) ChargeAmountsOf(
	ctx context.Context, tenant domain.TenantID, evaluations []string,
) (map[string][]ports.EvaluationChargeAmount, error) {
	amounts := map[string][]ports.EvaluationChargeAmount{}
	if len(evaluations) == 0 {
		return amounts, nil
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("evaluation charge amounts: %w", err)
	}
	rows, err := querier.Query(ctx, `
		SELECT evaluation.evaluation_id, line ->> 'code',
		       (CASE line ->> 'effect' WHEN 'DEDUCT' THEN '-' ELSE '' END
		        || (line #>> '{amount,amount,coefficient}') || 'e-' || (line #>> '{amount,amount,scale}'))::numeric::text
		  FROM parcel_pricing.evaluation AS evaluation
		 CROSS JOIN LATERAL jsonb_array_elements(
		       CASE WHEN jsonb_typeof(evaluation.snapshot -> 'chargeLines') = 'array' THEN evaluation.snapshot -> 'chargeLines'
		            ELSE '[]'::jsonb END) AS line
		 WHERE evaluation.tenant_id = $1 AND evaluation.evaluation_id = ANY($2::text[])
		UNION ALL
		SELECT warehouse.evaluation_id, charge ->> 'Code', charge ->> 'AmountMinor'
		  FROM parcel_pricing.warehouse_evaluation AS warehouse
		 CROSS JOIN LATERAL jsonb_array_elements(
		       CASE WHEN jsonb_typeof(warehouse.document -> 'Charges') = 'array' THEN warehouse.document -> 'Charges'
		            WHEN jsonb_array_length(jsonb_path_query_array(warehouse.document, '$.Codes[*]')) > 0
		             AND NOT jsonb_path_exists(warehouse.document, '$.Codes[*] ? (@ != $first)', jsonb_build_object('first', warehouse.document #> '{Codes,0}'))
		            THEN jsonb_build_array(jsonb_build_object('Code', warehouse.document #> '{Codes,0}', 'AmountMinor', warehouse.document -> 'TotalMinor'))
		            ELSE '[]'::jsonb END) AS charge
		 WHERE warehouse.tenant_id = $1 AND warehouse.evaluation_id = ANY($2::text[])`,
		tenant.String(), evaluations)
	if err != nil {
		return nil, fmt.Errorf("evaluation charge amounts: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var evaluation string
		var amount ports.EvaluationChargeAmount
		if err := rows.Scan(&evaluation, &amount.Code, &amount.Amount); err != nil {
			return nil, fmt.Errorf("evaluation charge amounts: %w", err)
		}
		amounts[evaluation] = append(amounts[evaluation], amount)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("evaluation charge amounts: %w", err)
	}
	return amounts, nil
}
