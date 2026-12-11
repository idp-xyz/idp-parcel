package dispatch

import (
	"testing"
	"time"
)

// 退避从起步间隔的两倍起翻倍，封顶不溢出：停放之前已在分区里按起步间隔试过一整轮预算。
func TestRedriveBackoffDoublesFromTwiceTheRetryIntervalUpToTheCeiling(t *testing.T) {
	policy := RedrivePolicy{RetryAfter: 10 * time.Second, BackoffCeiling: time.Hour, Horizon: 7 * 24 * time.Hour, MaxHardFailures: 3}
	want := []time.Duration{20 * time.Second, 40 * time.Second, 80 * time.Second, 160 * time.Second}
	for n, expected := range want {
		if got := policy.backoff(uint32(n)); got != expected {
			t.Errorf("backoff(%d) = %s, want %s", n, got, expected)
		}
	}
	if got := policy.backoff(40); got != time.Hour {
		t.Errorf("backoff(40) = %s, want 封顶 1h", got)
	}
	if got := policy.backoff(4_000_000_000); got != time.Hour {
		t.Errorf("backoff 很大的次数 = %s, want 封顶 1h、不溢出", got)
	}
	if !policy.firstRedriveAt(failurePublishFailed, time.Now()).IsZero() {
		t.Error("硬失败停放后不该排自动重投")
	}
}
