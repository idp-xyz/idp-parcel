package application_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 人工登记的三条控制事实（dox/decisions.md「产品形态」）：录入人与原件成对、与事实同笔落留痕；同一件事重放不再记一条；没接
// 留痕册的装配宁可整笔不落。三条编排共用 manualEntryOf，这里用派送尝试那一条钉住它，交接与有效交付各走同样的几行。

type manualLedgerDouble struct {
	attempts []ports.DeliveryAttemptKey
	entries  []ports.ManualControlFactEntry
	err      error
}

func (double *manualLedgerDouble) RecordManualHandover(context.Context, ports.TransportHandoverKey, ports.ManualControlFactEntry) error {
	return errors.New("not used here")
}

func (double *manualLedgerDouble) RecordManualDeliveryAttempt(_ context.Context, key ports.DeliveryAttemptKey, entry ports.ManualControlFactEntry) error {
	if double.err != nil {
		return double.err
	}
	double.attempts = append(double.attempts, key)
	double.entries = append(double.entries, entry)
	return nil
}

func (double *manualLedgerDouble) RecordManualEffectiveDelivery(context.Context, ports.EffectiveDeliveryKey, domain.DeliveryResultVersion, ports.ManualControlFactEntry) error {
	return errors.New("not used here")
}

func manualAttemptFixture(t *testing.T, ledger ports.ManualControlFactLedger) *deliveryAttemptFixture {
	t.Helper()
	fixture := newDeliveryAttemptFixture(t)
	fixture.handler = application.NewRecordDeliveryAttemptHandler(application.RecordDeliveryAttemptDeps{
		Attempts:      fixture.store,
		Tasks:         fixture.tasks,
		Clock:         fixedClock{at: recordedAt},
		ManualEntries: ledger,
	})
	return fixture
}

func TestAManualDeliveryAttemptKeepsWhoEnteredItAndTheOriginal(t *testing.T) {
	ledger := &manualLedgerDouble{}
	fixture := manualAttemptFixture(t, ledger)
	command := fixture.command(fixture.delivered("parcel-1"))
	command.EnteredBy, command.Original = "https://id.syn.example#SYN-CLERK", " SYN-POD-0001 "

	if got := fixture.handle(command).Outcome().String(); got != "ATTEMPT_RECORDED" {
		t.Fatalf("outcome = %q, want ATTEMPT_RECORDED", got)
	}
	if len(ledger.entries) != 1 || ledger.attempts[0].Attempt.String() != "attempt-1" {
		t.Fatalf("ledger = %+v, want one entry for attempt-1", ledger.attempts)
	}
	if entry := ledger.entries[0]; entry.EnteredBy != "https://id.syn.example#SYN-CLERK" || entry.Original != "SYN-POD-0001" || !entry.EnteredAt.Equal(recordedAt) {
		t.Fatalf("entry = %+v, want the entrant, the trimmed original and the record's own time", entry)
	}

	// 同一件事重放答已有结果，不再记一条：留痕一事实至多一条。
	if got := fixture.handle(command).Outcome().String(); got != "EXISTING_RESULT" {
		t.Fatalf("replay outcome = %q, want EXISTING_RESULT", got)
	}
	if len(ledger.entries) != 1 {
		t.Fatalf("ledger entries after replay = %d, want still one", len(ledger.entries))
	}
}

func TestADeviceAttemptLeavesNoManualEntry(t *testing.T) {
	ledger := &manualLedgerDouble{}
	fixture := manualAttemptFixture(t, ledger)
	if got := fixture.handle(fixture.command(fixture.delivered("parcel-1"))).Outcome().String(); got != "ATTEMPT_RECORDED" {
		t.Fatalf("outcome = %q, want ATTEMPT_RECORDED", got)
	}
	if len(ledger.entries) != 0 {
		t.Fatalf("a device attempt left %d manual entries", len(ledger.entries))
	}
}

func TestAHalfManualAttemptIsNotAccepted(t *testing.T) {
	for name, pair := range map[string][2]string{
		"no original": {"https://id.syn.example#SYN-CLERK", ""},
		"no entrant":  {"", "SYN-POD-0001"},
	} {
		t.Run(name, func(t *testing.T) {
			ledger := &manualLedgerDouble{}
			fixture := manualAttemptFixture(t, ledger)
			command := fixture.command(fixture.delivered("parcel-1"))
			command.EnteredBy, command.Original = pair[0], pair[1]
			if got := fixture.handle(command).Outcome(); got != application.DeliveryAttemptNotAccepted {
				t.Fatalf("outcome = %s, want the attempt not accepted", got)
			}
			if fixture.store.saves != 0 || len(ledger.entries) != 0 {
				t.Fatalf("saves = %d, entries = %d: a half entry must write nothing", fixture.store.saves, len(ledger.entries))
			}
		})
	}
}

func TestAManualAttemptWithoutALedgerWritesNothing(t *testing.T) {
	fixture := newDeliveryAttemptFixture(t)
	command := fixture.command(fixture.delivered("parcel-1"))
	command.EnteredBy, command.Original = "https://id.syn.example#SYN-CLERK", "SYN-POD-0001"
	_, err := fixture.handler.Handle(context.Background(), command)
	if !errors.Is(err, application.ErrManualEntryLedgerNotWired) {
		t.Fatalf("err = %v, want ErrManualEntryLedgerNotWired", err)
	}
	if fixture.store.saves != 0 {
		t.Fatalf("saves = %d, want none", fixture.store.saves)
	}
}

func TestALedgerFailureFailsTheManualAttempt(t *testing.T) {
	fixture := manualAttemptFixture(t, &manualLedgerDouble{err: errors.New("ledger down")})
	command := fixture.command(fixture.delivered("parcel-1"))
	command.EnteredBy, command.Original = "https://id.syn.example#SYN-CLERK", "SYN-POD-0001"
	if _, err := fixture.handler.Handle(context.Background(), command); err == nil {
		t.Fatal("a ledger failure must surface as an error so the transaction rolls the attempt back")
	}
}
