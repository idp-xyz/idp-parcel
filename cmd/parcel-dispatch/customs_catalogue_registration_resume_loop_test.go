package main

import (
	"context"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	ccpostgres "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	ccapplication "go.idp.xyz/idp-parcel/internal/customscompliance/application"
	ccdomain "go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	nrinbox "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/inbox"
	psinbox "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/inbox"
	psapplication "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
)

// 本文件对真实 PostgreSQL 证可达性停在租户自己的关务目录没登齐那一格的闭环：停成`等待运营登记`而不是`等待受控补充`，
// 客户那一侧收不到要资料的信；登上口岸之后由那封信叫醒、接受。口岸登记经真登记用例与真交接适配器。证据只记 S。

const (
	customsCatalogueResumeConsumer  = "parcel-shipment/advance-acceptance-chain-on-customs-catalogue-registration"
	customsCatalogueRedriveConsumer = "network-routing/redrive-initial-route-on-customs-catalogue-registration"
)

// Covers: 我们自己缺口岸登记时委托停在`等待运营登记`、原因指名关务目录，不向客户要资料；登上口岸后自动续办到接受、出列。
func TestAnIncompleteCustomsCatalogueWaitIsResumedByThePortRegistration(t *testing.T) {
	reachability := &synCustomsSwitchableReachability{inner: synRReachabilityAuthority{t: t}}
	fixture := newOperatorRegistrationLoopFixtureWithAuthorities(t, reachability, synRFinancialAuthority{t: t})
	fixture.commercial.configured = true
	ctx := t.Context()

	fixture.submit(t, ctx)
	request := fixture.mustLoadRequest(t, ctx)
	mustWithinTX(t, fixture.transactor, ctx, func(txCtx context.Context) error {
		return fixture.submittedHandoff.HandOffShipmentRequestSubmitted(txCtx,
			psports.ShipmentRequestSubmittedHandoffIntent{Identity: fixture.identity, Request: request})
	})
	submitted := fixture.claimDeliveryOfType(t, string(psinbox.ShipmentRequestSubmittedEventType))
	if err := fixture.submittedGate.Consume(ctx, submitted.Envelope); err != nil {
		t.Fatalf("关务目录没登齐那一停必须按处理完毕入账：%v", err)
	}
	waiting := fixture.mustLoadRequest(t, ctx)
	waitingOn, present := waiting.AcceptanceDecisionTask().WaitingOn()
	if waiting.State() != psdomain.ShipmentRequestSubmitted || !present || waitingOn != psdomain.ResumeByOperatorRegistration {
		t.Fatalf("等待期 state = %q waitingOn = %v（present=%v）, want SUBMITTED / OPERATOR_REGISTRATION",
			waiting.State(), waitingOn, present)
	}
	var reason string
	if err := fixture.pool.QueryRow(ctx,
		`SELECT reason_ref FROM parcel_shipment.acceptance_processing_attempt WHERE tenant_id = $1 AND shipment_request_id = $2`,
		fixture.identity.TenantID().String(), fixture.requestID.String(),
	).Scan(&reason); err != nil {
		t.Fatalf("读回处理尝试（应恰好一条）：%v", err)
	}
	if reason != psapplication.ReachabilityCustomsNotConfigured.String() {
		t.Fatalf("原因 = %s, want %s", reason, psapplication.ReachabilityCustomsNotConfigured)
	}
	fixture.markPublished(t, submitted)

	registerPortWithHandoff(t, fixture.db, fixture.identity.TenantID().String(), "SYN-PORT-RESUME")
	reachability.configured = true
	registered := fixture.claimDeliveryOfType(t, string(psinbox.CustomsCatalogueRegisteredEventType))
	gate, err := psinbox.NewCustomsCatalogueRegisteredConsumer(
		fixture.transactor, fixture.inboxStore, fixture.requests, fixture.chain, operatorRegistrationRedrivePageSize)
	if err != nil {
		t.Fatalf("构造关务目录续办门：%v", err)
	}
	if err := gate.Consume(ctx, registered.Envelope); err != nil {
		t.Fatalf("关务目录续办一拍：%v", err)
	}
	if accepted := fixture.mustLoadRequest(t, ctx); accepted.State() != psdomain.ShipmentRequestAccepted {
		t.Fatalf("续办后状态 = %q, want ACCEPTED", accepted.State())
	}
	if remaining := fixture.listRegistrationQueue(t, ctx); len(remaining) != 0 {
		t.Fatalf("接受之后队列仍列出 %d 行", len(remaining))
	}
}

// Covers: 「关务目录已登记」在生产依赖图上投到两扇门：小包托运的登记续办与网络路由的初始路由重驱，各记各的 inbox 账。两边
// 认的类型串与发布侧写的对不上，或哪一份漏挂，都在这里红。
func TestARegisteredPortReachesBothRedriveGatesOnTheProductionGraph(t *testing.T) {
	if psinbox.CustomsCatalogueRegisteredEventType != nrinbox.CustomsCatalogueRegisteredEventType {
		t.Fatalf("两扇门认的类型不同：%q / %q", psinbox.CustomsCatalogueRegisteredEventType, nrinbox.CustomsCatalogueRegisteredEventType)
	}
	beat, db, _ := wiredBeat(t)
	registerPortWithHandoff(t, db, "SYN-TENANT-01", "SYN-PORT-PARITY")

	querier, err := db.ReadExecutor(t.Context())
	if err != nil {
		t.Fatalf("取读执行器：%v", err)
	}
	var eventID string
	if err := querier.QueryRow(t.Context(),
		`SELECT event_id FROM `+migrate.SchemaBento+`.outbox WHERE event_type = $1`,
		string(psinbox.CustomsCatalogueRegisteredEventType)).Scan(&eventID); err != nil {
		t.Fatalf("读回登记铸的信封：%v", err)
	}
	published, err := beat.DispatchOnce(t.Context())
	if err != nil {
		t.Fatalf("一拍：%v", err)
	}
	if published != 1 {
		t.Fatalf("published = %d, want 1；失败码 = %q", published, recordedFailureCode(t, db, eventID))
	}
	for _, consumer := range []string{customsCatalogueResumeConsumer, customsCatalogueRedriveConsumer} {
		var count int
		if err := querier.QueryRow(t.Context(),
			`SELECT count(*) FROM `+migrate.SchemaBento+`.inbox WHERE consumer = $1 AND event_id = $2`, consumer, eventID,
		).Scan(&count); err != nil {
			t.Fatalf("数 inbox：%v", err)
		}
		if count != 1 {
			t.Fatalf("%s 名下 inbox 行数 = %d, want 1", consumer, count)
		}
	}
}

// registerPortWithHandoff 照 parcel-api 与 parcel-customs-register 的装配登一版口岸：生产的登记册、登记用例与交接适配器，在一笔
// 事务里。
func registerPortWithHandoff(t *testing.T, db *bentopg.DB, tenant, port string) {
	t.Helper()
	registry, err := ccpostgres.NewPortsPathsRegistrations(db)
	if err != nil {
		t.Fatalf("构造口岸登记册：%v", err)
	}
	view, err := ccpostgres.NewPortsPathsPointView(db)
	if err != nil {
		t.Fatalf("构造口岸点读：%v", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		t.Fatalf("构造 Outbox Store：%v", err)
	}
	handoff, err := ccpostgres.NewOutboxCustomsCatalogueRegisteredHandoff(db, store, systemClock{})
	if err != nil {
		t.Fatalf("构造关务目录已登记交接：%v", err)
	}
	handler := ccapplication.NewRegisterPortsPathsHandler(ccapplication.RegisterPortsPathsDeps{Registry: registry, View: view}).
		WithRegisteredHandoff(handoff)
	tenantID, err := ccdomain.NewTenantID(tenant)
	if err != nil {
		t.Fatalf("租户：%v", err)
	}
	reference, err := ccdomain.NewCustomsPortReference(port)
	if err != nil {
		t.Fatalf("口岸：%v", err)
	}
	country, err := ccdomain.NewCustomsPortCountry("CN")
	if err != nil {
		t.Fatalf("口岸所在国：%v", err)
	}
	var outcome ccapplication.CaseConfigurationOutcome
	mustWithinTX(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		var err error
		outcome, err = handler.RegisterCandidatePort(txCtx, ccapplication.RegisterCandidatePortCommand{
			TenantID: tenantID, Port: reference, Country: country, AppliesFrom: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
		})
		return err
	})
	if outcome != ccapplication.ConfigurationRegistered {
		t.Fatalf("口岸登记 = %v", outcome)
	}
}

// synCustomsSwitchableReachability 是可达性权威替身（隔离合成 `S`，不进生产装配）：configured 为假时答端口的`关务未配置`格，
// 拨真后照 synR 先例答可达。
type synCustomsSwitchableReachability struct {
	inner      synRReachabilityAuthority
	configured bool
}

func (double *synCustomsSwitchableReachability) AssessParcelReachability(
	ctx context.Context,
	request psports.ReachabilityRequest,
) (psports.ReachabilityAssessment, error) {
	if !double.configured {
		reason, err := psdomain.NewCheckReason("NR-CUSTOMS_CATALOG_NOT_CONFIGURED")
		if err != nil {
			return psports.ReachabilityAssessment{}, err
		}
		return psports.ReachabilityAssessment{Outcome: psports.ReachabilityCustomsNotConfigured, Reason: reason}, nil
	}
	return double.inner.AssessParcelReachability(ctx, request)
}
