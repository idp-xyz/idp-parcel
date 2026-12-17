package sainbox_test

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
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
)

// 本文件对真实 PostgreSQL 证「对方的定论」的消费门：译码齐全、恰一次、缺格或金额与答复对不上即毒丸。

type recoveryVerdictRecorderDouble struct{ verdicts []application.RecoveryVerdict }

func (double *recoveryVerdictRecorderDouble) Record(_ context.Context, verdict application.RecoveryVerdict) error {
	double.verdicts = append(double.verdicts, verdict)
	return nil
}

func recoveryResponseConsumer(t *testing.T) (*sainbox.RecoveryResponseRecordedConsumer, *recoveryVerdictRecorderDouble) {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	store, err := inbox.NewStore(db)
	if err != nil {
		t.Fatal(err)
	}
	recorder := &recoveryVerdictRecorderDouble{}
	consumer, err := sainbox.NewRecoveryResponseRecordedConsumer(db.Transactor(), store, recorder)
	if err != nil {
		t.Fatal(err)
	}
	return consumer, recorder
}

func recoveryResponseEnvelope(t *testing.T, id string, changes map[string]any) eventing.Envelope {
	t.Helper()
	body := map[string]any{
		"tenantId": "tenant-a", "matter": "RM-1", "parcel": "parcel-1", "counterparty": "SYN-HAIYU", "legalEntity": "entity-1",
		"response": 2, "answer": "PARTIALLY_ACCEPTED", "reference": "SYN-REPLY-1", "currency": "USD", "acceptedMinor": 3000,
		"amountSequence": 1, "respondedAt": "2026-09-01T08:00:00Z",
	}
	for field, value := range changes {
		if value == nil {
			delete(body, field)
			continue
		}
		body[field] = value
	}
	payload, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 9, 1, 8, 0, 0, 0, time.UTC)
	return eventing.Envelope{
		SpecVersion: eventing.SpecVersion, ID: eventing.EventID(id), Source: "idp-parcel/visibility-exception",
		Type: sainbox.RecoveryResponseRecordedEventType, Version: 1, Scope: "tenant-a", Subject: "RM-1", PartitionKey: "tenant-a/RM-1",
		OccurredAt: now, RecordedAt: now, ContentType: eventing.JSONContentType, Payload: payload,
	}
}

func TestAVerdictIsRecordedExactlyOnce(t *testing.T) {
	consumer, recorder := recoveryResponseConsumer(t)
	for range 2 {
		if err := consumer.Consume(t.Context(), recoveryResponseEnvelope(t, "accepted", nil)); err != nil {
			t.Fatal(err)
		}
	}
	rejected := map[string]any{"answer": "REJECTED", "response": 3, "currency": nil, "acceptedMinor": nil, "amountSequence": nil}
	if err := consumer.Consume(t.Context(), recoveryResponseEnvelope(t, "rejected", rejected)); err != nil {
		t.Fatal(err)
	}
	if len(recorder.verdicts) != 2 {
		t.Fatalf("记了 %+v", recorder.verdicts)
	}
	accepted := recorder.verdicts[0]
	if accepted.Matter.String() != "RM-1" || accepted.Counterparty.String() != "SYN-HAIYU" || accepted.LegalEntity.String() != "entity-1" ||
		accepted.Parcel.String() != "parcel-1" || accepted.Response != 2 || accepted.Reference != "SYN-REPLY-1" || accepted.Currency != "USD" ||
		accepted.AcceptedMinor != 3000 || accepted.AmountSequence != 1 || !accepted.RespondedAt.Equal(time.Date(2026, 9, 1, 8, 0, 0, 0, time.UTC)) {
		t.Fatalf("译出来 = %+v", accepted)
	}
	if refused := recorder.verdicts[1]; refused.AcceptedMinor != 0 || refused.Response != 3 {
		t.Fatalf("拒赔译出来 = %+v", refused)
	}
}

func TestAVerdictThatDoesNotAddUpIsPoison(t *testing.T) {
	consumer, recorder := recoveryResponseConsumer(t)
	spoils := []map[string]any{
		{"answer": "UNDER_REVIEW"}, {"answer": "REJECTED"}, {"acceptedMinor": 0}, {"response": 0},
	}
	for _, field := range []string{"tenantId", "matter", "parcel", "counterparty", "legalEntity", "response", "answer", "reference",
		"currency", "acceptedMinor", "amountSequence", "respondedAt"} {
		spoils = append(spoils, map[string]any{field: nil})
	}
	for index, changes := range spoils {
		// 拒收即处置：不报错，否则它会占着分区头一直重投。
		if err := consumer.Consume(t.Context(), recoveryResponseEnvelope(t, fmt.Sprintf("poison-%d", index), changes)); err != nil || len(recorder.verdicts) != 0 {
			t.Errorf("%v：err = %v，记了 %+v", changes, err, recorder.verdicts)
		}
	}
}
