package veinbox_test

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/inbox"

	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	veinbox "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/inbox"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// 本文件对真实 PostgreSQL 证结算告诉追偿的两个数：译码齐全、恰一次、缺格即毒丸。

type recoveryLedgerDouble struct{ learned []string }

func (double *recoveryLedgerDouble) LearnAmount(_ context.Context, tenant domain.TenantID, id domain.RecoveryMatterID, amount domain.RecoveryAmount) error {
	double.learned = append(double.learned, fmt.Sprintf("%s/%s 第 %d 次 %s %d @%s",
		tenant, id, amount.Sequence, amount.Currency, amount.TotalMinor, amount.DecidedAt.Format(time.RFC3339)))
	return nil
}

func (double *recoveryLedgerDouble) LearnCollection(_ context.Context, tenant domain.TenantID, id domain.RecoveryMatterID, collection domain.RecoveryCollection) error {
	double.learned = append(double.learned, fmt.Sprintf("%s/%s 收到 %d @%s", tenant, id, collection.AmountMinor, collection.AsOf.Format(time.RFC3339)))
	return nil
}

type recoveryConsumer interface {
	Consume(ctx context.Context, envelope eventing.Envelope) error
}

func recoveryConsumers(t *testing.T) (amount, collection recoveryConsumer, ledger *recoveryLedgerDouble) {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	store, err := inbox.NewStore(db)
	if err != nil {
		t.Fatal(err)
	}
	ledger = &recoveryLedgerDouble{}
	if amount, err = veinbox.NewRecoveryAmountConsumer(db.Transactor(), store, ledger); err != nil {
		t.Fatal(err)
	}
	if collection, err = veinbox.NewRecoveryCollectionConsumer(db.Transactor(), store, ledger); err != nil {
		t.Fatal(err)
	}
	return amount, collection, ledger
}

func recoveryEnvelope(t *testing.T, kind eventing.EventType, id string, body map[string]any) eventing.Envelope {
	t.Helper()
	payload, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 8, 18, 16, 0, 0, 0, time.UTC)
	return eventing.Envelope{
		SpecVersion: eventing.SpecVersion, ID: eventing.EventID(id), Source: "idp-parcel/settlement-accounting", Type: kind, Version: 1,
		Scope: "tenant-a", Subject: "recovery-1", PartitionKey: "tenant-a/recovery-1", OccurredAt: now, RecordedAt: now,
		ContentType: eventing.JSONContentType, Payload: payload,
	}
}

func amountBody() map[string]any {
	return map[string]any{
		"tenantId": "tenant-a", "matter": "recovery-1", "sequence": 2, "currency": "USD", "totalMinor": 5000, "decidedAt": "2026-08-18T16:00:00Z",
	}
}

func collectionBody() map[string]any {
	return map[string]any{"tenantId": "tenant-a", "matter": "recovery-1", "collectedMinor": 0, "asOf": "2026-08-19T01:00:00Z"}
}

func TestWhatSettlementSaysReachesTheRecoveryExactlyOnce(t *testing.T) {
	amount, collection, ledger := recoveryConsumers(t)
	for range 2 {
		if err := amount.Consume(t.Context(), recoveryEnvelope(t, veinbox.RecoveryAmountDecidedEventType, "amount-2", amountBody())); err != nil {
			t.Fatal(err)
		}
		// 收到零也是一句话：核销撤了，就回到一分没收。
		if err := collection.Consume(t.Context(), recoveryEnvelope(t, veinbox.RecoveryCollectedEventType, "collected-1", collectionBody())); err != nil {
			t.Fatal(err)
		}
	}
	want := []string{
		"tenant-a/recovery-1 第 2 次 USD 5000 @2026-08-18T16:00:00Z",
		"tenant-a/recovery-1 收到 0 @2026-08-19T01:00:00Z",
	}
	if len(ledger.learned) != 2 || ledger.learned[0] != want[0] || ledger.learned[1] != want[1] {
		t.Fatalf("记了 %v", ledger.learned)
	}
}

func TestAnIncompleteWordFromSettlementIsPoison(t *testing.T) {
	amount, collection, ledger := recoveryConsumers(t)
	number := 0
	refuse := func(consumer recoveryConsumer, kind eventing.EventType, body func() map[string]any, field string, value any) {
		t.Helper()
		number++
		changed := body()
		if changed[field] = value; value == nil {
			delete(changed, field)
		}
		// 拒收即处置：不报错，否则它会占着分区头一直重投。
		if err := consumer.Consume(t.Context(), recoveryEnvelope(t, kind, fmt.Sprintf("poison-%d", number), changed)); err != nil || len(ledger.learned) != 0 {
			t.Errorf("%s 改成 %v：err = %v，记了 %v", field, value, err, ledger.learned)
		}
	}
	for _, field := range []string{"tenantId", "matter", "sequence", "currency", "totalMinor", "decidedAt"} {
		refuse(amount, veinbox.RecoveryAmountDecidedEventType, amountBody, field, nil)
	}
	refuse(amount, veinbox.RecoveryAmountDecidedEventType, amountBody, "totalMinor", 0)
	for _, field := range []string{"tenantId", "matter", "collectedMinor", "asOf"} {
		refuse(collection, veinbox.RecoveryCollectedEventType, collectionBody, field, nil)
	}
	refuse(collection, veinbox.RecoveryCollectedEventType, collectionBody, "collectedMinor", -1)
}
