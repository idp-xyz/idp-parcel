package main

import (
	"context"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/outboxintent"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

type commissionHandoffClock struct{}

func (commissionHandoffClock) Now() time.Time { return beatInstant() }

// Covers: `AT-TF-109` 分发半边与 ADR-0202 决定六——生产的委托意图适配器入队的「委托已提交」信封没有消费者（ADR-0066），
// 登为终局事实：派发一拍送到零个订阅者即定稿 PUBLISHED，不记失败码、不停放，也不被别的路由误吃（终局与路由两处都登时
// 发布通道拒绝装配）。哪天登了消费者，从终局名单删掉它、这条用例随之改写，那正是它要提醒的事。
func TestTheTransportCommissionSubmittedEnvelopeSettlesAsATerminalFact(t *testing.T) {
	beat, db, store := wiredBeat(t)
	handoff, err := tfpostgres.NewOutboxTransportCommissionHandoff(db, store, commissionHandoffClock{})
	if err != nil {
		t.Fatalf("构造委托意图适配器：%v", err)
	}

	tenant, _ := tfdomain.NewTenantID("tenant-a")
	commissionRef, _ := tfdomain.NewTransportCommissionReference("SYN-COMMISSION-DCG23")
	provider, _ := tfdomain.NewServiceProviderReference("SYN-PARTY-CARRIER-TRUNK-01")
	agreement, _ := tfdomain.NewSupplierAgreementVersion("SYN-SUPPLIER-TRUNK-CN-SG-01", "v1")
	conditions, _ := tfdomain.NewConditionsSnapshotReference("SYN-CONDITIONS-01")
	role, _ := tfdomain.NewRoleSnapshotReference("SYN-ROLE-01")
	responsibility, _ := tfdomain.NewResponsibilitySnapshotReference("SYN-RESPONSIBILITY-01")
	member, _ := tfdomain.NewCarriedObjectReference("SYN-PARCEL-DCG23")
	draft, err := tfdomain.DraftTransportCommission(tfdomain.TransportCommissionDraftSpec{
		TenantID: tenant, Commission: commissionRef, Provider: provider, Agreement: agreement,
		Conditions: conditions, Role: role, Responsibility: responsibility,
		Members: []tfdomain.CarriedObjectReference{member}, SubmittedAt: beatInstant(),
	})
	if err != nil {
		t.Fatalf("委托草稿：%v", err)
	}
	snapshot, _ := tfdomain.NewAgreementSnapshotReference("SYN-SUPPLIER-TRUNK-CN-SG-01/v1")
	legalEntity, _ := tfdomain.NewProcurementLegalEntityReference("SYN-LE-01")
	commission, err := draft.Submit(snapshot, legalEntity)
	if err != nil {
		t.Fatalf("委托：%v", err)
	}
	record := tfports.TransportCommissionRecord{
		Key:           tfports.TransportCommissionKey{TenantID: tenant, Commission: commissionRef},
		ContentDigest: "TFC-1:synthetic",
		Commission:    commission,
		RecordedAt:    beatInstant(),
	}
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		return handoff.HandOffTransportCommission(txCtx, tfports.TransportCommissionIntent{Record: record})
	}); err != nil {
		t.Fatalf("入队委托意图：%v", err)
	}

	published, err := beat.DispatchOnce(t.Context())
	if err != nil {
		t.Fatalf("一拍：%v", err)
	}
	if published != 1 {
		t.Fatalf("委托信封没有按终局事实定稿：published = %d", published)
	}
	eventID := string(outboxintent.FingerprintEventID("transport-commission", "tenant-a", "SYN-COMMISSION-DCG23"))
	if got := outboxStatus(t, db, eventID); got != "PUBLISHED" {
		t.Fatalf("status = %q, want PUBLISHED", got)
	}
	if got := recordedFailureCode(t, db, eventID); got != "" {
		t.Fatalf("failure_code = %q, want 空", got)
	}
	if parked := parkedCodes(t, db); len(parked) != 0 {
		t.Fatalf("终局事实被停放了：%v", parked)
	}
}
