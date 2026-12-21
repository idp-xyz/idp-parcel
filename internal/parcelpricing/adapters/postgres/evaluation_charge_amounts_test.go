package postgres_test

import (
	"reflect"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: 按评价标识一次读费用行——减收为负、金额不丢位；仓储评价记了逐代码金额的照读，早先只有代码清单的，单一代码取合计、几个代码
// 说不出各多少就不答；没有费用行的评价与别的租户的评价不在答复里。
func TestChargeAmountsOfManyEvaluationsReadBothKinds(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	evaluations, err := adapter.NewEvaluations(db)
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range [][]string{
		{"EV-1", "tenant-a", `{"chargeLines":[
			{"code":"FREIGHT","effect":"ADD","amount":{"amount":{"coefficient":"123456789012345678901","scale":4},"currency":"CNY"}},
			{"code":"DISCOUNT","effect":"DEDUCT","amount":{"amount":{"coefficient":"150","scale":2},"currency":"CNY"}}]}`},
		{"EV-NONE", "tenant-a", `{"chargeLines":null}`},
		{"EV-OTHER", "tenant-b", `{"chargeLines":[{"code":"FREIGHT","effect":"ADD","amount":{"amount":{"coefficient":"1","scale":0},"currency":"CNY"}}]}`},
	} {
		if _, err := pool.Exec(t.Context(), `INSERT INTO parcel_pricing.evaluation
			(evaluation_id, tenant_id, status, semantic_digest, plan_content_digest, canonicalization, snapshot)
			VALUES ($1, $2, 'COMPLETED', 'd', 'd', 'c', $3)`, row[0], row[1], row[2]); err != nil {
			t.Fatal(err)
		}
	}
	for _, row := range [][]string{
		{"WH-NEW", `{"TotalMinor":500,"Codes":["PICK","PICK","STORE"],"Charges":[{"Code":"PICK","AmountMinor":300},{"Code":"STORE","AmountMinor":200}]}`},
		{"WH-SOLE", `{"TotalMinor":400,"Codes":["PICK","PICK"],"Charges":null}`},
		{"WH-MIXED", `{"TotalMinor":400,"Codes":["PICK","STORE"]}`},
	} {
		if _, err := pool.Exec(t.Context(), `INSERT INTO parcel_pricing.warehouse_evaluation
			(tenant_id, evaluation_id, occurrence_id, version, plan_id, status, total_minor, currency, document)
			VALUES ('tenant-a', $1, 'SYN-OCC', 1, 'SYN-PLAN', 'COMPLETED', 1, 'CNY', $2)`, row[0], row[1]); err != nil {
			t.Fatal(err)
		}
	}
	found, err := evaluations.ChargeAmountsOf(t.Context(), evaluationValue(t, domain.NewTenantID, "tenant-a"),
		[]string{"EV-1", "EV-NONE", "EV-OTHER", "EV-ABSENT", "WH-NEW", "WH-SOLE", "WH-MIXED"})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][]ports.EvaluationChargeAmount{
		"EV-1":    {{Code: "FREIGHT", Amount: "12345678901234567.8901"}, {Code: "DISCOUNT", Amount: "-1.50"}},
		"WH-NEW":  {{Code: "PICK", Amount: "300"}, {Code: "STORE", Amount: "200"}},
		"WH-SOLE": {{Code: "PICK", Amount: "400"}},
	}
	if !reflect.DeepEqual(found, want) {
		t.Fatalf("读到 %+v\n要 %+v", found, want)
	}
}
