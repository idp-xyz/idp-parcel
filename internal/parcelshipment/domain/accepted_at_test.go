package domain_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// 按接单起算的期限要的是接受决定作出的时间；委托没接受、包裹不在接受基线里，都没有这一刻。
func TestAcceptedAtIsTheDecisionMomentOfTheRequestCoveringTheParcel(t *testing.T) {
	accepted := acceptedWithVersions(t)
	decision, _ := accepted.AcceptanceDecision()
	at, present := accepted.AcceptedAtFor(mustValue(t, domain.NewDeclaredParcelID, "parcel-1"))
	if !present || at.IsZero() || !at.Equal(decision.DecidedAt()) {
		t.Fatalf("接单时间 = %s present=%v，want 接受决定的时间 %s", at, present, decision.DecidedAt())
	}
	if at, present := accepted.AcceptedAtFor(mustValue(t, domain.NewDeclaredParcelID, "parcel-9")); present || !at.IsZero() {
		t.Fatalf("不在接受基线里的包裹答出了 %s", at)
	}
	if at, present := submitted(t).AcceptedAtFor(mustValue(t, domain.NewDeclaredParcelID, "parcel-1")); present || !at.IsZero() {
		t.Fatalf("只提交未接受的委托答出了 %s", at)
	}
}
