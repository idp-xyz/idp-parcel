package application_test

import (
	"context"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

type undecidedQueueDouble struct{ waitingBefore time.Time }

func (double *undecidedQueueDouble) ListUndecidedRequests(
	_ context.Context, _ domain.ShipmentReadScope, waitingBefore time.Time, _ int, _ cataloguepage.Query,
) (cataloguepage.Result[ports.UndecidedRequestRecord], error) {
	double.waitingBefore = waitingBefore
	return cataloguepage.Result[ports.UndecidedRequestRecord]{}, nil
}

func TestUndecidedRequestsAreListedOnceTheProductGraceHasPassed(t *testing.T) {
	now := time.Date(2026, 8, 20, 12, 0, 0, 0, time.UTC)
	queue := &undecidedQueueDouble{}
	handler, err := application.NewListUndecidedRequestsHandler(queue, fixedClock{at: now})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := handler.ListUndecidedRequests(t.Context(), nil, 10, cataloguepage.Query{}); err != nil {
		t.Fatal(err)
	}
	if !queue.waitingBefore.Equal(now.Add(-application.UndecidedRequestGrace)) {
		t.Fatalf("截止时刻 = %s", queue.waitingBefore)
	}
	if _, err := application.NewListUndecidedRequestsHandler(nil, fixedClock{at: now}); err == nil {
		t.Fatal("缺读口要拒绝装配")
	}
	if _, err := application.NewListUndecidedRequestsHandler(queue, nil); err == nil {
		t.Fatal("缺钟要拒绝装配")
	}
}
