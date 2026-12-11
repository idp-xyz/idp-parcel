package main

import (
	"context"
	"strings"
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
	psnetworkrouting "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/networkrouting"
	psapplication "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件对真实 PostgreSQL 16 证网络视图换代之后委托不卡住：可达性判断形成之后、决定之前租户登了一版网络定义（目录修订
// 随之推进，哪怕那一版晚于委托的判断时点才生效），续办那一拍到形成决定时重校答`已换代`。修好之前这一格落内部重试，
// 而首判关联是确定的，重问拿回的仍是被推翻的那一份，信封烧完预算就丢了。现在形成决定那一步就地重判：从被顶替的标识
// 派生新关联、在原时点上重问，新判断顶替原判记到任务上，决定照常形成。
//
// 可达性两口走网络路由的真判断库、真目录证据视图（演示网络种子 + 关务目录）与真重校用例，只有商业资格一口用替身——
// 解析闭包由 party-commercial 持有，这里不立那一套。财务控制先答未配置把委托停进等运营登记，再拨通，续办由网络定义
// 那一笔登记的真交接适配器铸信。证据只记 S。

// Covers: 判断 → 网络定义登一版（晚于判断时点生效）→ 网络定义续办门一拍 → 重校换代、重判、接受；任务上那一份判断换成
// 重判、网络路由侧多出一份判断；重投不翻倍。
func TestASupersededReachabilityJudgmentIsRejudgedAndTheOrderIsAccepted(t *testing.T) {
	control := &synRSwitchableControlPolicy{t: t}
	fixture := newOperatorRegistrationLoopFixtureOnNetwork(t, synCatalogReachability(t), control)
	fixture.commercial.configured = true
	ctx := t.Context()
	registerDemoNetworkSeeds(t, fixture.db)
	seedWiringCustomsCatalog(t, fixture.db, demoTenant, true)

	command := fixture.submitCommand(t)
	command.DeclaredElements = synCountryElements(t, "CN", "SG")
	mustWithinTX(t, fixture.transactor, ctx, func(txCtx context.Context) error {
		result, err := fixture.submitHandler.Handle(txCtx, command)
		if err == nil && result.Outcome() != psapplication.OutcomeSubmitted {
			t.Fatalf("submit outcome = %q, want SUBMITTED", result.Outcome())
		}
		return err
	})
	request := fixture.mustLoadRequest(t, ctx)
	mustWithinTX(t, fixture.transactor, ctx, func(txCtx context.Context) error {
		return fixture.submittedHandoff.HandOffShipmentRequestSubmitted(txCtx,
			psports.ShipmentRequestSubmittedHandoffIntent{Identity: fixture.identity, Request: request})
	})
	submitted := fixture.claimDeliveryOfType(t, string(psinbox.ShipmentRequestSubmittedEventType))
	if err := fixture.submittedGate.Consume(ctx, submitted.Envelope); err != nil {
		t.Fatalf("控制未配置那一停必须按处理完毕入账：%v", err)
	}
	fixture.markPublished(t, submitted)
	fixture.assertWaitingOnRegistration(t, ctx)
	first, value := fixture.taskReachability(t)
	if value != "REACHABLE" {
		t.Fatalf("首判 = %q, want REACHABLE——演示网络没把这一件判成可达，后面的换代证不出什么", value)
	}

	// 控制那一格登好了（拨通替身），随后租户登路线策略第 3 版：晚于判断时点生效，目录修订照样推进，并铸「网络定义已登记」。
	control.configured = true
	registerLaterRouteStrategyVersionWithHandoff(t, fixture.db, demoTenant, synRAsOfAnchor.Add(4*time.Hour))
	registered := fixture.claimDeliveryOfType(t, string(psinbox.NetworkDefinitionRegisteredEventType))
	if err := fixture.networkDefinitionGate.Consume(ctx, registered.Envelope); err != nil {
		t.Fatalf("网络定义续办一拍：%v——重校换代又落回内部重试了", err)
	}

	accepted := fixture.mustLoadRequest(t, ctx)
	if accepted.State() != psdomain.ShipmentRequestAccepted {
		t.Fatalf("续办后状态 = %q, want ACCEPTED", accepted.State())
	}
	rejudged, value := fixture.taskReachability(t)
	if !strings.HasPrefix(rejudged, first+"/RJ-") || value != "REACHABLE" {
		t.Fatalf("任务上的判断 = %q（%s），want 从 %q 派生的重判、仍可达", rejudged, value, first)
	}
	if n := fixture.countSQL(t, `SELECT count(*) FROM network_routing.reachability_judgment`); n != 2 {
		t.Fatalf("网络路由侧判断 %d 份, want 2（首判与重判）", n)
	}
	if remaining := fixture.listRegistrationQueue(t, ctx); len(remaining) != 0 {
		t.Fatalf("接受之后等待运营登记队列仍列出 %d 行", len(remaining))
	}
	if n := fixture.countOutboxOfType(t, string(nrinbox.AcceptedDecisionEventType)); n != 1 {
		t.Fatalf("接受信封 = %d 封, want 恰好 1", n)
	}
	if err := fixture.networkDefinitionGate.Consume(ctx, registered.Envelope); err != nil {
		t.Fatalf("重投：%v", err)
	}
	if n := fixture.countOutboxOfType(t, string(nrinbox.AcceptedDecisionEventType)); n != 1 {
		t.Fatalf("重投后接受信封 = %d 封, want 仍为 1", n)
	}
}

// taskReachability 读回接受判断任务上唯一那一份可达性判断的标识与取值。
func (fixture *operatorRegistrationLoopFixture) taskReachability(t *testing.T) (string, string) {
	t.Helper()
	querier, err := fixture.db.ReadExecutor(t.Context())
	if err != nil {
		t.Fatalf("取读执行器：%v", err)
	}
	var id, value string
	if err := querier.QueryRow(t.Context(),
		`SELECT judgment_id, judgment_value FROM parcel_shipment.acceptance_reachability_judgment`).Scan(&id, &value); err != nil {
		t.Fatalf("读回任务上的可达性判断（应恰好一行）：%v", err)
	}
	return id, value
}

// synCatalogReachability 把可达性两口接在网络路由的真判断库、真目录证据视图与真重校用例上，与生产 acceptanceReachability
// 同一组件；只有商业资格换成恒答「要求网络判断」的替身。
func synCatalogReachability(t *testing.T) func(db *bentopg.DB) loopReachability {
	return func(db *bentopg.DB) loopReachability {
		t.Helper()
		catalog, err := nrpostgres.NewNetworkCatalog(db)
		if err != nil {
			t.Fatalf("构造网络目录：%v", err)
		}
		evidence, err := nrapplication.NewCatalogNetworkEvidence(catalog, customsApplicabilitySource(db))
		if err != nil {
			t.Fatalf("构造网络证据视图：%v", err)
		}
		store, err := nrpostgres.NewReachabilityJudgments(db)
		if err != nil {
			t.Fatalf("构造判断库：%v", err)
		}
		outboxStore, err := outbox.NewStore(db)
		if err != nil {
			t.Fatalf("构造 Outbox Store：%v", err)
		}
		handoff, err := nrpostgres.NewOutboxReachabilityHandoff(db, outboxStore, systemClock{})
		if err != nil {
			t.Fatalf("构造可达性交接：%v", err)
		}
		authority := psnetworkrouting.NewReachabilityAdapter(psnetworkrouting.ReachabilityAdapterDeps{
			Assess: nrapplication.NewAssessParcelReachabilityHandler(
				synNetworkJudgmentRequired{}, evidence, store, handoff, systemClock{}),
			Revalidate: nrapplication.NewValidateReachabilityJudgmentHandler(evidence, store),
			Purpose:    mustNR(t, nrdomain.NewServicePurpose, wiringPurpose),
		})
		return loopReachability{assess: authority, revalidate: authority}
	}
}

// synNetworkJudgmentRequired 是商业资格替身（隔离合成 `S`，不进生产装配）：恒答这个服务要求判断网络可达性。
type synNetworkJudgmentRequired struct{}

func (synNetworkJudgmentRequired) AssessNetworkEligibility(
	context.Context,
	nrdomain.ReachabilityJudgmentKey,
	nrdomain.CommercialResolutionReference,
) (nrdomain.NetworkEligibility, error) {
	return nrdomain.NewNetworkEligibility(nrdomain.NetworkJudgmentRequired, nrdomain.EligibilityBasisReference{})
}

var _ nrports.CommercialEligibilityView = synNetworkJudgmentRequired{}

// synCountryElements 立寄收两段的国家 / 地区码要素：演示网络按它折出候选的服务区域。
func synCountryElements(t *testing.T, sender, delivery string) psdomain.DeclaredAddressElements {
	t.Helper()
	group := func(scope psdomain.SourceDataGroupReference, country string) psdomain.AddressElements {
		entry, err := psdomain.NewCanonicalContentEntry(psdomain.AddressElementEntryName(scope, psdomain.CountryCodeElement), country)
		if err != nil {
			t.Fatalf("国家码条目：%v", err)
		}
		return psdomain.AddressElementsOf(scope, []psdomain.CanonicalContentEntry{entry})
	}
	return psdomain.NewDeclaredAddressElements(
		group(psdomain.SenderPlaceDataGroup(), sender),
		group(psdomain.DeliveryPlaceDataGroup(), delivery),
	)
}

// registerLaterRouteStrategyVersionWithHandoff 经接了「网络定义已登记」交接的登记用例，给演示路线策略登第 3 版，自 from
// 起生效、闭合第 2 版。形态照第 2 版抄，只换生效时刻：要证的是「晚于判断时点生效的一版也推进目录修订」。
func registerLaterRouteStrategyVersionWithHandoff(t *testing.T, db *bentopg.DB, tenant string, from time.Time) {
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
	limit := 1
	mustWithinTX(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		result, err := registration.RegisterRouteStrategyVersion(txCtx, nrapplication.RegisterRouteStrategyVersionCommand{
			TenantID: mustNR(t, nrdomain.NewTenantID, tenant),
			Strategy: nrports.RouteStrategyDefinitionVersion{
				Code: "SYN-RS-CN-SG-01", Version: 3, ApplicableScopes: []string{wiringPurpose},
				RankingForm:                 nrdomain.CostSingleDimensionRanking,
				FreezeForm:                  nrdomain.RemainingSegmentCountFreeze,
				FreezeRemainingSegmentLimit: &limit,
				EffectiveFrom:               from,
			},
		})
		if err == nil && result.Outcome() != nrapplication.CatalogRegistered {
			t.Fatalf("路线策略第 3 版登记被拒：%s", result.RefusalReason())
		}
		return err
	})
}
