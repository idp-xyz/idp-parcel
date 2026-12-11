package main

import (
	"context"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	nrinbox "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/inbox"
	nrpostgres "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/postgres"
	nrapplication "go.idp.xyz/idp-parcel/internal/networkrouting/application"
	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	psinbox "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/inbox"
	psapplication "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
)

// 本文件对真实 PostgreSQL 16 证可达性停在网络定义还没登那一格的闭环：网络路由答`未形成·网络定义未配置`（网点目录是空的，
// 或判断时点没有适用的路线策略）时，端口落`未配置`格，链停成 `REACHABILITY_NETWORK_NOT_CONFIGURED`、把`等待运营登记`Save
// 进聚合，提交门入账、处理尝试落库——不再折进内部重试回滚三次蒸发、让委托永远停在待受理。网络路由登一版路线策略时经真登记用例
// 与真交接适配器铸出「网络定义已登记」信封，网络定义那一份登记续办门按租户重驱，链再跑一拍到接受。
//
// 装配与时点那条闭环同一份（newOperatorRegistrationLoopFixtureWithAuthorities），只把可达性那一口换成可拨的替身：拨真之前答
// `未配置`，之后照 synR 先例答可达。网络目录自己的判断（空目录、无适用策略都答网络定义未配置）由 network-routing 的真库用例证，
// 这里证的是两个上下文之间那一跳。证据只记 S。

const networkDefinitionResumeConsumer = "parcel-shipment/advance-acceptance-chain-on-network-definition-registration"

// Covers: 判断时点没有适用的路线策略时委托停在`等待运营登记`、带一条处理尝试；网络路由登上路线策略之后由那封信叫醒、被接受、
// 出列；重投不翻倍。
func TestANetworkNotConfiguredWaitIsResumedByTheNetworkDefinitionEnvelope(t *testing.T) {
	reachability := &synNetworkSwitchableReachability{inner: synRReachabilityAuthority{t: t}}
	fixture := newOperatorRegistrationLoopFixtureWithAuthorities(t, reachability, synRFinancialAuthority{t: t})
	fixture.commercial.configured = true
	ctx := t.Context()

	fixture.submit(t, ctx)
	request := fixture.mustLoadRequest(t, ctx)
	mustWithinTX(t, fixture.transactor, ctx, func(txCtx context.Context) error {
		return fixture.submittedHandoff.HandOffShipmentRequestSubmitted(txCtx,
			psports.ShipmentRequestSubmittedHandoffIntent{Identity: fixture.identity, Request: request})
	})

	submittedDelivery := fixture.claimDeliveryOfType(t, string(psinbox.ShipmentRequestSubmittedEventType))
	if err := fixture.submittedGate.Consume(ctx, submittedDelivery.Envelope); err != nil {
		t.Fatalf("网络定义未配置那一停必须按处理完毕入账：%v", err)
	}
	if reachability.queries == 0 {
		t.Fatal("链没有走到可达性那一步——停顿不是本用例要的那一格")
	}
	if n := fixture.countInbox(t, "parcel-shipment/advance-acceptance-chain", string(submittedDelivery.Envelope.ID)); n != 1 {
		t.Fatalf("提交门 inbox 行数 = %d, want 1——这一停又被当成内部重试回滚了", n)
	}
	waiting := fixture.mustLoadRequest(t, ctx)
	waitingOn, present := waiting.AcceptanceDecisionTask().WaitingOn()
	if waiting.State() != psdomain.ShipmentRequestSubmitted || !present || waitingOn != psdomain.ResumeByOperatorRegistration {
		t.Fatalf("等待期 state = %q waitingOn = %v（present=%v）, want SUBMITTED / OPERATOR_REGISTRATION",
			waiting.State(), waitingOn, present)
	}
	var reason, path string
	if err := fixture.pool.QueryRow(ctx,
		`SELECT reason_ref, resume_path FROM parcel_shipment.acceptance_processing_attempt
		 WHERE tenant_id = $1 AND shipment_request_id = $2`,
		fixture.identity.TenantID().String(), fixture.requestID.String(),
	).Scan(&reason, &path); err != nil {
		t.Fatalf("读回处理尝试（应恰好一条）：%v", err)
	}
	if reason != psapplication.ReachabilityNetworkNotConfigured.String() || path != psdomain.ResumeByOperatorRegistration.String() {
		t.Fatalf("尝试 = %s / %s, want %s / %s", reason, path,
			psapplication.ReachabilityNetworkNotConfigured, psdomain.ResumeByOperatorRegistration)
	}
	if queue := fixture.listRegistrationQueue(t, ctx); len(queue) != 1 || queue[0].ShipmentRequestID != fixture.requestID {
		t.Fatalf("等待运营登记队列 = %+v, want 恰好这一份委托", queue)
	}
	fixture.markPublished(t, submittedDelivery)

	// 登记：网络路由登一版路线策略，同事务经真交接适配器铸「网络定义已登记」。替身从此答可达。
	registerRouteStrategyWithHandoff(t, fixture.db, fixture.identity.TenantID().String(), "SYN-STRATEGY-RESUME")
	reachability.configured = true
	if n := fixture.countOutboxOfType(t, string(psinbox.NetworkDefinitionRegisteredEventType)); n != 1 {
		t.Fatalf("「网络定义已登记」信封 = %d 封, want 恰好 1——消费侧认的类型串与发布侧写的不是同一个", n)
	}

	registered := fixture.claimDeliveryOfType(t, string(psinbox.NetworkDefinitionRegisteredEventType))
	if err := fixture.networkDefinitionGate.Consume(ctx, registered.Envelope); err != nil {
		t.Fatalf("网络定义续办一拍：%v", err)
	}
	if n := fixture.countInbox(t, networkDefinitionResumeConsumer, string(registered.Envelope.ID)); n != 1 {
		t.Fatalf("网络定义续办门 inbox 行数 = %d, want 1", n)
	}
	accepted := fixture.mustLoadRequest(t, ctx)
	if accepted.State() != psdomain.ShipmentRequestAccepted {
		t.Fatalf("续办后状态 = %q, want ACCEPTED", accepted.State())
	}
	if remaining := fixture.listRegistrationQueue(t, ctx); len(remaining) != 0 {
		t.Fatalf("接受之后队列仍列出 %d 行", len(remaining))
	}
	if n := fixture.countOutboxOfType(t, string(nrinbox.AcceptedDecisionEventType)); n != 1 {
		t.Fatalf("接受信封 = %d 封, want 恰好 1", n)
	}

	if err := fixture.networkDefinitionGate.Consume(ctx, registered.Envelope); err != nil {
		t.Fatalf("重投网络定义信封：%v", err)
	}
	if n := fixture.countOutboxOfType(t, string(nrinbox.AcceptedDecisionEventType)); n != 1 {
		t.Fatalf("重投后接受信封 = %d 封, want 仍为 1", n)
	}
}

// Covers: 路由表「网络定义已登记」那一份登记续办门在生产依赖图上接得起来：信封由网络路由真登记用例与真交接适配器铸出，类型与
// 小包托运认的字面对上；一拍投到，记在本门名下，该租户没有委托在等，本封定稿。漏挂的话撞 dispatch.no_subscriber。
func TestARegisteredNetworkDefinitionReachesItsResumeGateOnTheProductionGraph(t *testing.T) {
	beat, db, _ := wiredBeat(t)
	registerRouteStrategyWithHandoff(t, db, "SYN-TENANT-01", "SYN-STRATEGY-PARITY")

	querier, err := db.ReadExecutor(t.Context())
	if err != nil {
		t.Fatalf("取读执行器：%v", err)
	}
	var eventID, eventType string
	if err := querier.QueryRow(t.Context(),
		`SELECT event_id, event_type FROM `+migrate.SchemaBento+`.outbox WHERE event_type LIKE 'network-routing.network-definition.%'`,
	).Scan(&eventID, &eventType); err != nil {
		t.Fatalf("读回登记铸的信封：%v", err)
	}
	if eventType != string(psinbox.NetworkDefinitionRegisteredEventType) {
		t.Fatalf("发布侧写 %q，小包托运认 %q", eventType, psinbox.NetworkDefinitionRegisteredEventType)
	}
	published, err := beat.DispatchOnce(t.Context())
	if err != nil {
		t.Fatalf("一拍：%v", err)
	}
	if published != 1 {
		t.Fatalf("published = %d, want 1；失败码 = %q——路由表没把网络定义已登记投给续办门",
			published, recordedFailureCode(t, db, eventID))
	}
	var count int
	if err := querier.QueryRow(t.Context(),
		`SELECT count(*) FROM `+migrate.SchemaBento+`.inbox WHERE consumer = $1 AND event_id = $2`,
		networkDefinitionResumeConsumer, eventID,
	).Scan(&count); err != nil {
		t.Fatalf("数 inbox：%v", err)
	}
	if count != 1 {
		t.Fatalf("%s 名下 inbox 行数 = %d, want 1", networkDefinitionResumeConsumer, count)
	}
}

// registerRouteStrategyWithHandoff 照 parcel-api 与 parcel-network-register 的装配登一版路线策略：生产的网络目录、登记用例与
// 「网络定义已登记」交接适配器，在一笔事务里。
func registerRouteStrategyWithHandoff(t *testing.T, db *bentopg.DB, tenant, code string) {
	t.Helper()
	catalog, err := nrpostgres.NewNetworkCatalog(db)
	if err != nil {
		t.Fatalf("构造网络目录：%v", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		t.Fatalf("构造 Outbox Store：%v", err)
	}
	handoff, err := nrpostgres.NewOutboxNetworkDefinitionRegisteredHandoff(db, store, systemClock{})
	if err != nil {
		t.Fatalf("构造网络定义已登记交接：%v", err)
	}
	registration, err := nrapplication.NewNetworkCatalogRegistration(catalog)
	if err != nil {
		t.Fatalf("构造登记用例：%v", err)
	}
	registration = registration.WithRegisteredHandoff(handoff)
	tenantID, err := nrdomain.NewTenantID(tenant)
	if err != nil {
		t.Fatalf("租户：%v", err)
	}
	mustWithinTX(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		result, err := registration.RegisterRouteStrategyVersion(txCtx, nrapplication.RegisterRouteStrategyVersionCommand{
			TenantID: tenantID,
			Strategy: nrports.RouteStrategyDefinitionVersion{
				Code: code, Version: 1, ApplicableScopes: []string{"NETWORK_SERVICE"},
				EffectiveFrom: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
			},
		})
		if err == nil && result.Outcome() != nrapplication.CatalogRegistered {
			t.Fatalf("路线策略登记被拒：%s", result.RefusalReason())
		}
		return err
	})
}

// synNetworkSwitchableReachability 是可达性权威替身（隔离合成 `S`，不进生产装配）：configured 为假时答端口的`未配置`格，
// 理由照网络路由适配器译出的那一串；拨真后照 synR 先例答可达。
type synNetworkSwitchableReachability struct {
	inner      synRReachabilityAuthority
	configured bool
	queries    int
}

func (double *synNetworkSwitchableReachability) AssessParcelReachability(
	ctx context.Context,
	request psports.ReachabilityRequest,
) (psports.ReachabilityAssessment, error) {
	double.queries++
	if !double.configured {
		reason, err := psdomain.NewCheckReason("NR-NETWORK_EVIDENCE_NOT_CONFIGURED")
		if err != nil {
			return psports.ReachabilityAssessment{}, err
		}
		return psports.ReachabilityAssessment{Outcome: psports.ReachabilityNotConfigured, Reason: reason}, nil
	}
	return double.inner.AssessParcelReachability(ctx, request)
}
