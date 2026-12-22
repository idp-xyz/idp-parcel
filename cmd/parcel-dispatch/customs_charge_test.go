package main

import (
	"context"
	"errors"
	"go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres/pcfixture"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	ccinbox "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/inbox"
	ccpartycommercial "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/partycommercial"
	ccpostgres "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	customsapp "go.idp.xyz/idp-parcel/internal/customscompliance/application"
	ccdomain "go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
	veinbox "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/inbox"
)

// 本文件证报关费从放行走到采购评价请求的整条线：外部结果经关务自己的接收编排落库并交信，信封经生产 wireDispatcher 一拍一拍投递；
// 协议登在 PC 真发布册、触发登在 SA 真触发册、由谁报关走与 parcel-api 同一只编排。放行夹具与 successive_customs_results_projection_test.go
// 共用，申报单元两件成员。证据只记 S。

const (
	brokerAgreementObject = "SYN-SUPPLIER-BROKER-01"
	customsFeeItem        = "SYN-FEE-ITEM-CUSTOMS-01"
)

// registerBrokerAgreement 登一份已生效的报关行协议：报关按给定的数量形收费。
func registerBrokerAgreement(t *testing.T, db *bentopg.DB, tenant string, form pcdomain.ChargeQuantityForm) {
	t.Helper()
	version := sellChainVersion(t, tenant, pcdomain.SupplierAgreementObject, brokerAgreementObject)
	agreement, err := pcdomain.NewSupplierAgreement(
		version,
		mustPC(t, pcdomain.NewPartyID, "SYN-PARTY-BROKER-01"),
		mustPC(t, pcdomain.NewLegalEntityReference, "SYN-LE-01"),
		mustPC(t, pcdomain.NewCommercialScopeReference, "SYN-SCOPE-01"),
		mustPC(t, pcdomain.NewPricingPlanReference, "SYN-PLAN-BROKER-01"),
		version.Effective(),
	)
	if err != nil {
		t.Fatalf("报关行协议正文：%v", err)
	}
	customs, err := pcdomain.NewChargedOccurrenceCondition(pcdomain.CustomsClearanceChargeReason, form)
	if err != nil {
		t.Fatal(err)
	}
	conditions, err := pcdomain.NewChargeOccurrenceConditions(customs)
	if err != nil {
		t.Fatal(err)
	}
	if agreement, err = agreement.WithChargeConditions(conditions); err != nil {
		t.Fatalf("报关行协议条件：%v", err)
	}
	publications, err := pcpostgres.NewCommercialPublications(db)
	if err != nil {
		t.Fatalf("PC 发布登记册：%v", err)
	}
	pcfixture.Supply(t, db, version.Tenant().String(), agreement.LegalEntity().String(), agreement.Supplier().String())
	mustWithinTX(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		if outcome, err := publications.SaveVersion(txCtx, version); err != nil || outcome != pcports.PublicationSaved {
			return errors.Join(err, errors.New("save agreement version: "+outcome.String()))
		}
		if outcome, err := publications.SaveSupplierAgreement(txCtx, agreement); err != nil || outcome != pcports.SupplierAgreementSaved {
			return errors.Join(err, errors.New("save agreement body: "+outcome.String()))
		}
		return nil
	})
}

func registerCustomsBuyTrigger(t *testing.T, db *bentopg.DB, tenant string) {
	t.Helper()
	triggers, err := sapostgres.NewBuyEvaluationTriggers(db)
	if err != nil {
		t.Fatalf("SA 触发册：%v", err)
	}
	customs, err := sadomain.NewBuyEvaluationTriggerRegistration(
		saValue(t, sadomain.NewOccurrenceReasonReference, pcdomain.CustomsClearanceChargeReason.String()), sadomain.BuyEvaluationTriggerOnOccurrenceFormed)
	if err != nil {
		t.Fatal(err)
	}
	if customs, err = customs.WithFeeItem(saValue(t, sadomain.NewFeeItemReference, customsFeeItem)); err != nil {
		t.Fatal(err)
	}
	mustWithinTX(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		effect, err := triggers.SaveBuyEvaluationTrigger(txCtx, saValue(t, sadomain.NewTenantID, tenant), customs, beatInstant())
		if err != nil || effect != saports.CatalogueRegistered {
			return errors.Join(err, errors.New("save buy evaluation trigger"))
		}
		return nil
	})
}

// stateHandling 写下由谁报关，编排与 parcel-api 那一口装的是同一只。
func stateHandling(t *testing.T, db *bentopg.DB, tenant, kind, agreement, reason string) customsapp.StateDeclarationHandlingResult {
	t.Helper()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	units, err := ccpostgres.NewDeclarationUnits(db)
	must(err)
	releases, err := ccpostgres.NewReleaseOutcomeView(db)
	must(err)
	handlings, err := ccpostgres.NewDeclarationHandlings(db)
	must(err)
	contents, err := pcpostgres.NewSupplierAgreementContents(db)
	must(err)
	agreements, err := ccpartycommercial.NewBrokerAgreementSource(contents)
	must(err)
	charges, err := ccpostgres.NewCustomsCharges(db)
	must(err)
	store, err := outbox.NewStore(db)
	must(err)
	handoff, err := ccpostgres.NewOutboxCustomsChargeHandoff(db, store, systemClock{})
	must(err)
	judge, err := customsapp.NewJudgeCustomsChargeHandler(customsapp.JudgeCustomsChargeDeps{
		Units: units, Releases: releases, Handlings: handlings, Agreements: agreements, Charges: charges, Handoff: handoff, Clock: systemClock{},
	})
	must(err)
	state, err := customsapp.NewStateDeclarationHandlingHandler(units, handlings, judge, systemClock{})
	must(err)
	var result customsapp.StateDeclarationHandlingResult
	mustWithinTX(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		var err error
		result, err = state.Handle(txCtx, customsapp.StateDeclarationHandlingCommand{
			TenantID: mustCC(t, ccdomain.NewTenantID, tenant), UnitID: externalResultUnit,
			Kind: kind, Agreement: agreement, Reason: reason, StatedBy: "OPERATOR/SYN-CLERK",
		})
		return err
	})
	if result.Outcome() != customsapp.DeclarationHandlingStated {
		t.Fatalf("写下由谁报关 = %s（%s %s）%v", result.Outcome(), result.Field(), result.Cause(), result.UndecidedCause())
	}
	return result
}

func textRows(t *testing.T, db *bentopg.DB, sql string, args ...any) []string {
	t.Helper()
	querier, err := db.ReadExecutor(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	rows, err := querier.Query(t.Context(), sql, args...)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	return got
}

// dispatchAll 打到发件箱里没有待投的为止：一封放行要经判断、发生项、请求好几拍。
func dispatchAll(t *testing.T, beat Beat, db *bentopg.DB) {
	t.Helper()
	for range 12 {
		if _, err := beat.DispatchOnce(t.Context()); err != nil {
			t.Fatalf("派发：%v", err)
		}
		if len(textRows(t, db, `SELECT event_type FROM bento.outbox WHERE event_type LIKE 'customs-compliance.%' AND status <> 'PUBLISHED'`)) == 0 {
			return
		}
	}
	t.Fatalf("关务的信封投不完：%v", textRows(t, db,
		`SELECT event_type || ' ' || status || ' ' || coalesce(failure_code, '-') FROM bento.outbox WHERE status <> 'PUBLISHED'`))
}

// Covers: dox/contexts/customs-compliance.md「报关费」、dox/contexts/settlement-accounting.md「供应商成本」——先写委托哪一家、后到全部放行：
// 放行信封判出一条报关收费发生项，结算按协议与放行那一刻发起恰一份采购评价，费用项目取触发册、主要范围取协议的商业范围；改成
// 自己报关，发生项失效，结算照它的新版本入账、不再另起一份。部分放行不形成。两侧各自手写的事件类型相等。
func TestAFullReleaseTurnsIntoABrokerCostEvaluation(t *testing.T) {
	if string(sainbox.CustomsChargeFormedEventType) != ccpostgres.CustomsChargeFormedEventType ||
		string(sainbox.CustomsChargeJudgedEventType) != ccpostgres.CustomsChargeJudgedEventType {
		t.Fatalf("事件类型两侧不等：%s / %s", sainbox.CustomsChargeFormedEventType, sainbox.CustomsChargeJudgedEventType)
	}
	if ccinbox.ExternalResultReceivedEventType != veinbox.ExternalResultReceivedEventType {
		t.Fatalf("外部结果的事件类型两个消费方写得不一样：%s / %s", ccinbox.ExternalResultReceivedEventType, veinbox.ExternalResultReceivedEventType)
	}
	fixture := newSuccessiveResultsFixture(t)
	tenant := fixture.identity.TenantID().String()
	registerBrokerAgreement(t, fixture.db, tenant, pcdomain.PerDeclarationQuantity)
	registerCustomsBuyTrigger(t, fixture.db, tenant)
	waiting := stateHandling(t, fixture.db, tenant, "ENTRUSTED", brokerAgreementObject, "")
	if judgement, _ := waiting.Judgement(); judgement.Standing != ccdomain.CustomsChargeAwaitingRelease {
		t.Fatalf("放行之前 = %s", judgement.Standing)
	}

	requireOutcome(t, fixture.receiveAndDispatch(t, fixture.releaseCommand(t, "SYN-RESULT-PARTIAL-01", ccdomain.PartialRelease, fixture.now.Add(-40*time.Minute))), customsapp.ResultRecorded)
	dispatchAll(t, fixture.beat, fixture.db)
	const occurrences = `SELECT validity_version || '|' || coalesce(revision_kind, '-') || '|' || quantity_form || '|' || agreement_ref || '|' || fact_basis
		FROM customs_compliance.customs_charge_occurrence WHERE tenant_id = $1 ORDER BY recorded_at, validity_version`
	if got := textRows(t, fixture.db, occurrences, tenant); len(got) != 0 {
		t.Fatalf("部分放行形成了报关费：%v", got)
	}

	released := fixture.now.Add(-20 * time.Minute).Truncate(time.Second)
	requireOutcome(t, fixture.receiveAndDispatch(t, fixture.releaseCommand(t, "SYN-RESULT-FULL-01", ccdomain.FullRelease, released)), customsapp.ResultRecorded)
	dispatchAll(t, fixture.beat, fixture.db)
	first := "V1|-|PER_DECLARATION|" + brokerAgreementObject + "/v1|SYN-RESULT-FULL-01"
	if got := textRows(t, fixture.db, occurrences, tenant); !reflect.DeepEqual(got, []string{first}) {
		t.Fatalf("报关收费发生项 = %v\nwant %s", got, first)
	}
	if got := textRows(t, fixture.db, `SELECT object_ref FROM customs_compliance.customs_charge_occurrence_member WHERE tenant_id = $1 ORDER BY object_ref`, tenant); !reflect.DeepEqual(got, []string{externalResultMemberOne, externalResultMemberTwo}) {
		t.Fatalf("成员 = %v", got)
	}
	const requests = `SELECT scope_ref || '|' || occurrence_reason || '|' || occurrence_version || '|' || fee_item || '|' || agreement_ref || '|' || purpose
		FROM settlement_accounting.evaluation_request WHERE tenant_id = $1 ORDER BY requested_at, request_id`
	request := "SYN-SCOPE-01|CUSTOMS_CLEARANCE|V1|" + customsFeeItem + "|" + brokerAgreementObject + "/v1|BUY_SUPPLIER_COST"
	if got := textRows(t, fixture.db, requests, tenant); !reflect.DeepEqual(got, []string{request}) {
		t.Fatalf("采购评价请求 = %v\nwant %s", got, request)
	}
	if got := textRows(t, fixture.db, `SELECT (occurred_at = $2)::text FROM settlement_accounting.evaluation_request WHERE tenant_id = $1`, tenant, released); !reflect.DeepEqual(got, []string{"true"}) {
		t.Fatalf("采购评价没按放行那一刻取价：%v", got)
	}

	own := stateHandling(t, fixture.db, tenant, "OWN", "", "SYN 这一批改为自己报")
	if judgement, _ := own.Judgement(); judgement.Standing != ccdomain.CustomsChargeOwnHandled {
		t.Fatalf("改成自己报 = %s", judgement.Standing)
	}
	dispatchAll(t, fixture.beat, fixture.db)
	if got := textRows(t, fixture.db, occurrences, tenant); len(got) != 2 || got[1] != "V2|INVALIDATED|PER_DECLARATION|"+brokerAgreementObject+"/v1|SYN-RESULT-FULL-01" {
		t.Fatalf("改成自己报之后 = %v", got)
	}
	if got := textRows(t, fixture.db, requests, tenant); len(got) != 1 {
		t.Fatalf("失效的一版又起了一份评价：%v", got)
	}
}

// Covers: dox/contexts/customs-compliance.md「报关费」——先全部放行、没人写过由谁报关：只记一句「还没写」，不形成；之后写下委托哪一家，
// 按件收费的协议一件一条，各起一份采购评价。
func TestStatingTheBrokerAfterTheReleaseFormsTheCharges(t *testing.T) {
	fixture := newSuccessiveResultsFixture(t)
	tenant := fixture.identity.TenantID().String()
	registerBrokerAgreement(t, fixture.db, tenant, pcdomain.PerPieceQuantity)
	registerCustomsBuyTrigger(t, fixture.db, tenant)
	requireOutcome(t, fixture.receiveAndDispatch(t, fixture.releaseCommand(t, "SYN-RESULT-FULL-01", ccdomain.FullRelease, fixture.now.Add(-20*time.Minute))), customsapp.ResultRecorded)
	dispatchAll(t, fixture.beat, fixture.db)
	if got := textRows(t, fixture.db, `SELECT standing || '|' || release_ref FROM customs_compliance.customs_charge_judgement WHERE tenant_id = $1`, tenant); !reflect.DeepEqual(got, []string{"HANDLER_NOT_STATED|SYN-RESULT-FULL-01"}) {
		t.Fatalf("放行了还没写由谁报关 = %v", got)
	}
	stated := stateHandling(t, fixture.db, tenant, "ENTRUSTED", brokerAgreementObject, "")
	if judgement, _ := stated.Judgement(); judgement.Standing != ccdomain.CustomsChargeFormed {
		t.Fatalf("写下之后 = %s", judgement.Standing)
	}
	dispatchAll(t, fixture.beat, fixture.db)
	if got := textRows(t, fixture.db, `SELECT count(*)::text || '|' || count(DISTINCT occurrence_id)::text FROM settlement_accounting.evaluation_request WHERE tenant_id = $1`, tenant); !reflect.DeepEqual(got, []string{"2|2"}) {
		t.Fatalf("两件各起一份采购评价，得 %v", got)
	}
}
