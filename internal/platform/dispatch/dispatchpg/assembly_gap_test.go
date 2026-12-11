package dispatchpg_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch/dispatchpg"
)

type fixedClock struct{ at time.Time }

func (clock fixedClock) Now() time.Time { return clock.at }

// standingsByType 按类型名答处境；没列的答没有路也没登。
type standingsByType map[eventing.EventType]dispatch.RouteStanding

func (standings standingsByType) Standing(eventType eventing.EventType) dispatch.RouteStanding {
	return standings[eventType]
}

func parkAs(t *testing.T, db *bentopg.DB, store *dispatchpg.ParkedDeliveries, id string, eventType eventing.EventType, code eventing.FailureCode, at time.Time) {
	t.Helper()
	parked := abandonment(id, at, time.Time{})
	parked.Delivery.Envelope.Type = eventType
	parked.Code = code
	parked.Cause = errors.New("SYN " + string(code))
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		return store.Park(txCtx, parked)
	}); err != nil {
		t.Fatalf("停放 %s：%v", id, err)
	}
}

func parkedByID(t *testing.T, store *dispatchpg.ParkedDeliveries) map[string]dispatch.ParkedEntry {
	t.Helper()
	page, err := store.ListParked(t.Context(), dispatch.ParkedQuery{
		Scope: "SYN-TENANT-01", Limit: 50,
		Statuses: []dispatch.ParkedStatus{dispatch.ParkedWaiting, dispatch.ParkedAbandoned, dispatch.ParkedDelivered},
	})
	if err != nil {
		t.Fatalf("查阅停放表：%v", err)
	}
	entries := map[string]dispatch.ParkedEntry{}
	for _, entry := range page.Entries {
		entries[entry.EventID] = entry
	}
	return entries
}

// Covers: 装配缺口按此刻的发布通道自动了结——有路的那一类排回 WAITING、下一拍就送、记 ROUTE_WIRED；登为终局的那一类了结成
// DELIVERED、记 DECLARED_TERMINAL；仍没有路也没登的那一类原样等着；别的失败码不算缺口、不动。再对一遍什么也不动。
func TestAssemblyGapsAreRequeuedWhenRoutedAndSettledWhenTerminal(t *testing.T) {
	store, db := newStore(t)
	parkedAt := time.Date(2026, 12, 9, 8, 0, 0, 0, time.UTC)
	parkAs(t, db, store, "SYN-NOW-ROUTED", "syn-context.now-routed.happened", "dispatch.no_subscriber", parkedAt)
	parkAs(t, db, store, "SYN-NOW-TERMINAL", "syn-context.now-terminal.happened", "dispatch.no_subscriber", parkedAt)
	parkAs(t, db, store, "SYN-STILL-UNWIRED", "syn-context.still-unwired.happened", "dispatch.no_subscriber", parkedAt)
	parkAs(t, db, store, "SYN-ROUTED-BUT-FAILED", "syn-context.now-routed.happened", "dispatch.publish_failed", parkedAt)

	at := time.Date(2026, 12, 10, 9, 30, 0, 0, time.UTC)
	settler, err := dispatch.NewAssemblyGapSettler(store, db.Transactor(), standingsByType{
		"syn-context.now-routed.happened":   dispatch.StandingRouted,
		"syn-context.now-terminal.happened": dispatch.StandingTerminal,
	}, fixedClock{at: at})
	if err != nil {
		t.Fatalf("装装配缺口了结：%v", err)
	}
	outcome, err := settler.SettleOnce(t.Context())
	if err != nil || outcome != (dispatch.AssemblyGapOutcome{Requeued: 1, Settled: 1}) {
		t.Fatalf("第一遍 = %+v / %v，want 排回 1、了结 1", outcome, err)
	}

	entries := parkedByID(t, store)
	routed := entries["SYN-NOW-ROUTED"]
	if routed.Status != dispatch.ParkedWaiting || !routed.NextAttemptAt.Equal(at) || routed.AutomaticCause != dispatch.CauseRouteWired ||
		!routed.AutomaticCauseAt.Equal(at) || routed.RedriveAttempts != 0 || routed.HardFailures != 0 || routed.RedeliveryRequestedBy != "" {
		t.Fatalf("有路的那一份 = %+v，want WAITING、此刻就送、ROUTE_WIRED、计数清零、不冒充人的请求", routed)
	}
	terminal := entries["SYN-NOW-TERMINAL"]
	if terminal.Status != dispatch.ParkedDelivered || !terminal.DeliveredAt.Equal(at) || !terminal.NextAttemptAt.IsZero() ||
		terminal.AutomaticCause != dispatch.CauseDeclaredTerminal {
		t.Fatalf("登为终局的那一份 = %+v，want DELIVERED、DECLARED_TERMINAL", terminal)
	}
	for _, id := range []string{"SYN-STILL-UNWIRED", "SYN-ROUTED-BUT-FAILED"} {
		if entry := entries[id]; entry.Status != dispatch.ParkedAbandoned || entry.AutomaticCause != "" {
			t.Fatalf("%s = %+v，want 原样 ABANDONED、没有自动理由", id, entry)
		}
	}

	again, err := settler.SettleOnce(t.Context())
	if err != nil || again != (dispatch.AssemblyGapOutcome{}) {
		t.Fatalf("第二遍 = %+v / %v，want 什么也不动", again, err)
	}
	for id, before := range entries {
		after := parkedByID(t, store)[id]
		if after.Status != before.Status || !after.NextAttemptAt.Equal(before.NextAttemptAt) || after.AutomaticCause != before.AutomaticCause ||
			!after.AutomaticCauseAt.Equal(before.AutomaticCauseAt) {
			t.Fatalf("第二遍动了 %s：%+v → %+v", id, before, after)
		}
	}
}

// Covers: 缺口两口都只在调用方的事务里写读。
func TestAssemblyGapBookRefusesToRunOutsideATransaction(t *testing.T) {
	store, _ := newStore(t)
	if _, err := store.AssemblyGapTypes(t.Context()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("AssemblyGapTypes err = %v, want ErrTransactionRequired", err)
	}
	if _, err := store.ResolveAssemblyGaps(t.Context(), dispatch.AssemblyGapResolution{At: time.Now(), Routed: []eventing.EventType{"x.y.z"}}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("ResolveAssemblyGaps err = %v, want ErrTransactionRequired", err)
	}
}
