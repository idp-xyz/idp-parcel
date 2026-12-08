package domain_test

import (
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
)

func asOfAt(t *testing.T, at time.Time) domain.JudgmentAsOf {
	t.Helper()
	semantic, err := domain.NewAsOfSemantic("SUBMISSION_RECEIPT")
	if err != nil {
		t.Fatal(err)
	}
	strategy, err := domain.NewAsOfStrategyVersion("asof-strategy/v1")
	if err != nil {
		t.Fatal(err)
	}
	asOf, err := domain.NewJudgmentAsOf(semantic, at, strategy)
	if err != nil {
		t.Fatal(err)
	}
	return asOf
}

// 判断范围按登记册精度（微秒）比适用时点：微秒以下的差不是另一个范围，微秒上的差是。
func TestTheJudgmentScopeComparesTheAsOfAtRegistryPrecision(t *testing.T) {
	base := time.Date(2026, 12, 8, 7, 0, 18, 357307000, time.UTC)
	key := domain.ReachabilityJudgmentKey{AsOf: asOfAt(t, base.Add(26*time.Nanosecond))}
	if !key.SameJudgmentScope(domain.ReachabilityJudgmentKey{AsOf: asOfAt(t, base)}) {
		t.Fatal("只差微秒以下的两个时点被当成两个范围")
	}
	if key.SameJudgmentScope(domain.ReachabilityJudgmentKey{AsOf: asOfAt(t, base.Add(time.Microsecond))}) {
		t.Fatal("差一微秒的两个时点被当成同一范围")
	}
}
