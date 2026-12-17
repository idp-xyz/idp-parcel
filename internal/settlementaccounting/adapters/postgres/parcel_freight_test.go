package postgres_test

import (
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// Covers: 退运费按的是这一件此刻还作数的客户费用——调整算进净额，被替掉的不算，没确认的与整票计的照实标出来，由计算那一侧说
// 不清算不了；别的件与他租户的不混进来。
func TestParcelFreightReadsWhatTheCustomerOwesForThisParcelNow(t *testing.T) {
	db, pool, _, _ := directOperatingStack(t)
	ctx, at := t.Context(), time.Date(2026, 11, 20, 1, 0, 0, 0, time.UTC)
	seedCustomerCharge(t, pool, "tenant-1", "SYN-PARCEL-1", "SYN-CHG-A", "2026-11-20", true)
	// 重新称重之后补的一笔接在第一笔之后，有效送达另计一笔。
	for _, charge := range []struct{ id, moment, previous string }{{"SYN-CHG-C", "NETWORK_INTAKE_ADOPTED", "sell-SYN-CHG-A"}, {"SYN-CHG-B", "EFFECTIVE_DELIVERY_FINALIZED", ""}} {
		mustExec(t, pool, ctx, `INSERT INTO settlement_accounting.customer_charge
				(tenant_id, charge_id, fee_item, evaluation_ref, settlement_currency, settlement_minor, original_currency, original_minor,
				 stage, formed_at, recorded_at)
			VALUES ('tenant-1', $1, 'freight', 'eval-sell', 'CNY', 10000, 'CNY', 10000, 'ESTIMATED', $2, $2)`, charge.id, at)
		mustExec(t, pool, ctx, `INSERT INTO settlement_accounting.sell_evaluation_request
				(tenant_id, request_id, parcel_id, account_id, settlement_currency, pricing_scope_id,
				 billing_moment, source_fact_ref, pricing_basis_at, recorded_at, state, customer_charge_id,
				 previous_request_id, resume_basis, generation)
			VALUES ('tenant-1', 'sell-' || $1::text, 'SYN-PARCEL-1', 'SYN-ACCOUNT', 'CNY', 'SYN-SCOPE', $3, 'fact', $2, $2,
			        'FORMED', $1, NULLIF($4, ''), CASE WHEN $4 <> '' THEN 'reweigh' END, CASE WHEN $4 <> '' THEN 2 ELSE 1 END)`,
			charge.id, at, charge.moment, charge.previous)
	}
	seedCustomerCharge(t, pool, "tenant-1", "SYN-PARCEL-2", "SYN-CHG-OTHER", "2026-11-20", true)
	mustExec(t, pool, ctx, `INSERT INTO settlement_accounting.customer_charge_supersession
		(tenant_id, charge_id, superseded_by_charge_id, recorded_at) VALUES ('tenant-1', 'SYN-CHG-C', 'SYN-CHG-B', $1)`, at)
	mustExec(t, pool, ctx, `INSERT INTO settlement_accounting.charge_adjustment
			(tenant_id, adjustment_id, charge_id, kind, direction, evaluation_ref, authorization_ref,
			 original_currency, original_minor, settlement_currency, settlement_minor, formed_at, recorded_at)
		VALUES ('tenant-1', 'SYN-ADJ-1', 'SYN-CHG-A', 'PRICING_CORRECTION', 'DEBIT', 'SYN-EVAL', NULL, 'CNY', 1500, 'CNY', 1500, $1, $1),
		       ('tenant-1', 'SYN-ADJ-2', 'SYN-CHG-A', 'COMMERCIAL_CONCESSION', 'CREDIT', NULL, 'SYN-AUTH', 'CNY', 400, 'CNY', 400, $1, $1)`, at)
	mustExec(t, pool, ctx, `INSERT INTO settlement_accounting.customer_charge
			(tenant_id, charge_id, fee_item, evaluation_ref, settlement_currency, settlement_minor, original_currency, original_minor,
			 stage, formed_at, recorded_at)
		VALUES ('tenant-1', 'SYN-CHG-SHIP', 'handling', 'eval-ship', 'CNY', 9001, 'CNY', 9001, 'ESTIMATED', $1, $1)`, at)
	mustExec(t, pool, ctx, `INSERT INTO settlement_accounting.shipment_sell_evaluation_request
			(tenant_id, request_id, shipment_id, member_ids, account_id, settlement_currency, pricing_scope_id, pricing_scope_ids,
			 billing_moment, source_fact_ref, pricing_basis_at, recorded_at, state, customer_charge_id, generation)
		VALUES ('tenant-1', 'ship-req', 'SYN-SHIPMENT', ARRAY['SYN-PARCEL-2', 'SYN-PARCEL-1'], 'SYN-ACCOUNT', 'CNY', 'SYN-SCOPE',
		        ARRAY['SYN-SCOPE'], 'SHIPMENT_MEMBERS_INTAKE_ADOPTED', 'fact', $1, $1, 'FORMED', 'SYN-CHG-SHIP', 1)`, at)

	freight, err := adapter.NewParcelFreight(db)
	if err != nil {
		t.Fatal(err)
	}
	charges, err := freight.LoadParcelFreight(ctx, directTenantID(t, "tenant-1"), directRef(t, "SYN-PARCEL-1"))
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]domain.FreightCharge{}
	for _, charge := range charges {
		got[charge.Charge.String()] = charge
	}
	freightItem, handling := saValue(t, domain.NewFeeItemReference, "freight"), saValue(t, domain.NewFeeItemReference, "handling")
	for id, want := range map[string]domain.FreightCharge{
		"SYN-CHG-A":    {FeeItem: freightItem, Currency: "CNY", NetMinor: 11100, Confirmed: true, SharedCount: 1},
		"SYN-CHG-B":    {FeeItem: freightItem, Currency: "CNY", NetMinor: 10000, SharedCount: 1},
		"SYN-CHG-SHIP": {FeeItem: handling, Currency: "CNY", NetMinor: 9001, SharedCount: 2},
	} {
		want.Charge = saValue(t, domain.NewCustomerChargeID, id)
		if got[id] != want {
			t.Errorf("%s = %+v，want %+v", id, got[id], want)
		}
	}
	if len(charges) != 3 {
		t.Fatalf("读出 %d 笔：%+v", len(charges), charges)
	}
	if foreign, err := freight.LoadParcelFreight(ctx, directTenantID(t, "tenant-2"), directRef(t, "SYN-PARCEL-1")); err != nil || len(foreign) != 0 {
		t.Fatalf("他租户读到 %d 笔 err=%v", len(foreign), err)
	}
}
