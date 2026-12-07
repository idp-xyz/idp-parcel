package application_test

import (
	"context"
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// 本文件钉受理决定这一步对「成员基线」组的接法：规则包声明这一组适用时出一条通过、委托照常接受；没声明就不出这一组的结果。

// Covers: 声明了「成员基线」适用，委托接受，决定里有这一组的通过——不再因为没人报这一组而停在`已提交`。
func TestADeclaredMemberBaselineIsJudgedAndTheRequestAccepted(t *testing.T) {
	fixture := newDecisionFixture(t)
	fixture.commercial.applicable = []domain.AcceptanceCheckGroup{
		domain.PreAcceptanceFinancialControlCheck, domain.NetworkReachabilityCheck, domain.MemberBaselineCheck,
	}

	result, err := fixture.handler.Handle(context.Background(), fixture.command(t))
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if result.State() != domain.ShipmentRequestAccepted {
		t.Fatalf("state = %v pending = %v, want 接受", result.State(), result.PendingReason())
	}
	decision, _ := result.AcceptanceDecision()
	judged := false
	for _, check := range decision.Checks() {
		if check.Group() == domain.MemberBaselineCheck && check.Outcome() == domain.CheckPassed {
			judged = true
		}
	}
	if !judged {
		t.Fatal("决定里没有「成员基线」的通过")
	}
}

// Covers: 规则包没声明「成员基线」，就不出这一组的结果。
func TestMemberBaselineIsNotJudgedWhenTheGroupIsNotDeclared(t *testing.T) {
	fixture := newDecisionFixture(t)

	result, err := fixture.handler.Handle(context.Background(), fixture.command(t))
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if result.State() != domain.ShipmentRequestAccepted {
		t.Fatalf("state = %v pending = %v, want 照常接受", result.State(), result.PendingReason())
	}
	decision, _ := result.AcceptanceDecision()
	for _, check := range decision.Checks() {
		if check.Group() == domain.MemberBaselineCheck {
			t.Fatal("没声明的「成员基线」组出了结果")
		}
	}
}
