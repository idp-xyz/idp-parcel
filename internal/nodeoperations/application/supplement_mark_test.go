package application_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/nodeoperations/application"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
)

// 本文件证补录号码编排（node-operations「补录货物上的号码」）：补完立即按补录的号走同一份身份判断；仍认不出也追加，补录的号此后
// 是按号找待重核的那个号；身份核对读不动什么也不写。替身沿用重核那一套。

func supplementNamed(fixture *recheckFixture, pending ports.ReceptionRecord, mark string) (application.SupplementMarkResult, error) {
	return fixture.recheck.Supplement(context.Background(), application.SupplementMarkCommand{
		TenantID: pending.Key.TenantID, Version: pending.JudgmentVersion,
		Mark: mark, RecordedBy: "issuer#clerk-1", Basis: "call-log-1",
	})
}

// Covers: 补录的号此刻仍认不出——与重核不同，照样追加一版「待识别 · 已核对」，问身份核对读口问的是补录的号；此后按原号找不到这一件，
// 按补录的号找得到，PS 形成那个号的关联后按号重核即形成收寄、意图一封。
func TestASupplementThatStillFindsNoCandidateIsKeptForTheDoorbell(t *testing.T) {
	fixture := newRecheckFixture(t)
	pending := fixture.receivePending(t, "delivery-1", "unit-1")
	fixture.answer(t, false)
	rows := fixture.rows()

	result, err := supplementNamed(fixture, pending, " TRACK-1 ")
	if err != nil || result.Outcome() != application.SupplementStillPending {
		t.Fatalf("补录 = %v err %v, want STILL_PENDING_IDENTIFICATION", result.Outcome(), err)
	}
	appended, _ := result.Record()
	if fixture.rows() != rows+1 || appended.Predecessor != pending.JudgmentVersion || appended.IdentityCheck != ports.IdentityChecked ||
		appended.Source.Mark != "BARCODE-1" || appended.Source.EffectiveMark() != "TRACK-1" || len(fixture.downstream.intents) != 0 {
		t.Fatalf("补录追加的一版 = %+v", appended)
	}
	if asked := fixture.identityAsked.asked; asked[len(asked)-1] != "TRACK-1" {
		t.Fatalf("身份核对读口问的是 %q, want 补录的号", asked[len(asked)-1])
	}

	if stale, err := fixture.recheck.RecheckByMark(context.Background(), pending.Key.TenantID, "BARCODE-1"); err != nil || len(stale) != 0 {
		t.Fatalf("按原号找到 %d 件 err %v, want 0", len(stale), err)
	}
	fixture.answer(t, false, "parcel-1")
	results, err := fixture.recheck.RecheckByMark(context.Background(), pending.Key.TenantID, "TRACK-1")
	if err != nil || len(results) != 1 || results[0].Outcome() != application.RecheckIntakeFormed || results[0].Rechecked() != appended.JudgmentVersion {
		t.Fatalf("按补录的号重核 = %v err %v, want 恰一件 INTAKE_FORMED、重核补录那一版", outcomesOf(results), err)
	}
	if len(fixture.downstream.intents) != 1 {
		t.Fatalf("意图 %d 封, want 1", len(fixture.downstream.intents))
	}
}

// Covers: 按补录的号唯一识别——追加一版`节点收寄已形成`、意图一封；同一版照同一个号再补答已有结果，换号答补录冲突，都不追加。
func TestASupplementThatIdentifiesFormsTheIntakeOnce(t *testing.T) {
	fixture := newRecheckFixture(t)
	pending := fixture.receivePending(t, "delivery-1", "unit-1")
	fixture.answer(t, false, "parcel-1")

	result, err := supplementNamed(fixture, pending, "TRACK-1")
	if err != nil || result.Outcome() != application.SupplementIntakeFormed {
		t.Fatalf("补录 = %v err %v, want INTAKE_FORMED", result.Outcome(), err)
	}
	formed, _ := result.Record()
	if association, associated := formed.Intake.Association(); !associated || association.String() != "parcel-1" || len(fixture.downstream.intents) != 1 {
		t.Fatalf("补录追加的一版 = %+v，意图 %d 封", formed, len(fixture.downstream.intents))
	}
	rows := fixture.rows()
	for mark, want := range map[string]application.SupplementOutcome{
		"TRACK-1": application.SupplementExistingResult,
		"TRACK-2": application.SupplementConflict,
	} {
		again, err := supplementNamed(fixture, pending, mark)
		if err != nil || again.Outcome() != want {
			t.Fatalf("再补 %s = %v err %v, want %v", mark, again.Outcome(), err, want)
		}
	}
	if fixture.rows() != rows || len(fixture.downstream.intents) != 1 {
		t.Fatal("再补追加了判断或交了意图")
	}
}

// Covers: 身份核对读不动——不形成答案、什么也不写，错误带 ErrParcelIdentityUnreadable，补录人稍后重试；号码只有空白答命令缺件。
func TestASupplementThatCannotReadTheIdentityWritesNothing(t *testing.T) {
	fixture := newRecheckFixture(t)
	pending := fixture.receivePending(t, "delivery-1", "unit-1")
	fixture.identity.err = errors.New("parcel shipment unreachable")
	rows := fixture.rows()

	if _, err := supplementNamed(fixture, pending, "TRACK-1"); !errors.Is(err, application.ErrParcelIdentityUnreadable) {
		t.Fatalf("补录 err = %v, want ErrParcelIdentityUnreadable", err)
	}
	if _, err := supplementNamed(fixture, pending, " \t"); !errors.Is(err, application.ErrSupplementCommandRejected) {
		t.Fatalf("空白号码 err = %v, want ErrSupplementCommandRejected", err)
	}
	if _, err := fixture.recheck.Supplement(context.Background(), application.SupplementMarkCommand{
		TenantID: pending.Key.TenantID, Version: mustValue(t, domain.NewIntakeResultVersion, "absent-1"),
		Mark: "TRACK-1", RecordedBy: "issuer#clerk-1", Basis: "call-log-1",
	}); !errors.Is(err, application.ErrRecheckSubjectNotFound) {
		t.Fatalf("册上没有的版本 err = %v, want ErrRecheckSubjectNotFound", err)
	}
	if fixture.rows() != rows || len(fixture.downstream.intents) != 0 {
		t.Fatal("读不动的补录追加了判断或交了意图")
	}
}
