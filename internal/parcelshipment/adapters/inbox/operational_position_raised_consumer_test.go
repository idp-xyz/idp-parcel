package psinbox_test

import (
	"encoding/json"
	"errors"
	"testing"

	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/inbox"

	psinbox "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/inbox"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 16 证「运营余额或信用状况已上调」那一份登记续办门自己的几件事：认 settlement-accounting 写的那一串
// 类型、与另几份不共串、按租户重驱同一张`等待运营登记`队列、种类缺席是毒丸、账本记在自己名下。重驱纪律与另几份同一份代码。

const operationalPositionResumeConsumer = "parcel-shipment/advance-acceptance-chain-on-operational-position-raised"

func newOperationalPositionGateFixture(
	t *testing.T,
	queue *queueDouble,
	advancer *perRequestAdvancer,
) (*psinbox.OperatorRegistrationCompletedConsumer, *bentopg.DB) {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	store, err := inbox.NewStore(db)
	if err != nil {
		t.Fatalf("构造 Inbox Store：%v", err)
	}
	consumer, err := psinbox.NewOperationalPositionRaisedConsumer(db.Transactor(), store, queue, advancer, 50)
	if err != nil {
		t.Fatalf("构造运营余额上调续办门：%v", err)
	}
	return consumer, db
}

// operationalPositionEnvelope 是发布侧 OutboxOperationalPositionRaisedHandoff 写出的形状：载荷六键，本门只读前两键。
func operationalPositionEnvelope(t *testing.T, eventID, kind string) eventing.Envelope {
	t.Helper()
	envelope := registrationEnvelope(t, eventID)
	envelope.Source = "idp-parcel/settlement-accounting"
	envelope.Type = psinbox.OperationalPositionRaisedEventType
	envelope.Subject = "OPERATIONAL_BALANCE"
	payload, err := json.Marshal(map[string]any{
		"tenantId": "tenant-a", "registrationKind": kind, "legalEntity": "SYN-LE-01", "account": "SYN-SA-01",
		"currency": "CNY", "asOf": "2026-12-10T12:00:00Z",
	})
	if err != nil {
		t.Fatal(err)
	}
	envelope.Payload = payload
	return envelope
}

// Covers: 消费方认的那一串是 settlement-accounting 写的字面，且与另几份登记续办门不共串。两串在真交接口上对得上由
// cmd/parcel-dispatch 的组合根用例钉住。
func TestTheOperationalPositionGateAcceptsTheTypeThePublisherWrites(t *testing.T) {
	const published = "settlement-accounting.operational-position.raised"
	if got := string(psinbox.OperationalPositionRaisedEventType); got != published {
		t.Fatalf("消费侧认 %q，发布侧写 %q", got, published)
	}
	for _, other := range []eventing.EventType{
		psinbox.OperatorRegistrationCompletedEventType,
		psinbox.SettlementAccountRegisteredEventType,
		psinbox.PreAcceptanceEstimateAdoptionRegisteredEventType,
		psinbox.PricingParameterRegisteredEventType,
		psinbox.NetworkDefinitionRegisteredEventType,
	} {
		if psinbox.OperationalPositionRaisedEventType == other {
			t.Fatalf("与 %q 共用一串类型——路由表分不开几扇门", other)
		}
	}
}

// Covers: 一封信译出租户去问同一张`等待运营登记`队列、逐份驱到；空队列入账，账本记在本门名下、另几份名下无痕。
func TestAnOperationalPositionEnvelopeRedrivesTheTenantQueueUnderItsOwnLedgerName(t *testing.T) {
	queue := &queueDouble{pages: [][]ports.OperatorRegistrationQueueRecord{
		{waitingRecord(t, "request-1"), waitingRecord(t, "request-2")},
	}}
	advancer := &perRequestAdvancer{answers: map[string]error{}}
	consumer, _ := newOperationalPositionGateFixture(t, queue, advancer)
	err := consumer.Consume(t.Context(), operationalPositionEnvelope(t, "operational-position-1", "OPERATIONAL_BALANCE"))
	if !errors.Is(err, psinbox.ErrAcceptanceChainUndecided) {
		t.Fatalf("两份都停在会自愈的依赖上，整封应交回未决哨兵等重投，实际 err = %v", err)
	}
	if len(queue.tenants) == 0 || queue.tenants[0] != "tenant-a" || len(advancer.driven) != 2 {
		t.Fatalf("队列问的是 %v、被驱的是 %v，要 tenant-a 且两份都到", queue.tenants, advancer.driven)
	}

	settled, db := newOperationalPositionGateFixture(t, &queueDouble{}, &perRequestAdvancer{answers: map[string]error{}})
	if err := settled.Consume(t.Context(), operationalPositionEnvelope(t, "operational-position-2", "CREDIT_STANDING")); err != nil {
		t.Fatalf("空队列应入账：%v", err)
	}
	if n := countInboxRows(t, db, operationalPositionResumeConsumer, "operational-position-2"); n != 1 {
		t.Fatalf("本门名下 inbox 行数 = %d，要 1", n)
	}
	for _, other := range []string{
		"parcel-shipment/advance-acceptance-chain-on-operator-registration",
		"parcel-shipment/advance-acceptance-chain-on-settlement-account-registration",
		"parcel-shipment/advance-acceptance-chain-on-pricing-parameter-registration",
		"parcel-shipment/advance-acceptance-chain-on-network-definition-registration",
	} {
		if n := countInboxRows(t, db, other, "operational-position-2"); n != 0 {
			t.Fatalf("%s 名下记了 %d 行——几扇门共了账本名", other, n)
		}
	}
}

// Covers: 种类缺席说明发布侧载荷形状漂了，是毒丸：拒收入账、重投也不问队列——重投长不出字段来。
func TestAnOperationalPositionEnvelopeWithoutAKindIsPoison(t *testing.T) {
	queue := &queueDouble{pages: [][]ports.OperatorRegistrationQueueRecord{{waitingRecord(t, "request-1")}}}
	advancer := &perRequestAdvancer{answers: map[string]error{}}
	consumer, db := newOperationalPositionGateFixture(t, queue, advancer)
	poison := operationalPositionEnvelope(t, "operational-position-poison", "")
	for range 2 {
		if err := consumer.Consume(t.Context(), poison); err != nil {
			t.Fatalf("毒丸应拒收入账：%v", err)
		}
	}
	if n := countInboxRows(t, db, operationalPositionResumeConsumer, "operational-position-poison"); n != 1 {
		t.Fatalf("毒丸 inbox 行数 = %d，要 1", n)
	}
	if queue.calls != 0 || len(advancer.driven) != 0 {
		t.Fatalf("毒丸不该问队列也不该驱链：队列 %d 次，驱 %v", queue.calls, advancer.driven)
	}
}
