package main

import (
	"errors"
	"fmt"
	"testing"

	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
	saparcelshipment "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelshipment"
)

// Covers: 取消信封在真路由表上到得了结算那一路，并由它回读取消册作答。这件包裹册上没有有效取消，是答案——入账、不放
// 份额、信封定稿。类型串写的是 PS 交出时的原样，结算那一侧的常量若写岔，这一封没有订阅者，inbox 里不会有它名下的行。
func TestTheCancellationEnvelopeReachesTheSettlementShareReleaseLane(t *testing.T) {
	beat, db, store := wiredBeat(t)
	enqueueForBeat(t, db, store, "cancel-1", "parcel-shipment.parcel-cancellation.recorded",
		`{"tenantId":"`+demoTenant+`","requestKey":"SYN-CANCEL-KEY-1","parcel":"SYN-PARCEL-01"}`)

	published, err := beat.DispatchOnce(t.Context())
	if err != nil {
		t.Fatalf("一拍：%v", err)
	}
	if published != 1 {
		t.Fatalf("published = %d, want 1；失败码 = %q", published, recordedFailureCode(t, db, "cancel-1"))
	}
	querier, err := db.ReadExecutor(t.Context())
	if err != nil {
		t.Fatalf("取读执行器：%v", err)
	}
	var status string
	query := `SELECT status FROM ` + migrate.SchemaBento + `.inbox WHERE event_id = $1 AND consumer = $2`
	if err := querier.QueryRow(t.Context(), query, "cancel-1",
		"settlement-accounting/release-occupation-share-on-parcel-cancellation").Scan(&status); err != nil {
		t.Fatalf("结算那一路没有 inbox 行：%v", err)
	}
	if status != "PROCESSED" {
		t.Fatalf("结算那一路 inbox status = %q, want PROCESSED", status)
	}
	if sainbox.ParcelCancellationRecordedEventType != "parcel-shipment.parcel-cancellation.recorded" {
		t.Fatalf("结算认的类型串 = %q", sainbox.ParcelCancellationRecordedEventType)
	}
}

// Covers: 这一路的未决名单只收续办那一枚；键译不成本上下文的词是坏信封，不在名单里。名单取生产切片本身。
func TestTheShareReleaseLaneRegistersOnlyItsResumableSentinel(t *testing.T) {
	listed := func(target error) bool {
		for _, sentinel := range releaseShareOnCancellationUndecidedSentinels {
			if errors.Is(target, sentinel) {
				return true
			}
		}
		return false
	}
	if !listed(fmt.Errorf("%w: stalled", saparcelshipment.ErrReleaseShareUndecided)) {
		t.Fatal("续办哨兵不在名单里")
	}
	if listed(fmt.Errorf("%w: tenant", saparcelshipment.ErrUntranslatableAnswer)) {
		t.Fatal("坏信封被当成了未决")
	}
}
