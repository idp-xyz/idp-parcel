package application_test

import (
	"context"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

type stalledObjectQueueDouble struct{ cutoffs ports.StalledObjectCutoffs }

func (double *stalledObjectQueueDouble) ListStalledObjects(
	_ context.Context, _ domain.TenantID, _ customerscope.Visibility, cutoffs ports.StalledObjectCutoffs, _ int, _ cataloguepage.Query,
) (cataloguepage.Result[ports.StalledObjectRow], error) {
	double.cutoffs = cutoffs
	return cataloguepage.Result[ports.StalledObjectRow]{}, nil
}

func TestStalledObjectsAreJudgedAgainstThisMomentAndTheProductGrace(t *testing.T) {
	now := time.Date(2026, 8, 20, 12, 0, 0, 0, time.UTC)
	queue := &stalledObjectQueueDouble{}
	handler, err := application.NewListStalledObjectsHandler(queue, fixedClock{at: now})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := handler.ListStalledObjects(t.Context(), domain.TenantID{}, customerscope.All(), 10, cataloguepage.Query{}); err != nil {
		t.Fatal(err)
	}
	if !queue.cutoffs.Now.Equal(now) || !queue.cutoffs.SilentBefore.Equal(now.Add(-application.CarrierSilenceGrace)) {
		t.Fatalf("截止时刻 = %+v", queue.cutoffs)
	}
	if _, err := application.NewListStalledObjectsHandler(nil, fixedClock{at: now}); err == nil {
		t.Fatal("缺读口要拒绝装配")
	}
	if _, err := application.NewListStalledObjectsHandler(queue, nil); err == nil {
		t.Fatal("缺钟要拒绝装配")
	}
}
