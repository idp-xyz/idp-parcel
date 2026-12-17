package veinbox_test

import (
	"context"
	"encoding/json"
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

// 本文件对真实 PostgreSQL 证「赔付已核定」的消费门：译码齐全、恰一次、缺格即毒丸。

type claimCompensationRegisterDouble struct {
	recorded []domain.ClaimCompensation
	claims   []string
}

func (double *claimCompensationRegisterDouble) RecordClaimCompensation(
	_ context.Context, tenant domain.TenantID, batch domain.ClaimBatchReference, item domain.ClaimItemID, compensation domain.ClaimCompensation,
) error {
	double.claims = append(double.claims, tenant.String()+"/"+batch.String()+"/"+item.String())
	double.recorded = append(double.recorded, compensation)
	return nil
}

func claimCompensationConsumer(t *testing.T) (*veinbox.ClaimCompensationConsumer, *claimCompensationRegisterDouble) {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	store, err := inbox.NewStore(db)
	if err != nil {
		t.Fatal(err)
	}
	register := &claimCompensationRegisterDouble{}
	consumer, err := veinbox.NewClaimCompensationConsumer(db.Transactor(), store, register)
	if err != nil {
		t.Fatal(err)
	}
	return consumer, register
}

func claimCompensationEnvelope(t *testing.T, change func(map[string]any)) eventing.Envelope {
	t.Helper()
	body := map[string]any{
		"tenantId": "tenant-a", "claimBatch": "batch-1", "claimItem": "item-1", "conclusionVersion": 2, "sequence": 3,
		"currency": "USD", "totalMinor": 4900, "decidedAt": "2026-08-18T16:00:00Z",
	}
	if change != nil {
		change(body)
	}
	payload, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 8, 18, 16, 0, 0, 0, time.UTC)
	return eventing.Envelope{
		SpecVersion: eventing.SpecVersion, ID: "tenant-a/COMP-1/claim-compensation", Source: "idp-parcel/settlement-accounting",
		Type: veinbox.ClaimCompensationDecidedEventType, Version: 1, Scope: "tenant-a", Subject: "COMP-1",
		PartitionKey: "tenant-a/batch-1/item-1", OccurredAt: now, RecordedAt: now, ContentType: eventing.JSONContentType, Payload: payload,
	}
}

func TestADecidedCompensationIsRecordedOnItsClaimExactlyOnce(t *testing.T) {
	consumer, register := claimCompensationConsumer(t)
	envelope := claimCompensationEnvelope(t, nil)
	for range 2 {
		if err := consumer.Consume(t.Context(), envelope); err != nil {
			t.Fatal(err)
		}
	}
	if len(register.recorded) != 1 || register.claims[0] != "tenant-a/batch-1/item-1" {
		t.Fatalf("记了 %v", register.claims)
	}
	got := register.recorded[0]
	if currency, total := got.Amount(); got.Sequence() != 3 || got.ConclusionVersion() != 2 || currency != "USD" || total != 4900 {
		t.Fatalf("译出来 = %+v", got)
	}
}

func TestADecidedCompensationMissingAnythingIsPoison(t *testing.T) {
	for name, change := range map[string]func(map[string]any){
		"没有租户":  func(body map[string]any) { delete(body, "tenantId") },
		"没有索赔项": func(body map[string]any) { delete(body, "claimItem") },
		"没有第几次": func(body map[string]any) { delete(body, "sequence") },
		"没有结论版": func(body map[string]any) { delete(body, "conclusionVersion") },
		"没有币种":  func(body map[string]any) { delete(body, "currency") },
		"金额为负":  func(body map[string]any) { body["totalMinor"] = -1 },
		"没有时刻":  func(body map[string]any) { delete(body, "decidedAt") },
		"金额是文字": func(body map[string]any) { body["totalMinor"] = "4900" },
	} {
		t.Run(name, func(t *testing.T) {
			consumer, register := claimCompensationConsumer(t)
			// 拒收即处置：不报错，否则它会占着分区头一直重投。
			if err := consumer.Consume(t.Context(), claimCompensationEnvelope(t, change)); err != nil || len(register.recorded) != 0 {
				t.Fatalf("err = %v，记了 %d 次，want 拒收且没记", err, len(register.recorded))
			}
		})
	}
}
