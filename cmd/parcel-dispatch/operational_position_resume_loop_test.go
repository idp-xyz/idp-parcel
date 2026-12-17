package main

import (
	"context"
	"testing"
	"time"

	"go.idp.xyz/idp-bento-go/postgres/outbox"

	nrinbox "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/inbox"
	psinbox "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/inbox"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 本文件对真实 PostgreSQL 16 证预付客户头一单在付款之前的闭环：结算作用域从没有过运营余额时，财务控制答`余额未登记`，端口落
// `未配置`格，链停在等运营登记、处理尝试落库并带结算原因——不再折进内部重试回滚三次蒸发。客户的预付款映射到这个结算账户时，
// 结算重算余额的那一笔经真交接适配器铸「运营余额或信用状况已上调」，那一份登记续办门按租户重驱，冻结占下、委托被接受。
//
// 装配与价卡那条闭环同一份（newOperatorRegistrationLoopFixtureWith、生产的 PS→SA 适配器、生产的 SA 施加编排与两本账），只是不登
// 入账余额；钱经生产的资金映射编排与真适配器进来。试算那一口恒答一件带合计的试算，估价怎么算不是本票的事。证据只记 S。

const operationalPositionResumeConsumer = "parcel-shipment/advance-acceptance-chain-on-operational-position-raised"

// Covers: 预付作用域从没有过余额 → 委托停在等运营登记、带一条结算原因为 BALANCE_NOT_REGISTERED 的处理尝试；客户预付款映射到这个
// 结算账户 → 同事务铸信 → 续办一拍后冻结占下、委托被接受、出列；重投不翻倍。
func TestAFirstPrepaidOrderBeforeAnyPaymentIsResumedByTheReceiptMapping(t *testing.T) {
	control := &synRLateBoundControl{}
	fixture := newOperatorRegistrationLoopFixtureWith(t, control)
	fixture.commercial.configured = true
	ctx := t.Context()
	settlement := wirePricedSettlementFunded(t, fixture, control, false)
	settlement.trials.answer = fixedFormedTrial(t)

	fixture.submitDeclaringProduct(t, ctx, pricingResumeProduct)
	request := fixture.mustLoadRequest(t, ctx)
	mustWithinTX(t, fixture.transactor, ctx, func(txCtx context.Context) error {
		return fixture.submittedHandoff.HandOffShipmentRequestSubmitted(txCtx,
			psports.ShipmentRequestSubmittedHandoffIntent{Identity: fixture.identity, Request: request})
	})
	submittedDelivery := fixture.claimDeliveryOfType(t, string(psinbox.ShipmentRequestSubmittedEventType))
	if err := fixture.submittedGate.Consume(ctx, submittedDelivery.Envelope); err != nil {
		t.Fatalf("余额未登记那一停必须按处理完毕入账：%v", err)
	}
	fixture.markPublished(t, submittedDelivery)
	if settlement.trials.asked != 1 {
		t.Fatalf("试算被问 %d 次, want 1——停顿不在冻结那一步", settlement.trials.asked)
	}
	fixture.assertWaitingOnRegistration(t, ctx)
	const attemptsOnTheBalance = `SELECT count(*) FROM parcel_shipment.acceptance_processing_attempt
		WHERE reason_ref = 'FINANCIAL_CONTROL_NOT_CONFIGURED' AND resume_path = 'OPERATOR_REGISTRATION'
		  AND settlement_reason = 'BALANCE_NOT_REGISTERED'`
	if n := fixture.countSQL(t, attemptsOnTheBalance); n != 1 {
		t.Fatalf("带结算原因 BALANCE_NOT_REGISTERED 的处理尝试 = %d 行, want 1", n)
	}

	// 钱进来：采用一笔到账、映射到这个结算账户。重算余额的那一笔头一回立起余额行与信用状况行，各铸一封。
	mapReceiptOntoAccount(t, fixture, "SYN-RECEIPT-PREPAID-1", pricingResumeFreezeMinor)
	if n := fixture.countOutboxOfType(t, string(psinbox.OperationalPositionRaisedEventType)); n != 2 {
		t.Fatalf("「运营余额或信用状况已上调」= %d 封, want 2（余额、信用状况各一）——消费侧认的类型串与发布侧写的不是同一个", n)
	}

	raised := fixture.claimDeliveryOfType(t, string(psinbox.OperationalPositionRaisedEventType))
	if err := fixture.operationalPositionGate.Consume(ctx, raised.Envelope); err != nil {
		t.Fatalf("余额上调续办一拍：%v", err)
	}
	if n := fixture.countInbox(t, operationalPositionResumeConsumer, string(raised.Envelope.ID)); n != 1 {
		t.Fatalf("续办门 inbox 行数 = %d, want 1", n)
	}
	accepted := fixture.mustLoadRequest(t, ctx)
	if accepted.State() != psdomain.ShipmentRequestAccepted {
		t.Fatalf("续办后状态 = %q, want ACCEPTED", accepted.State())
	}
	if remaining := fixture.listRegistrationQueue(t, ctx); len(remaining) != 0 {
		t.Fatalf("接受之后等待运营登记队列仍列出 %d 行", len(remaining))
	}
	if n := fixture.countSQL(t, `SELECT count(*) FROM settlement_accounting.funds_freeze`); n != 1 {
		t.Fatalf("冻结账本 %d 行, want 1——钱进来之后控制没占下这一笔", n)
	}
	if n := fixture.countOutboxOfType(t, string(nrinbox.AcceptedDecisionEventType)); n != 1 {
		t.Fatalf("接受信封 = %d 封, want 恰好 1", n)
	}
	if err := fixture.operationalPositionGate.Consume(ctx, raised.Envelope); err != nil {
		t.Fatalf("重投：%v", err)
	}
	if n := fixture.countOutboxOfType(t, string(nrinbox.AcceptedDecisionEventType)); n != 1 {
		t.Fatalf("重投后接受信封 = %d 封, want 仍为 1", n)
	}
}

// Covers: 路由表「运营余额或信用状况已上调」那一份登记续办门在生产依赖图上接得起来：信封由结算真资金映射编排与真交接适配器铸出，
// 类型与小包托运认的字面对上；一拍投到、记在本门名下。漏挂的话撞 dispatch.no_subscriber。
func TestARaisedOperationalPositionReachesItsResumeGateOnTheProductionGraph(t *testing.T) {
	beat, db, _ := wiredBeat(t)
	fixture := &operatorRegistrationLoopFixture{synVerticalFixture: &synVerticalFixture{db: db, transactor: db.Transactor()}}
	tenant := mustPS(t, sadomain.NewTenantID, "SYN-TENANT-01")
	accounts, err := sapostgres.NewSettlementAccounts(db)
	if err != nil {
		t.Fatalf("构造结算账户登记册：%v", err)
	}
	mustWithinTX(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		_, err := accounts.Save(txCtx, tenant, synRReceivableAccount(t), time.Date(2026, 10, 13, 9, 0, 0, 0, time.UTC))
		return err
	})
	fixture.identity = synSourceIdentity(t)
	mapReceiptOntoAccount(t, fixture, "SYN-RECEIPT-PARITY", 1_000)

	querier, err := db.ReadExecutor(t.Context())
	if err != nil {
		t.Fatalf("取读执行器：%v", err)
	}
	rows, err := querier.Query(t.Context(),
		`SELECT event_id FROM `+migrate.SchemaBento+`.outbox WHERE event_type = $1`, string(psinbox.OperationalPositionRaisedEventType))
	if err != nil {
		t.Fatalf("读回信封：%v", err)
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatalf("读信封 ID：%v", err)
		}
		ids = append(ids, id)
	}
	rows.Close()
	if len(ids) != 2 {
		t.Fatalf("上调信封 = %d 封, want 2——发布侧写的类型串与小包托运认的不是同一个", len(ids))
	}
	for range 4 {
		if _, err := beat.DispatchOnce(t.Context()); err != nil {
			t.Fatalf("一拍：%v", err)
		}
	}
	for _, id := range ids {
		var count int
		if err := querier.QueryRow(t.Context(),
			`SELECT count(*) FROM `+migrate.SchemaBento+`.inbox WHERE consumer = $1 AND event_id = $2`,
			operationalPositionResumeConsumer, id,
		).Scan(&count); err != nil {
			t.Fatalf("数 inbox：%v", err)
		}
		if count != 1 {
			t.Fatalf("%s 名下 %s 的 inbox 行数 = %d, want 1；失败码 = %q", operationalPositionResumeConsumer, id, count,
				recordedFailureCode(t, db, id))
		}
	}
}

// mapReceiptOntoAccount 照收付款核销那一口的装配，采用一笔确认到账并整笔映射到合成应收账户：生产的资金映射编排、事实与映射册、
// 余额重算口，以及「运营余额或信用状况已上调」真交接适配器，在一笔事务里。
func mapReceiptOntoAccount(t *testing.T, fixture *operatorRegistrationLoopFixture, fact string, amountMinor int64) {
	t.Helper()
	db := fixture.db
	store, err := outbox.NewStore(db)
	if err != nil {
		t.Fatalf("构造 Outbox Store：%v", err)
	}
	facts, err := sapostgres.NewExternalFundsFacts(db)
	if err != nil {
		t.Fatalf("构造资金事实册：%v", err)
	}
	mappings, err := sapostgres.NewFundsMappings(db)
	if err != nil {
		t.Fatalf("构造映射册：%v", err)
	}
	applications, err := sapostgres.NewSettlementApplications(db)
	if err != nil {
		t.Fatalf("构造核销册：%v", err)
	}
	postings, err := sapostgres.NewCustomerReceiptPostings(db)
	if err != nil {
		t.Fatalf("构造余额重算：%v", err)
	}
	claimTargets, err := sapostgres.NewClaimSettlementTargets(db)
	if err != nil {
		t.Fatalf("构造赔付与追偿目标：%v", err)
	}
	factHandoff, err := sapostgres.NewOutboxExternalFundsFactHandoff(db, store, systemClock{})
	if err != nil {
		t.Fatalf("构造事实交接：%v", err)
	}
	downstream, err := sapostgres.NewOutboxSettlementApplicationHandoff(db, store, systemClock{})
	if err != nil {
		t.Fatalf("构造核销交接：%v", err)
	}
	raised, err := sapostgres.NewOutboxOperationalPositionRaisedHandoff(db, store, systemClock{})
	if err != nil {
		t.Fatalf("构造上调交接：%v", err)
	}
	recoveries, err := sapostgres.NewOutboxRecoveryHandoff(db, store)
	if err != nil {
		t.Fatalf("构造追偿收款交接：%v", err)
	}
	funds, err := saapplication.NewMapExternalFundsHandler(saapplication.MapExternalFundsDeps{
		Facts: facts, Mappings: mappings, Applications: applications, Downstream: downstream, FactHandoff: factHandoff,
		Clock: systemClock{}, Books: postings, Balances: postings, Standings: postings, PositionRaised: raised,
		ClaimTargets: claimTargets, Recoveries: recoveries, FactLocks: applications,
	})
	if err != nil {
		t.Fatalf("构造资金映射编排：%v", err)
	}
	tenant := mustPS(t, sadomain.NewTenantID, fixture.identity.TenantID().String())
	at := time.Now().UTC()
	mustWithinTX(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		if _, err := funds.AdoptFact(txCtx, saapplication.AdoptFundsFactCommand{
			TenantID: tenant, Fact: fact, Source: "SYN-BANK-01", Kind: sadomain.FundsReceiptConfirmed,
			Currency: synRCurrency, AmountMinor: amountMinor, Version: "v1", OccurredAt: at.Add(-time.Hour),
		}); err != nil {
			return err
		}
		mapped, err := funds.Map(txCtx, saapplication.MapFundsCommand{
			TenantID: tenant, Mapping: fact + "-MAP", Fact: fact, TargetKind: sadomain.TargetAccount,
			Target: synRReceivableAccount(t).ID().String(), Basis: "SYN-INSTRUCTION-01", MappedAt: at,
		})
		if err == nil && mapped.Outcome() != saapplication.FundsMapped {
			t.Fatalf("映射 = %s, want MAPPED", mapped.Outcome())
		}
		return err
	})
}

// fixedFormedTrial 让试算那一口恒答一件带合计的试算（金额 pricingResumeFreezeMinor），价卡字面合成。本闭环停在余额而不在价卡。
func fixedFormedTrial(t *testing.T) func(context.Context, saports.PreAcceptanceTrialQuery) saports.PreAcceptanceTrialAnswer {
	t.Helper()
	card := sadomain.VersionReferenceLiteral(sadomain.VersionReferenceParts{Kind: "PRICE_CARD", ID: "SYN-PLAN-SELL-FUNDS", Version: "1"})
	return func(_ context.Context, query saports.PreAcceptanceTrialQuery) saports.PreAcceptanceTrialAnswer {
		trial, err := sadomain.NewPreAcceptanceTrial("SYN-PARCEL-01", "SYN-TRIAL-"+query.SubmissionVersion,
			[]string{card}, pricingResumeFreezeMinor, query.Currency)
		if err != nil {
			t.Errorf("试算：%v", err)
		}
		return saports.PreAcceptanceTrialAnswer{Outcome: saports.PreAcceptanceTrialsFormed, PriceCard: card,
			Trials: []sadomain.PreAcceptanceTrial{trial}}
	}
}
