package postgres_test

import (
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// Covers: 发布给别的上下文读的「已了结的包裹」与托运自己的两处读口同一答案——有效取消即在，各份取消都被认定依据不成立就不在；
// 有当前终局即在、时刻取终局生效那一刻，终局失效就不在；一件至多一行，别的租户不受影响。
func TestTheEndedParcelViewFollowsTheEffectiveCancellationAndTheCurrentFinal(t *testing.T) {
	rig := newConflictDecisionRig(t)
	ended := func(tenant string) (by string, at time.Time) {
		t.Helper()
		rows, err := rig.pool.Query(t.Context(), `SELECT ended_by, ended_at FROM parcel_shipment.ended_parcel WHERE tenant_id = $1 AND ended_parcel = 'parcel-1'`, tenant)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		for count := 1; rows.Next(); count++ {
			if err := rows.Scan(&by, &at); err != nil || count > 1 {
				t.Fatalf("第 %d 行：%v", count, err)
			}
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		return by, at
	}
	expect := func(what, tenant, want string, wantAt time.Time) {
		t.Helper()
		if by, at := ended(tenant); by != want || !at.Equal(wantAt) {
			t.Fatalf("%s：答 %q、%v，要 %q、%v", what, by, at, want, wantAt)
		}
	}
	expect("什么都没发生", "tenant-1", "", time.Time{})

	rig.saveCancellation(t, "tenant-1", "req-1", "parcel-1", "PCXL-1", cancelRequestedAt)
	rig.saveCancellation(t, "tenant-1", "req-2", "parcel-1", "PCXL-2", cancelRequestedAt.Add(time.Hour))
	rig.saveCancellation(t, "tenant-2", "req-1", "parcel-1", "PCXL-1", cancelRequestedAt)
	expect("取消了两次", "tenant-1", "CANCELLED", cancelRequestedAt)

	for index, cancellation := range []string{"PCXL-1", "PCXL-2"} {
		at := cancelRequestedAt.Add(time.Duration(index) * time.Hour)
		key := rig.recordConflict(t, "tenant-1", conflictOf(t, "parcel-1", cancellation, "OFFSITE_PICKUP/v1", domain.NetworkIntakeBoundary, at, at.Add(-time.Minute)), conflictDetectedAt)
		rig.decide(t, decisionOf(t, key, domain.CancellationNotUpheld, "https://id.syn.example#alice"))
	}
	expect("两份取消都不成立", "tenant-1", "", time.Time{})
	expect("别的租户", "tenant-2", "CANCELLED", cancelRequestedAt)

	rig.saveFinal(t, refusalRecordOf(t, "tenant-1", "parcel-1", "ORV-0", "SYN-REASON"))
	expect("不采用的那一行", "tenant-1", "", time.Time{})
	rig.saveFinal(t, firstFinalRecord(t, "tenant-1", "parcel-1", "ORV-1", "digest-1"))
	expect("形成终局", "tenant-1", "FINAL", finalOccurredAt)
	rig.saveFinal(t, firstFinalRecord(t, "tenant-2", "parcel-1", "ORV-1", "digest-1"))
	expect("取消过又有终局", "tenant-2", "FINAL", finalOccurredAt)
	if _, err := rig.pool.Exec(t.Context(), `UPDATE parcel_shipment.final_outcome SET is_current = false WHERE tenant_id = 'tenant-1'`); err != nil {
		t.Fatal(err)
	}
	expect("终局失效", "tenant-1", "", time.Time{})
}
