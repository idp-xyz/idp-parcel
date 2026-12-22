package main

import (
	"context"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	ppports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// 本文件对真库与生产路由表证按终局计收：签收确认全额，撤销签收冲回到零，没签收的终局按租户登的比例收，没登就停在未配置。

type finalRateRig struct {
	db     *bentopg.DB
	store  *outbox.Store
	beat   Beat
	finals *pspostgres.FinalOutcomes
	rates  *sapostgres.ChargeConfirmationConditions
	tenant sadomain.TenantID
	sent   int
}

func newFinalRateRig(t *testing.T) *finalRateRig {
	t.Helper()
	beat, db, store := wiredBeat(t)
	rig := &finalRateRig{db: db, store: store, beat: beat, tenant: saValue(t, sadomain.NewTenantID, demoTenant)}
	seedConfirmingTenant(t, db, rig.tenant)
	var err error
	if rig.finals, err = pspostgres.NewFinalOutcomes(db); err != nil {
		t.Fatal(err)
	}
	if rig.rates, err = sapostgres.NewChargeConfirmationConditions(db); err != nil {
		t.Fatal(err)
	}
	evaluations, err := pppostgres.NewEvaluations(db)
	if err != nil {
		t.Fatal(err)
	}
	handoff, err := pppostgres.NewOutboxEvaluationHandoff(db, store, systemClock{})
	if err != nil {
		t.Fatal(err)
	}
	evaluation := sellChargeEvaluation(t, "SYN-EVAL-SELL-CONFIRM", "SELLREQ-SYN-CONFIRM", "SYN-PARCEL-01", sellChargeCard(t, "REMOTE_AREA_SURCHARGE"))
	mustWithinTX(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		if _, err := evaluations.Save(txCtx, evaluation); err != nil {
			return err
		}
		return handoff.HandOffEvaluation(txCtx, ppports.EvaluationHandoffIntent{Evaluation: evaluation})
	})
	if _, err := beat.DispatchOnce(t.Context()); err != nil {
		t.Fatal(err)
	}
	return rig
}

func (rig *finalRateRig) announce(t *testing.T, event string, key psports.FinalAdoptionKey) {
	t.Helper()
	rig.sent++
	id := "final-rate-" + string(rune('0'+rig.sent))
	kind := sainbox.FinalOutcomeFormedEventType
	if event == "revoked" {
		kind = sainbox.FinalOutcomeRevokedEventType
	}
	enqueueForBeat(t, rig.db, rig.store, id, kind,
		`{"tenantId":"`+demoTenant+`","parcel":"SYN-PARCEL-01","kind":"`+key.Kind.String()+`","version":"`+key.Version.String()+`"}`)
	if _, err := rig.beat.DispatchOnce(t.Context()); err != nil {
		t.Fatal(err)
	}
	if status := outboxStatus(t, rig.db, id); status != "PUBLISHED" {
		t.Fatalf("%s %s status = %q；失败码 = %q", event, key.Kind, status, recordedFailureCode(t, rig.db, id))
	}
}

func (rig *finalRateRig) reach(t *testing.T, kind psdomain.ResponsibilityOutcomeKind) psports.FinalAdoptionKey {
	t.Helper()
	key := effectiveDeliveryFinalKey(t, "SYN-PARCEL-01")
	key.Kind = kind
	record := effectiveDeliveryFinalRecord(t, key)
	mustWithinTX(t, rig.db.Transactor(), t.Context(), func(txCtx context.Context) error {
		_, err := rig.finals.Save(txCtx, record)
		return err
	})
	rig.announce(t, "formed", key)
	return key
}

func (rig *finalRateRig) revoke(t *testing.T, key psports.FinalAdoptionKey) {
	t.Helper()
	version, _ := psdomain.NewFinalOutcomeVersionID("SYN-FIN-1")
	mustWithinTX(t, rig.db.Transactor(), t.Context(), func(txCtx context.Context) error {
		_, err := rig.finals.RevokeCurrentFinal(txCtx, psports.FinalOutcomeRevocation{
			Key: key, FinalVersion: version, Reason: "SYN-REASON", RevokedAt: time.Now(), RecordedAt: time.Now(),
		})
		return err
	})
	rig.announce(t, "revoked", key)
}

func (rig *finalRateRig) register(t *testing.T, outcome string, rateBps int) {
	t.Helper()
	rate, err := sadomain.NewFinalOutcomeChargeRate(saValue(t, sadomain.NewFeeItemReference, "SYN-FEE-ITEM-FREIGHT"),
		saValue(t, sadomain.UndeliveredFinalBasis, outcome), rateBps, "SYN-CLAUSE-08")
	if err != nil {
		t.Fatal(err)
	}
	mustWithinTX(t, rig.db.Transactor(), t.Context(), func(txCtx context.Context) error {
		_, err := rig.rates.SaveFinalOutcomeChargeRate(txCtx, rig.tenant, rate, time.Now())
		return err
	})
}

// charge 是这笔费用的阶段、原额与连同调整的净额。
func (rig *finalRateRig) charge(t *testing.T) (stage string, gross, net int64) {
	t.Helper()
	querier, err := rig.db.ReadExecutor(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if err := querier.QueryRow(t.Context(), `
		SELECT charge.stage, charge.settlement_minor, (charge.settlement_minor + COALESCE((
		       SELECT SUM(CASE direction WHEN 'DEBIT' THEN settlement_minor ELSE -settlement_minor END)
		         FROM settlement_accounting.charge_adjustment AS adjustment
		        WHERE adjustment.tenant_id = charge.tenant_id AND adjustment.charge_id = charge.charge_id), 0))::bigint
		  FROM settlement_accounting.customer_charge AS charge WHERE charge.charge_id = 'SELLCC-SELLREQ-SYN-CONFIRM'`).
		Scan(&stage, &gross, &net); err != nil {
		t.Fatal(err)
	}
	return stage, gross, net
}

func (rig *finalRateRig) mustCharge(t *testing.T, step, stage string, of func(gross int64) int64) {
	t.Helper()
	gotStage, gross, net := rig.charge(t)
	if gotStage != stage || net != of(gross) {
		t.Fatalf("%s：%s 净额 %d（原额 %d），want %s %d", step, gotStage, net, gross, stage, of(gross))
	}
}

func whole(gross int64) int64    { return gross }
func nothing(int64) int64        { return 0 }
func halfOf(gross int64) int64   { return (gross + 1) / 2 }
func oneFifth(gross int64) int64 { return (gross*2 + 5) / 10 }

// Covers: 签收确认全额；撤销冲回到零；改成退运而没登比例的停在零；登了比例之后按它补收；同一封重到不再多记。
func TestARevokedDeliveryIsReversedAndAReturnIsChargedAtTheTenantsRate(t *testing.T) {
	rig := newFinalRateRig(t)
	delivered := rig.reach(t, psdomain.EffectiveDeliveryOutcome)
	rig.mustCharge(t, "签收", "CONFIRMED", whole)
	rig.revoke(t, delivered)
	rig.mustCharge(t, "撤销签收", "CONFIRMED", nothing)
	rig.announce(t, "revoked", delivered)
	rig.mustCharge(t, "撤销重到", "CONFIRMED", nothing)
	returned := rig.reach(t, psdomain.ReturnCompletedOutcome)
	rig.mustCharge(t, "退运而没登比例", "CONFIRMED", nothing)
	rig.register(t, "RETURN_COMPLETED", 5000)
	rig.announce(t, "formed", returned)
	rig.mustCharge(t, "按五成收", "CONFIRMED", halfOf)
	// 之后改比例不动已经到过的终局。
	rig.register(t, "RETURN_COMPLETED", 0)
	rig.announce(t, "formed", returned)
	rig.mustCharge(t, "改比例之后", "CONFIRMED", halfOf)
}

// Covers: 没签收就丢失——没登比例时费用保持预估、确认条件指名缺哪一种；登了之后确认并当场调到比例。
func TestALostParcelStaysEstimatedUntilTheTenantRegistersItsRate(t *testing.T) {
	rig := newFinalRateRig(t)
	lost := rig.reach(t, psdomain.ParcelLostOutcome)
	rig.mustCharge(t, "丢失而没登比例", "ESTIMATED", whole)
	charge, item := saValue(t, sadomain.NewCustomerChargeID, "SELLCC-SELLREQ-SYN-CONFIRM"), saValue(t, sadomain.NewFeeItemReference, "SYN-FEE-ITEM-FREIGHT")
	condition, _, err := rig.rates.LoadConfirmationCondition(t.Context(), rig.tenant, charge, item)
	if err != nil || condition.Met || condition.Gap != sapostgres.FinalOutcomeRateAbsent+"PARCEL_LOST" {
		t.Fatalf("条件 = %+v err = %v，要指名缺丢失的比例", condition, err)
	}
	rig.register(t, "PARCEL_LOST", 2000)
	rig.announce(t, "formed", lost)
	rig.mustCharge(t, "登了两成", "CONFIRMED", oneFifth)
}

// Covers: 不等签收就能确认的费用项目，签收撤销时回到原额而不是退掉。
func TestRevokingADeliveryDoesNotReverseAChargeThatNeverAwaitedIt(t *testing.T) {
	rig := newFinalRateRig(t)
	delivered := rig.reach(t, psdomain.EffectiveDeliveryOutcome)
	mustWithinTX(t, rig.db.Transactor(), t.Context(), func(txCtx context.Context) error {
		executor, err := rig.db.RequireExecutor(txCtx)
		if err != nil {
			return err
		}
		_, err = executor.Exec(txCtx, `UPDATE settlement_accounting.charge_confirmation_condition SET required_basis_kind = 'WAREHOUSE_WORK_OCCURRED'`)
		return err
	})
	rig.revoke(t, delivered)
	rig.mustCharge(t, "不等签收的项目撤销签收", "CONFIRMED", whole)
}

// Covers: 客户已照单付清之后撤销签收——冲减照记，差额成为客户可用余额，不因账面为负卡住整条链。
func TestRevokingADeliveryTheCustomerAlreadyPaidForLeavesABalance(t *testing.T) {
	rig := newFinalRateRig(t)
	delivered := rig.reach(t, psdomain.EffectiveDeliveryOutcome)
	mustWithinTX(t, rig.db.Transactor(), t.Context(), func(txCtx context.Context) error {
		executor, err := rig.db.RequireExecutor(txCtx)
		if err != nil {
			return err
		}
		if _, err := executor.Exec(txCtx, `
			INSERT INTO settlement_accounting.customer_statement
			       (tenant_id, statement_number, account_id, period_ref, currency, total_minor, content_digest, lines, adjustment_lines, published_at, recorded_at)
			SELECT tenant_id, 'SYN-STMT-1', settlement_account_id, 'SYN-PERIOD', settlement_currency, settlement_minor, 'digest',
			       jsonb_build_array(jsonb_build_object('charge', charge_id, 'amount_minor', settlement_minor)), '[]'::jsonb, now(), now()
			  FROM settlement_accounting.customer_charge WHERE stage = 'CONFIRMED'`); err != nil {
			return err
		}
		_, err = executor.Exec(txCtx, `
			INSERT INTO settlement_accounting.settlement_application
			       (tenant_id, application_id, fact_id, currency, fact_minor, applied_minor, allocations, basis, applied_at, content_digest, recorded_at)
			SELECT tenant_id, 'SYN-APP-1', 'SYN-RECEIPT-1', settlement_currency, settlement_minor, settlement_minor,
			       jsonb_build_array(jsonb_build_object('mapping', 'm', 'targetKind', 'STATEMENT', 'target', 'SYN-STMT-1',
			                                            'direction', 'DEBIT', 'amountMinor', settlement_minor)),
			       'SYN-BASIS', now(), 'digest', now()
			  FROM settlement_accounting.customer_charge WHERE stage = 'CONFIRMED'`)
		return err
	})
	balances := func() (posted, unsettled int64) {
		t.Helper()
		querier, err := rig.db.ReadExecutor(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if err := querier.QueryRow(t.Context(), `SELECT posted_minor, unsettled_minor FROM settlement_accounting.operational_balance`).
			Scan(&posted, &unsettled); err != nil {
			t.Fatal(err)
		}
		return posted, unsettled
	}
	rig.revoke(t, delivered)
	rig.mustCharge(t, "付清之后撤销签收", "CONFIRMED", nothing)
	// 这里没有种收款事实，入账净额是「零减已核销再加冲减」：恰为零才说明冲减的那一段归进了余额。
	if posted, unsettled := balances(); posted != 0 || unsettled != 0 {
		t.Fatalf("余额 = %d/%d, want 0/0", posted, unsettled)
	}
}
