package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// Covers: 人工录入的承运答复留痕只在事务里写——它与那一份答复同笔，答复回滚时这一条也不该留下。
func TestManualBookingAnswerEntriesRefuseToRunOutsideATransaction(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	entries, err := adapter.NewBookingAnswerManualEntries(db)
	if err != nil {
		t.Fatal(err)
	}
	if err := entries.RecordManualBookingAnswer(t.Context(), ports.ManualBookingAnswer{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外记人工录入留痕：%v，want ErrTransactionRequired", err)
	}
}

// Covers: 录入人按租户、订舱与答复标识认：在册的交回那个人，另一份答复或另一租户的同号订舱答没有。
func TestTheEntrantOfAManualBookingAnswerIsReadBackByItsExactKey(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	entries, err := adapter.NewBookingAnswerManualEntries(db)
	if err != nil {
		t.Fatal(err)
	}
	keyOf := func(tenant string) ports.BookingKey {
		id, tenantErr := domain.NewTenantID(tenant)
		booking, bookingErr := domain.NewBookingReference("SYN-BOOKING-ENTRANT")
		if err := errors.Join(tenantErr, bookingErr); err != nil {
			t.Fatal(err)
		}
		return ports.BookingKey{TenantID: id, Booking: booking}
	}
	acceptanceOf := func(value string) domain.CarrierAcceptanceReference {
		acceptance, err := domain.NewCarrierAcceptanceReference(value)
		if err != nil {
			t.Fatal(err)
		}
		return acceptance
	}
	if err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
		return entries.RecordManualBookingAnswer(ctx, ports.ManualBookingAnswer{Key: keyOf("SYN-TENANT-A"), Acceptance: acceptanceOf("BKGMANUAL/1"),
			EnteredBy: "OPERATOR/https://issuer#alice", Original: "SYN-MAIL-1", EnteredAt: time.Date(2026, 12, 22, 1, 0, 0, 0, time.UTC)})
	}); err != nil {
		t.Fatal(err)
	}
	for _, probe := range []struct{ tenant, acceptance, want string }{
		{"SYN-TENANT-A", "BKGMANUAL/1", "OPERATOR/https://issuer#alice"}, {"SYN-TENANT-A", "BKGMANUAL/2", ""}, {"SYN-TENANT-B", "BKGMANUAL/1", ""},
	} {
		if got, found, err := entries.BookingAnswerEnteredBy(t.Context(), keyOf(probe.tenant), acceptanceOf(probe.acceptance)); err != nil || got != probe.want || found != (probe.want != "") {
			t.Errorf("%+v：%q %v %v", probe, got, found, err)
		}
	}
}
