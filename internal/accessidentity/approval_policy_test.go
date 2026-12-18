package accessidentity

import (
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/ruleversion"
)

func TestApprovalVersionsKeepCurrentUntilIndependentReview(t *testing.T) {
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	other := true
	request := ApprovalChange{RequestID: "SYN-1", Action: "SUBMIT", Reason: "初始配置", Items: []PolicyItem{{Kind: CommercialApproval, Distinct: &other, RequireRead: true}}}
	actor := "SYN-ISS#SYN-ADMIN"
	v, err := nextApproval(nil, request, request.Items[0], actor, now)
	if err != "" || v.Version != 1 || v.State != "APPROVED" || !v.Distinct {
		t.Fatalf("初始化 %v %s", v, err)
	}
	history := []ruleversion.Row{v}
	request.Items[0].Version = 1
	request.Items[0].RequireRead = false
	request.RequestID = "SYN-2"
	scheduled := now.Add(time.Hour)
	request.EffectiveAt = &scheduled
	pending, err := nextApproval(history, request, request.Items[0], actor, now)
	if err != "" || pending.State != "PENDING" {
		t.Fatalf("降低权限未触发复核 %s", err)
	}
	history = append(history, pending)
	review := ApprovalChange{RequestID: "SYN-3", Action: "APPROVE", Reason: "核对通过"}
	item := PolicyItem{Kind: CommercialApproval, Version: 2}
	if _, problem := nextApproval(history, review, item, actor, now); problem != "SELF_REVIEW" {
		t.Fatal(problem)
	}
	approved, err := nextApproval(history, review, item, "SYN-ISS#SYN-OTHER", now)
	if err != "" || approved.State != "APPROVED" || !approved.EffectiveAt.Equal(scheduled) || len(approved.Events) != 2 {
		t.Fatal(approved, err)
	}
	history[1] = approved
	if _, p := nextApproval(history, review, item, "SYN-ISS#SYN-OTHER", now); p != "CONTENT_CONFLICT" {
		t.Fatal(p)
	}
	if currentApproval(history, now).Version != 1 || currentApproval(history, scheduled).Version != 2 {
		t.Fatal("定时切换错误")
	}
	request.Items[0].Version = 2
	request.EffectiveAt = nil
	other = false
	if _, p := nextApproval(history, request, request.Items[0], actor, now); p != "OUTSTANDING_CHANGE" {
		t.Fatal(p)
	}
	lowered, err := nextApproval(history, request, request.Items[0], actor, scheduled)
	if err != "" || lowered.State != "PENDING" {
		t.Fatal(err, lowered)
	}
}
