package main

import (
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/inbox"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	ccinbox "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/inbox"
	ccpartycommercial "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/partycommercial"
	ccpostgres "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	ccapplication "go.idp.xyz/idp-parcel/internal/customscompliance/application"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	sacustoms "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/customscompliance"
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
)

// customsChargeOnResultUndecidedSentinels 是 CC 外部结果已收 → 判报关费这一路的未决哨兵：结果、单元、协议或册读写不动，都是续办。
// 不是放行、没写由谁报关、协议没写怎么收费都是答案，入账；写下或改写由谁报关时由登记口当场重判。
var customsChargeOnResultUndecidedSentinels = []error{
	ccapplication.ErrCustomsChargeUndecided,
}

// customsChargeOnResultConsumer 装放行到达时判报关费的那一路。与 parcel-api 登记由谁报关时用的是同一只编排。
func customsChargeOnResultConsumer(
	db *bentopg.DB, outboxStore *outbox.Store, inboxStore *inbox.Store, clock systemClock,
) (dispatch.Consumer, error) {
	fail := func(what string, err error) (dispatch.Consumer, error) {
		return nil, fmt.Errorf("parcel-dispatch: customs charge on result: %s: %w", what, err)
	}
	units, err := ccpostgres.NewDeclarationUnits(db)
	if err != nil {
		return fail("declaration units", err)
	}
	releases, err := ccpostgres.NewReleaseOutcomeView(db)
	if err != nil {
		return fail("release outcomes", err)
	}
	handlings, err := ccpostgres.NewDeclarationHandlings(db)
	if err != nil {
		return fail("declaration handlings", err)
	}
	contents, err := pcpostgres.NewSupplierAgreementContents(db)
	if err != nil {
		return fail("supplier agreements", err)
	}
	agreements, err := ccpartycommercial.NewBrokerAgreementSource(contents)
	if err != nil {
		return fail("broker agreements", err)
	}
	charges, err := ccpostgres.NewCustomsCharges(db)
	if err != nil {
		return fail("customs charges", err)
	}
	handoff, err := ccpostgres.NewOutboxCustomsChargeHandoff(db, outboxStore, clock)
	if err != nil {
		return fail("handoff", err)
	}
	judge, err := ccapplication.NewJudgeCustomsChargeHandler(ccapplication.JudgeCustomsChargeDeps{
		Units: units, Releases: releases, Handlings: handlings, Agreements: agreements, Charges: charges, Handoff: handoff, Clock: clock,
	})
	if err != nil {
		return fail("judge", err)
	}
	results, err := ccpostgres.NewExternalResults(db)
	if err != nil {
		return fail("external results", err)
	}
	onResult, err := ccapplication.NewJudgeCustomsChargeOnResultHandler(results, judge)
	if err != nil {
		return fail("judge on result", err)
	}
	consumer, err := ccinbox.NewCustomsChargeConsumer(db.Transactor(), inboxStore, onResult)
	if err != nil {
		return fail("consumer", err)
	}
	return consumer, nil
}

// customsChargeSettlementUndecidedSentinels 是报关收费进结算那三路共用的未决哨兵：发生项或单元还读不回、编排停在依赖上。回读与键
// 对不上、译不过去不在名单里，落 publish_failed 等人看。
var customsChargeSettlementUndecidedSentinels = []error{
	sacustoms.ErrCustomsChargeNotVisible,
	sacustoms.ErrCustomsChargeCostUndecided,
}

// buyEvaluationOnCustomsChargeConsumer 接「报关收费发生项已形成」→ 结算发起采购评价。触发编排与运输收费那一路是同一只：触发册按
// CUSTOMS_CLEARANCE 找费用项目，协议的价卡按放行那一刻取。
func buyEvaluationOnCustomsChargeConsumer(
	db *bentopg.DB, outboxStore *outbox.Store, inboxStore *inbox.Store, clock systemClock,
) (dispatch.Consumer, error) {
	trigger, err := buyEvaluationOnOccurrenceTrigger(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	charges, err := ccpostgres.NewCustomsCharges(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customs charges for buy evaluation: %w", err)
	}
	direct, err := directOperatingNotifier(db, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: direct operating results: %w", err)
	}
	processing, err := sacustoms.NewRequestOnCustomsChargeFormedAdapter(charges, trigger, direct)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: buy evaluation on customs charge: %w", err)
	}
	consumer, err := sainbox.NewCustomsChargeFormedConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: buy evaluation on customs charge consumer: %w", err)
	}
	return consumer, nil
}

// supplierCostWithdrawalOnCustomsChargeConsumer 接同一封信的另一路：失效版本撤下依它形成的预期成本。
func supplierCostWithdrawalOnCustomsChargeConsumer(db *bentopg.DB, inboxStore *inbox.Store, clock systemClock) (dispatch.Consumer, error) {
	withdrawal, err := supplierCostWithdrawal(db, clock)
	if err != nil {
		return nil, err
	}
	charges, err := ccpostgres.NewCustomsCharges(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customs charges for supplier cost withdrawal: %w", err)
	}
	processing, err := sacustoms.NewWithdrawOnCustomsChargeInvalidatedAdapter(charges, withdrawal)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: supplier cost withdrawal on customs charge: %w", err)
	}
	consumer, err := sainbox.NewCustomsChargeInvalidatedConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: supplier cost withdrawal on customs charge consumer: %w", err)
	}
	return consumer, nil
}

// directOperatingOnCustomsChargeJudgedConsumer 接「报关费判断换了答案」→ 重算那个申报单元载着的每一件。
func directOperatingOnCustomsChargeJudgedConsumer(db *bentopg.DB, inboxStore *inbox.Store, clock systemClock) (dispatch.Consumer, error) {
	units, err := ccpostgres.NewDeclarationUnits(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: declaration units for direct operating: %w", err)
	}
	direct, err := directOperatingNotifier(db, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: direct operating results: %w", err)
	}
	processing, err := sacustoms.NewRederiveOnCustomsChargeJudgedAdapter(units, direct)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: rederive on judged customs charge: %w", err)
	}
	consumer, err := sainbox.NewCustomsChargeJudgedConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: rederive on judged customs charge consumer: %w", err)
	}
	return consumer, nil
}
