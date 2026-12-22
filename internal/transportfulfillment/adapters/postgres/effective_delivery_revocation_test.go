package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

var revocationFixture = ports.DeliveryRevocation{
	RevokedAt: deliveredAtFixture.Add(time.Hour), Reason: "SYN-NOT-RECEIVED", Original: "SYN-DISPUTE-01",
	RevokedBy: "SYN-OPERATOR-01", RecordedAt: deliveredAtFixture.Add(2 * time.Hour),
}

// 撤销记在当前版上：两条读路都带得出五格，一版只撤一次，指名旧版撤不动，撤销之后更正翻不动它。
func TestARevokedDeliveryStaysCurrentAndCannotBeCorrected(t *testing.T) {
	repository, transactor, _ := newEffectiveDeliveries(t)
	ctx := t.Context()
	record := deliveryRecord(t, "pod-1", "delivery/v1")
	mustSaveDelivery(t, transactor, ctx, repository, record)

	revoke := func(version string) bool {
		t.Helper()
		var revoked bool
		mustWithinDeliveryTransaction(t, transactor, ctx, func(txCtx context.Context) error {
			var err error
			revoked, err = repository.RevokeEffectiveDelivery(txCtx, record.Key, deliveryValue(t, domain.NewDeliveryResultVersion, version), revocationFixture)
			return err
		})
		return revoked
	}
	if revoke("delivery/v0") {
		t.Fatal("撤掉了一版不在册的签收")
	}
	if !revoke("delivery/v1") || revoke("delivery/v1") {
		t.Fatal("当前版应恰好撤销一次")
	}
	current, _, err := repository.FindByKey(ctx, record.Key)
	if err != nil || current.Revocation == nil || *current.Revocation != revocationFixture {
		t.Fatalf("当前版读回的撤销 = %+v err=%v", current.Revocation, err)
	}
	byVersion, _, err := repository.FindByKeyAndVersion(ctx, record.Key, record.Delivery.Version())
	if err != nil || byVersion.Revocation == nil || *byVersion.Revocation != revocationFixture {
		t.Fatalf("按版本读回的撤销 = %+v err=%v", byVersion.Revocation, err)
	}

	corrected, err := record.Delivery.CorrectProof(
		deliveryValue(t, domain.NewDeliveryProofReference, "pod-2"), deliveryValue(t, domain.NewDeliveryResultVersion, "delivery/v2"), deliveredAtFixture.Add(3*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	mustWithinDeliveryTransaction(t, transactor, ctx, func(txCtx context.Context) error {
		superseded, err := repository.Supersede(txCtx, ports.EffectiveDeliveryRecord{Key: record.Key, ContentDigest: record.ContentDigest, Delivery: corrected})
		if superseded {
			t.Error("更正顶替了一份已撤销的签收")
		}
		return err
	})
}

func TestTheDeliveryRevocationWritesRefuseToRunOutsideATransaction(t *testing.T) {
	handoff, db, _ := newDeliveryHandoffFixture(t)
	repository, err := adapter.NewEffectiveDeliveries(db)
	if err != nil {
		t.Fatal(err)
	}
	record := deliveryRecord(t, "pod-1", "delivery/v1")
	if _, err := repository.RevokeEffectiveDelivery(t.Context(), record.Key, record.Delivery.Version(), revocationFixture); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务撤销应返回 ErrTransactionRequired，实得：%v", err)
	}
	if err := handoff.HandOffEffectiveDeliveryRevocation(t.Context(), record); err == nil {
		t.Error("没撤销的签收入了撤销信封")
	}
	record.Revocation = &revocationFixture
	if err := handoff.HandOffEffectiveDeliveryRevocation(t.Context(), record); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务入队应返回 ErrTransactionRequired，实得：%v", err)
	}
}
