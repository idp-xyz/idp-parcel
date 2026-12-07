package domain_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// 本文件钉「成员基线」组的判法：立得起来的当前提交版本已经满足这一组（至少一个包裹、成员不重号、补充不换成员），
// 判出一条版本级通过；规则包声明了这一组适用，委托就不再因为没人报这一组而永远停在`已提交`。

// Covers: 一份两件的已提交委托，「成员基线」出一条版本级通过，不按包裹逐件出。
func TestMemberBaselinePassesOnceForTheWholeVersion(t *testing.T) {
	request, err := domain.SubmitShipmentRequest(submitSpec(t, "parcel-1", "parcel-2"))
	if err != nil {
		t.Fatalf("建单：%v", err)
	}
	checks, err := request.MemberBaselineChecks()
	if err != nil {
		t.Fatal(err)
	}
	if len(checks) != 1 {
		t.Fatalf("checks = %d, want 1", len(checks))
	}
	check := checks[0]
	if check.Group() != domain.MemberBaselineCheck || check.Outcome() != domain.CheckPassed || check.DeclaredParcelID().String() != "" {
		t.Fatalf("check = %v %v %q, want 成员基线、通过、版本级", check.Group(), check.Outcome(), check.DeclaredParcelID().String())
	}
}

// Covers: 规则包声明了「成员基线」适用：少了这一组的结论不接受，并进 MemberBaselineChecks 的结论就接受。
func TestADeclaredMemberBaselineNoLongerHoldsTheRequestOpen(t *testing.T) {
	request, err := domain.SubmitShipmentRequest(submitSpec(t, "parcel-1", "parcel-2"))
	if err != nil {
		t.Fatalf("建单：%v", err)
	}
	var others []domain.AcceptanceCheck
	for _, check := range allGroupsPassing(t) {
		if check.Group() != domain.MemberBaselineCheck {
			others = append(others, check)
		}
	}

	open, err := request.Decide(decisionSpec(t, others))
	if err != nil {
		t.Fatalf("decide: %v", err)
	}
	if open.State() != domain.ShipmentRequestSubmitted {
		t.Fatalf("没有成员基线的结论：state = %v, want 仍是已提交", open.State())
	}

	baseline, err := request.MemberBaselineChecks()
	if err != nil {
		t.Fatal(err)
	}
	accepted, err := request.Decide(decisionSpec(t, append(others, baseline...)))
	if err != nil {
		t.Fatalf("decide: %v", err)
	}
	if accepted.State() != domain.ShipmentRequestAccepted {
		t.Fatalf("并进成员基线之后：state = %v, want 已接受", accepted.State())
	}
}
