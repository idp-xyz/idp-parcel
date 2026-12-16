package parcelshipment_test

import (
	"context"
	"errors"
	"testing"
	"time"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/parcelshipment"
	vedomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	veports "go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

type acceptedAtDouble struct {
	at      time.Time
	present bool
	err     error
	asked   string
}

func (double *acceptedAtDouble) LoadAcceptedAt(
	_ context.Context, tenant psdomain.TenantID, parcel psdomain.DeclaredParcelID,
) (time.Time, bool, error) {
	double.asked = tenant.String() + "/" + parcel.String()
	return double.at, double.present, double.err
}

type parcelFactsDouble struct {
	records []veports.FactRecord
	err     error
	asked   string
}

func (double *parcelFactsDouble) FindByParcel(
	_ context.Context, tenant vedomain.TenantID, parcel vedomain.TrackedParcelReference,
) ([]veports.FactRecord, error) {
	double.asked = tenant.String() + "/" + parcel.String()
	return double.records, double.err
}

func made[T any](t *testing.T, construct func(string) (T, error), raw string) T {
	t.Helper()
	value, err := construct(raw)
	if err != nil {
		t.Fatalf("构造 %q：%v", raw, err)
	}
	return value
}

// 签收与我方收到从本上下文的事实里取，接单问委托那一侧：各问各的，不拿一侧的「没有」去另一侧补。
func TestClaimStartFactsAsksTheSideThatHoldsTheEvent(t *testing.T) {
	ctx := context.Background()
	deliveredAt := time.Date(2026, 12, 1, 2, 0, 0, 0, time.UTC)
	acceptedAt := time.Date(2026, 11, 20, 2, 0, 0, 0, time.UTC)
	delivered, err := vedomain.NewAcceptedSourceFact(vedomain.AcceptedSourceFactSpec{
		Source:     vedomain.SourceTransportFulfillment,
		Parcel:     made(t, vedomain.NewTrackedParcelReference, "parcel-1"),
		Fact:       made(t, vedomain.NewSourceFactReference, "delivery/1"),
		Kind:       made(t, vedomain.NewSourceFactKind, vedomain.EffectiveDeliveryFactKind),
		Version:    made(t, vedomain.NewSourceFactVersion, "v1"),
		OccurredAt: deliveredAt, EffectiveAt: deliveredAt, ReceivedAt: deliveredAt,
	})
	if err != nil {
		t.Fatalf("签收事实：%v", err)
	}
	tenant := made(t, vedomain.NewTenantID, "tenant-1")
	target := made(t, vedomain.NewRequestScopeReference, "parcel-1")

	facts := &parcelFactsDouble{records: []veports.FactRecord{{Fact: delivered}}}
	acceptances := &acceptedAtDouble{at: acceptedAt, present: true}
	source, err := parcelshipment.NewClaimStartFacts(facts, acceptances)
	if err != nil {
		t.Fatal(err)
	}

	at, found, err := source.ClaimStartedAt(ctx, tenant, target, vedomain.ClaimStartsWhenDelivered)
	if err != nil || !found || !at.Equal(deliveredAt) || facts.asked != "tenant-1/parcel-1" || acceptances.asked != "" {
		t.Fatalf("签收 = %s found=%v err=%v；问了 %q / %q", at, found, err, facts.asked, acceptances.asked)
	}
	if at, found, err := source.ClaimStartedAt(ctx, tenant, target, vedomain.ClaimStartsWhenReceived); err != nil || found {
		t.Fatalf("没有收寄事实却答了 %s found=%v err=%v", at, found, err)
	}
	facts.asked = ""
	at, found, err = source.ClaimStartedAt(ctx, tenant, target, vedomain.ClaimStartsWhenOrderAccepted)
	if err != nil || !found || !at.Equal(acceptedAt) || acceptances.asked != "tenant-1/parcel-1" || facts.asked != "" {
		t.Fatalf("接单 = %s found=%v err=%v；问了 %q / %q", at, found, err, facts.asked, acceptances.asked)
	}

	if _, _, err := source.ClaimStartedAt(ctx, tenant, target, vedomain.ClaimStartEventInvalid); !errors.Is(err, parcelshipment.ErrClaimStartUntranslatable) {
		t.Fatalf("封闭集之外的起算事件：err = %v", err)
	}
	down := errors.New("store down")
	facts.err, acceptances.err = down, down
	for _, event := range []vedomain.ClaimStartEvent{vedomain.ClaimStartsWhenDelivered, vedomain.ClaimStartsWhenOrderAccepted} {
		if _, found, err := source.ClaimStartedAt(ctx, tenant, target, event); !errors.Is(err, down) || found {
			t.Fatalf("%s 的依赖调不通：found=%v err=%v，不该折成「还没有」", event, found, err)
		}
	}
}

func TestClaimStartFactsNeedsBothSides(t *testing.T) {
	if _, err := parcelshipment.NewClaimStartFacts(nil, &acceptedAtDouble{}); err == nil {
		t.Fatal("缺事实库也装上了")
	}
	if _, err := parcelshipment.NewClaimStartFacts(&parcelFactsDouble{}, nil); err == nil {
		t.Fatal("缺委托那一侧也装上了")
	}
}
