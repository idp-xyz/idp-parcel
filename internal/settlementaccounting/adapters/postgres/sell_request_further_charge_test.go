package postgres_test

import (
	"context"
	"slices"
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// Covers: 一份请求形成两笔费用，两本请求册都原样往返；同一份结论再记是重放，少一笔的是另有结论。按费用找包裹、按包裹取金额、退运费
// 与占用转换都认得出头一笔以外的那一笔。
func TestARequestKeepsEveryChargeItFormed(t *testing.T) {
	db, _, _, _ := directOperatingStack(t)
	charges, err := adapter.NewCustomerCharges(db)
	if err != nil {
		t.Fatal(err)
	}
	parcels, err := adapter.NewSellEvaluationRequests(db)
	if err != nil {
		t.Fatal(err)
	}
	shipments, err := adapter.NewShipmentSellEvaluationRequests(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant := saTenant(t, "tenant-a")
	record := sellEvaluationRequestRecord(t, "tenant-a", "SELLREQ-SYN-1", "SYN-PARCEL-1", domain.BillingMomentNetworkIntakeAdopted, sellRequestRecordedAt)
	shipment := ports.ShipmentSellEvaluationRequestRecord{
		Request: shipmentSellRequest(t), RecordedAt: sellRequestRecordedAt, State: domain.SellRequestSubmitted,
	}
	shipment.Key = ports.ShipmentSellEvaluationRequestKey{TenantID: tenant, Request: shipment.Request.ID()}
	ids := func(raw ...string) []domain.CustomerChargeID {
		var made []domain.CustomerChargeID
		for _, id := range raw {
			made = append(made, saValue(t, domain.NewCustomerChargeID, id))
		}
		return made
	}
	conclude := func(formed []domain.CustomerChargeID) domain.SellEvaluationRequestConclusion {
		conclusion, err := domain.NewFormedSellEvaluationRequestConclusion(formed[0], formed[1:]...)
		if err != nil {
			t.Fatal(err)
		}
		return conclusion
	}
	own, shared := ids("SYN-CHG-1", "SYN-CHG-1-2"), ids("SYN-CHG-S", "SYN-CHG-S-2")
	saWithin(t, db.Transactor(), t.Context(), func(ctx context.Context) error {
		for _, id := range append(slices.Clone(own), shared...) {
			if _, err := charges.SaveEstimated(ctx, tenant, estimatedCharge(t, id.String())); err != nil {
				return err
			}
		}
		if _, err := parcels.Save(ctx, record); err != nil {
			return err
		}
		_, err := shipments.Save(ctx, shipment)
		return err
	})
	for _, step := range []struct {
		own, shared []domain.CustomerChargeID
		want        ports.SellEvaluationRequestConclusionEffect
	}{
		{own, shared, ports.SellEvaluationRequestConcluded},
		{own, shared, ports.SellEvaluationRequestConclusionReplayed},
		{own[:1], shared[:1], ports.SellEvaluationRequestConcludedOtherwise},
	} {
		saWithin(t, db.Transactor(), t.Context(), func(ctx context.Context) error {
			effect, err := parcels.RecordConclusion(ctx, record.Key, conclude(step.own))
			if err != nil || effect != step.want {
				t.Fatalf("包裹那本 = %v err = %v，要 %v", effect, err, step.want)
			}
			effect, err = shipments.RecordConclusion(ctx, shipment.Key, conclude(step.shared))
			if err != nil || effect != step.want {
				t.Fatalf("委托那本 = %v err = %v，要 %v", effect, err, step.want)
			}
			return nil
		})
	}
	read, _, err := parcels.FindByID(t.Context(), record.Key)
	if err != nil || !slices.Equal(read.FormedCharges(), own) {
		t.Fatalf("包裹那本读回 %v err = %v", read.FormedCharges(), err)
	}
	readShipment, _, err := shipments.FindByID(t.Context(), shipment.Key)
	if err != nil || !slices.Equal(readShipment.FormedCharges(), shared) {
		t.Fatalf("委托那本读回 %v err = %v", readShipment.FormedCharges(), err)
	}

	facts, err := adapter.NewParcelDirectFacts(db)
	if err != nil {
		t.Fatal(err)
	}
	parcel := directRef(t, "SYN-PARCEL-1")
	for _, id := range []domain.CustomerChargeID{own[1], shared[1]} {
		if touched, err := facts.ParcelsOfCharge(t.Context(), tenant, id); err != nil || len(touched) != 1 || touched[0] != parcel {
			t.Errorf("%s 的包裹 = %v err = %v", id, touched, err)
		}
	}
	loaded, err := facts.LoadParcelDirectFacts(t.Context(), tenant, parcel)
	if err != nil || len(loaded.Estimates) != 4 {
		t.Errorf("预估金额 = %+v err = %v，要四笔", loaded.Estimates, err)
	}
	freight, err := adapter.NewParcelFreight(db)
	if err != nil {
		t.Fatal(err)
	}
	if owed, err := freight.LoadParcelFreight(t.Context(), tenant, parcel); err != nil || len(owed) != 4 {
		t.Errorf("该收的费用 = %+v err = %v，要四笔", owed, err)
	}
	conversions, err := adapter.NewPreAcceptanceConversions(db)
	if err != nil {
		t.Fatal(err)
	}
	if found, ok, err := conversions.ParcelOfCharge(t.Context(), tenant, own[1]); err != nil || !ok || found != parcel.String() {
		t.Errorf("占用转换按费用找到 %q %v err = %v", found, ok, err)
	}
}

// Covers: 重新称重后旧费用只结差额、另出一笔新费用：前后两代请求指着同一笔旧费用，金额只算一次；按重分摊只取最近那份评价。
func TestAReweighedParcelCountsItsKeptChargeOnceAndWeighsByTheLatestEvaluation(t *testing.T) {
	db, pool, _, _ := directOperatingStack(t)
	ctx := t.Context()
	seedCustomerCharge(t, pool, "tenant-1", "SYN-PARCEL-1", "SYN-CHG-A", "2026-11-20", true)
	mustExec(t, pool, ctx, `INSERT INTO settlement_accounting.customer_charge
			(tenant_id, charge_id, fee_item, evaluation_ref, settlement_currency, settlement_minor, original_currency, original_minor,
			 stage, formed_at, recorded_at)
		VALUES ('tenant-1', 'SYN-CHG-B', 'surcharge', 'eval-sell-2', 'CNY', 2900, 'CNY', 2900, 'ESTIMATED', $1, $1)`,
		time.Date(2026, 11, 21, 1, 0, 0, 0, time.UTC))
	mustExec(t, pool, ctx, `INSERT INTO settlement_accounting.sell_evaluation_request
			(tenant_id, request_id, parcel_id, account_id, settlement_currency, pricing_scope_id, billing_moment, source_fact_ref,
			 pricing_basis_at, recorded_at, state, customer_charge_id, previous_request_id, resume_basis, generation)
		SELECT tenant_id, 'sell-2', parcel_id, account_id, settlement_currency, pricing_scope_id, billing_moment, source_fact_ref,
		       pricing_basis_at, recorded_at, state, customer_charge_id, request_id, 'reweigh', 2
		  FROM settlement_accounting.sell_evaluation_request WHERE tenant_id = 'tenant-1'`)
	mustExec(t, pool, ctx, `INSERT INTO settlement_accounting.sell_evaluation_request_further_charge
		(tenant_id, request_id, ordinal, customer_charge_id) VALUES ('tenant-1', 'sell-2', 2, 'SYN-CHG-B')`)
	facts, err := adapter.NewParcelDirectFacts(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant, parcel := directTenantID(t, "tenant-1"), directRef(t, "SYN-PARCEL-1")
	amounts, err := facts.CustomerAmounts(ctx, tenant, parcel, false)
	if err != nil || len(amounts) != 2 {
		t.Errorf("金额 = %+v err = %v，要两笔", amounts, err)
	}
	evaluations, err := facts.ChargeEvaluations(ctx, tenant, []string{parcel.String()}, false)
	if got := evaluations[parcel.String()]; err != nil || !slices.Equal(got, []string{"eval-sell-2"}) {
		t.Errorf("评价 = %v err = %v，要最近那份", got, err)
	}
}
