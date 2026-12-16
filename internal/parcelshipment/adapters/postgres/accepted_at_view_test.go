package postgres_test

import (
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// 接单时间随快照往返：读回的就是接受决定作出的那一刻；别的租户、没声明过的包裹、只提交未接受的委托答没有，一件包裹落在两份已接受
// 委托里是歧义不是任选一份。
func TestAcceptedAtIsReadBackForAMemberOfAnAcceptedRequest(t *testing.T) {
	repository, transactor, _ := newShipmentRequests(t)
	acceptedRequestWithDeliveryPlaceChain(t, repository, transactor, "req-key-1", "request-1")
	parcel := mustBuild(t, domain.NewDeclaredParcelID, "parcel-1")

	decision, _ := mustFind(t, repository, t.Context(), "req-key-1").AcceptanceDecision()
	at, present, err := repository.LoadAcceptedAt(t.Context(), mustBuild(t, domain.NewTenantID, "tenant-1"), parcel)
	if err != nil || !present || at.IsZero() || !at.Equal(decision.DecidedAt()) {
		t.Fatalf("接单时间 = %s present=%v err=%v，want %s", at, present, err, decision.DecidedAt())
	}

	for name, item := range map[string][2]string{"他租户": {"tenant-b", "parcel-1"}, "没声明过的包裹": {"tenant-1", "parcel-9"}} {
		at, present, err := repository.LoadAcceptedAt(t.Context(),
			mustBuild(t, domain.NewTenantID, item[0]), mustBuild(t, domain.NewDeclaredParcelID, item[1]))
		if err != nil || present || !at.IsZero() {
			t.Fatalf("%s：%s present=%v err=%v", name, at, present, err)
		}
	}

	acceptedRequestWithDeliveryPlaceChain(t, repository, transactor, "req-key-2", "request-2")
	if _, _, err := repository.LoadAcceptedAt(t.Context(), mustBuild(t, domain.NewTenantID, "tenant-1"), parcel); !errors.Is(err, domain.ErrAmbiguousParcelTarget) {
		t.Fatalf("两份已接受委托同时声明一件包裹：err = %v", err)
	}
}
