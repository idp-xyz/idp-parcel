package ruleversion

import (
	"testing"
	"time"
)

func TestApprovalVersionsKeepCurrentUntilIndependentReview(t *testing.T) {
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	other := true
	request := Request{Event: Event{RequestID: "SYN-1", Action: "SUBMIT", Reason: "初始配置", At: now, Actor: "SYN-ISS#SYN-ADMIN"}, Distinct: &other, RequireRead: true}
	const read = "SYN-READ"
	v, err := Next(nil, request, read)
	if err != "" || v.Version != 1 || v.State != "APPROVED" || !v.Distinct {
		t.Fatalf("初始化 %v %s", v, err)
	}
	history := []Row{v}
	request.Version = 1
	request.RequireRead = false
	request.RequestID = "SYN-2"
	scheduled := now.Add(time.Hour)
	request.EffectiveAt = &scheduled
	pending, err := Next(history, request, read)
	if err != "" || pending.State != "PENDING" {
		t.Fatalf("降低权限未触发复核 %s", err)
	}
	history = append(history, pending)
	review := Request{Event: Event{RequestID: "SYN-3", Action: "APPROVE", Reason: "核对通过", At: now, Actor: request.Actor}, Version: 2}

	if _, problem := Next(history, review, read); problem != "SELF_REVIEW" {
		t.Fatal(problem)
	}
	review.Actor = "SYN-ISS#SYN-OTHER"
	approved, err := Next(history, review, read)
	if err != "" || approved.State != "APPROVED" || !approved.EffectiveAt.Equal(scheduled) || len(approved.Events) != 2 {
		t.Fatal(approved, err)
	}
	history[1] = approved
	if _, p := Next(history, review, read); p != "CONTENT_CONFLICT" {
		t.Fatal(p)
	}
	if currentApproval(history, now).Version != 1 || currentApproval(history, scheduled).Version != 2 {
		t.Fatal("定时切换错误")
	}
	request.Version = 2
	request.EffectiveAt = nil
	other = false
	if _, p := Next(history, request, read); p != "OUTSTANDING_CHANGE" {
		t.Fatal(p)
	}
	request.At = scheduled
	lowered, err := Next(history, request, read)
	if err != "" || lowered.State != "PENDING" {
		t.Fatal(err, lowered)
	}
}
