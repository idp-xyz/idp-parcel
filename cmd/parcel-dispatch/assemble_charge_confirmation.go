package main

import (
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/inbox"
	"go.idp.xyz/idp-bento-go/postgres/outbox"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch"

	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
	saparcelshipment "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelshipment"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
)

// confirmationBasisOnFinalOutcomeUndecidedSentinels 是 PS 终局信封 → SA 记确认依据并按时点确认这一路的未决哨兵
// （ADR-0336 决定二）。终局读不回是可见性滞后；记依据或确认停在依赖上是续办。确认条件与确认事实没登是答案，处理方入账，
// 到不了这里。
var confirmationBasisOnFinalOutcomeUndecidedSentinels = []error{
	saparcelshipment.ErrFinalOutcomeNotVisible,
	saparcelshipment.ErrConfirmOnBasisUndecided,
}

// chargeConfirmationOnBasis 装「记依据并按时点确认」：确认编排本体与 parcel-api 的 buildSettlementOrchestrations 接的是
// 同一组册与同一只确认信封交接，时点门也是同一道——两个进程各装一份，答案不因从哪个进程进来而不同。
func chargeConfirmationOnBasis(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	clock systemClock,
) (*saapplication.ConfirmChargeOnBasisHandler, error) {
	charges, err := sapostgres.NewCustomerCharges(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customer charges for confirmation: %w", err)
	}
	conditions, err := sapostgres.NewChargeConfirmationConditions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: confirmation conditions: %w", err)
	}
	catalogues, err := sapostgres.NewSettlementCatalogues(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: settlement catalogues for confirmation: %w", err)
	}
	handoff, err := sapostgres.NewOutboxChargeConfirmationHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: charge confirmation handoff: %w", err)
	}
	attributionForms, err := sapostgres.NewChargeAttributions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: charge attributions: %w", err)
	}
	arrangements, err := sapostgres.NewStatementArrangements(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: statement arrangements: %w", err)
	}
	attributions, err := saapplication.NewJudgeChargeAttributionHandler(attributionForms, arrangements)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: judge charge attribution: %w", err)
	}
	occupation, err := occupationConversion(db, clock)
	if err != nil {
		return nil, err
	}
	supersessions, err := sapostgres.NewChargeSupersessions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: charge supersessions for confirmation: %w", err)
	}
	confirm, err := saapplication.NewConfirmChargeHandler(saapplication.ConfirmChargeDeps{
		Charges: charges, Conditions: conditions, Facts: catalogues, Attributions: attributions,
		Downstream: handoff, Occupation: occupation, Clock: clock, Supersessions: supersessions, ChargeLock: charges,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: confirm charge: %w", err)
	}
	direct, err := directOperatingNotifier(db, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: direct operating results: %w", err)
	}
	confirm.NoticeDirectOperating(direct)
	adjust, err := chargeAdjustmentHandler(db, clock)
	if err != nil {
		return nil, err
	}
	confirm.SettleFinalOutcomes(adjust)
	momentStore, err := sapostgres.NewSettlementMoments(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: settlement moments: %w", err)
	}
	moments, err := saapplication.NewAdmitSettlementMomentHandler(momentStore)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: admit settlement moment: %w", err)
	}
	requests, err := sapostgres.NewSellEvaluationRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: sell evaluation requests for confirmation: %w", err)
	}
	locks, err := sapostgres.NewParcelConfirmationLocks(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: parcel confirmation locks: %w", err)
	}
	handler, err := saapplication.NewConfirmChargeOnBasisHandler(saapplication.ConfirmChargeOnBasisDeps{
		Serializer: locks, Requests: requests, Charges: charges, Bases: conditions, Moments: moments, Confirm: confirm, Clock: clock,
		Confirmed: requests, Finals: adjust,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: confirm charge on basis: %w", err)
	}
	return handler, nil
}

// occupationConversion 装费用确认同笔的占用收口（ADR-0343）：冻结与暴露账本、控制作用域锁、转出册，以及重算入账余额与已确认未结
// 的那一口（与客户收款映射同一个 CustomerReceiptPostings、同一个求法）。parcel-api 与 parcel-dispatch 的确认入口装的是同一组册，
// 两个进程各装一份，答案不因从哪个进程进来而不同。
func occupationConversion(db *bentopg.DB, clock systemClock) (*saapplication.ConvertOccupationOnChargeConfirmationHandler, error) {
	book, err := sapostgres.NewPreAcceptanceConversions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: pre-acceptance conversions: %w", err)
	}
	freezes, err := sapostgres.NewFreezeLedgers(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: freeze ledgers for conversion: %w", err)
	}
	exposures, err := sapostgres.NewCreditExposureLedgers(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: credit exposure ledgers for conversion: %w", err)
	}
	scopeLocks, err := sapostgres.NewPreAcceptanceControlScopeLocks(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: control scope locks for conversion: %w", err)
	}
	postings, err := sapostgres.NewCustomerReceiptPostings(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customer receipt postings for conversion: %w", err)
	}
	raised, err := operationalPositionRaisedHandoff(db)
	if err != nil {
		return nil, err
	}
	handler, err := saapplication.NewConvertOccupationOnChargeConfirmationHandler(saapplication.ConvertOccupationDeps{
		Book: book, Freezes: freezes, Exposures: exposures, ScopeLock: scopeLocks,
		Balances: postings, Books: postings, Clock: clock, PositionRaised: raised,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: convert occupation: %w", err)
	}
	return handler, nil
}

// formedChargeConfirmationFollowUp 装预估客户费用形成之后的跟进（ADR-0336 决定一、二）：登确认事实，已终局的补记依据。
func formedChargeConfirmationFollowUp(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	clock systemClock,
) (*saapplication.FormedChargeConfirmationFollowUp, error) {
	accounts, err := sapostgres.NewSettlementAccounts(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: settlement accounts for confirmation facts: %w", err)
	}
	facts, err := sapostgres.NewSettlementCatalogues(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: confirmation fact register: %w", err)
	}
	finals, err := pspostgres.NewFinalOutcomes(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: final outcomes for confirmation basis: %w", err)
	}
	parcelFinals, err := saparcelshipment.NewParcelFinalAdapter(finals)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: parcel final view: %w", err)
	}
	confirmation, err := chargeConfirmationOnBasis(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	locks, err := sapostgres.NewParcelConfirmationLocks(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: parcel confirmation locks: %w", err)
	}
	followUp, err := saapplication.NewFormedChargeConfirmationFollowUp(saapplication.FormedChargeConfirmationDeps{
		Serializer: locks, Accounts: accounts, Facts: facts, Finals: parcelFinals, Confirmation: confirmation, Clock: clock,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: formed charge confirmation follow-up: %w", err)
	}
	return followUp, nil
}

// confirmationBasisOnFinalOutcomeConsumer 接终局那一头：PS 终局信封 → SA 消费门 → 按终局采用键回读 PS 终局记录（只认
// 已终局的有效交付）→ 给这件包裹已形成的客户费用记依据并按时点确认。
func confirmationBasisOnFinalOutcomeConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	processing, err := confirmOnFinalOutcome(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	consumer, err := sainbox.NewConfirmationBasisOnFinalOutcomeConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: confirmation basis on final outcome consumer: %w", err)
	}
	return consumer, nil
}

// chargesOnFinalOutcomeRevocationConsumer 接终局失效：收回依据，已确认的费用冲回。处理方与终局形成那一路是同一只。
func chargesOnFinalOutcomeRevocationConsumer(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	inboxStore *inbox.Store,
	clock systemClock,
) (dispatch.Consumer, error) {
	processing, err := confirmOnFinalOutcome(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	consumer, err := sainbox.NewFinalOutcomeRevokedConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: charges on final outcome revocation consumer: %w", err)
	}
	return consumer, nil
}

// chargeAdjustmentHandler 装调整登记的唯一创建用例：复磅差额、按终局计收与仓储更正都经它写调整册。
func chargeAdjustmentHandler(db *bentopg.DB, clock systemClock) (*saapplication.RecordChargeAdjustmentHandler, error) {
	charges, err := sapostgres.NewCustomerCharges(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customer charges for adjustments: %w", err)
	}
	adjustments, err := sapostgres.NewChargeAdjustments(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: charge adjustments: %w", err)
	}
	postings, err := sapostgres.NewCustomerReceiptPostings(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: customer receipt postings for adjustments: %w", err)
	}
	conditions, err := sapostgres.NewChargeConfirmationConditions(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: final outcome standings: %w", err)
	}
	raised, err := operationalPositionRaisedHandoff(db)
	if err != nil {
		return nil, err
	}
	return saapplication.NewRecordChargeAdjustmentHandler(saapplication.RecordChargeAdjustmentDeps{
		Charges: charges, Adjustments: adjustments, Clock: clock, Balances: postings, Books: postings,
		PositionRaised: raised, FinalOutcomes: conditions,
	}), nil
}

func confirmOnFinalOutcome(
	db *bentopg.DB,
	outboxStore *outbox.Store,
	clock systemClock,
) (*saparcelshipment.ConfirmOnFinalOutcomeAdapter, error) {
	confirmation, err := chargeConfirmationOnBasis(db, outboxStore, clock)
	if err != nil {
		return nil, err
	}
	finals, err := pspostgres.NewFinalOutcomes(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: final outcomes for confirmation basis: %w", err)
	}
	processing, err := saparcelshipment.NewConfirmOnFinalOutcomeAdapter(finals, confirmation)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: confirm on final outcome: %w", err)
	}
	direct, err := directOperatingNotifier(db, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: direct operating after final outcome: %w", err)
	}
	return processing.WithDirectOperating(direct), nil
}
