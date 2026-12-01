package domain_test

import (
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

var shareReleasedAt = frozenAt.Add(2 * time.Hour)

// Covers: 已受理委托下一件包裹取消时放掉它的份额——放掉的金额离开占用（HeldMinor 随之下降），其余各件的份额照旧占着；
// 各份都放掉、一分没转出时记成已释放（释放时刻取最后那一次），有过转出的记成已转出；放掉的与转出的分两格记，不合成一个数。
func TestAFreezeReleasesAParcelShareAndKeepsHoldingTheRest(t *testing.T) {
	ledger := domain.NewFreezeLedger()
	request := freezeRequest(t, "request-1", 16400)
	if _, err := ledger.Freeze(request, balance(t, 20000, 0, 0, 0)); err != nil {
		t.Fatalf("freeze: %v", err)
	}

	partial, err := ledger.ReleaseShare(request.RequestID(), 9100, shareReleasedAt)
	if err != nil {
		t.Fatalf("release one share: %v", err)
	}
	if partial.Status() != domain.FreezeHeld || partial.RemainingMinor() != 7300 || partial.ShareReleasedMinor() != 9100 ||
		partial.ConvertedMinor() != 0 || !partial.ReleasedAt().IsZero() || ledger.HeldMinor() != 7300 {
		t.Fatalf("partial = %s remaining %d shareReleased %d converted %d held %d, want HELD 7300 9100 0 7300",
			partial.Status(), partial.RemainingMinor(), partial.ShareReleasedMinor(), partial.ConvertedMinor(), ledger.HeldMinor())
	}

	// 另一件也取消了：各份都放掉，一分没转出，整笔是已释放。
	all, err := ledger.ReleaseShare(request.RequestID(), 7300, shareReleasedAt.Add(time.Minute))
	if err != nil {
		t.Fatalf("release the other share: %v", err)
	}
	if all.Status() != domain.FreezeReleased || !all.ReleasedAt().Equal(shareReleasedAt.Add(time.Minute)) || ledger.HeldMinor() != 0 {
		t.Fatalf("all = %s releasedAt %v held %d, want RELEASED at the last share release, 0", all.Status(), all.ReleasedAt(), ledger.HeldMinor())
	}
	if _, err := ledger.ReleaseShare(request.RequestID(), 1, shareReleasedAt.Add(time.Hour)); !errors.Is(err, domain.ErrInvalidShareRelease) {
		t.Fatalf("release beyond what is held: err = %v, want ErrInvalidShareRelease", err)
	}

	// 一件收了费、另一件取消：收走的是正式扣费，整笔记成已转出，不记成已释放。
	mixed := domain.NewFreezeLedger()
	other := freezeRequest(t, "request-2", 16400)
	if _, err := mixed.Freeze(other, balance(t, 20000, 0, 0, 0)); err != nil {
		t.Fatalf("freeze: %v", err)
	}
	if _, err := mixed.Convert(other.RequestID(), 9100, convertedAt); err != nil {
		t.Fatalf("convert: %v", err)
	}
	done, err := mixed.ReleaseShare(other.RequestID(), 7300, shareReleasedAt)
	if err != nil {
		t.Fatalf("release the cancelled share: %v", err)
	}
	if done.Status() != domain.FreezeConverted || done.ConvertedMinor() != 9100 || done.ShareReleasedMinor() != 7300 || mixed.HeldMinor() != 0 {
		t.Fatalf("mixed = %s converted %d shareReleased %d, want CONVERTED 9100 7300", done.Status(), done.ConvertedMinor(), done.ShareReleasedMinor())
	}

	// 反过来：先放掉一件的份额，另一件收费时转出剩下的，同样转满。
	reverse := domain.NewFreezeLedger()
	third := freezeRequest(t, "request-3", 16400)
	if _, err := reverse.Freeze(third, balance(t, 20000, 0, 0, 0)); err != nil {
		t.Fatalf("freeze: %v", err)
	}
	if _, err := reverse.ReleaseShare(third.RequestID(), 9100, shareReleasedAt); err != nil {
		t.Fatalf("release: %v", err)
	}
	if _, err := reverse.Convert(third.RequestID(), 9100, shareReleasedAt.Add(time.Minute)); !errors.Is(err, domain.ErrInvalidConversion) {
		t.Fatalf("convert more than what is left after a share release: err = %v, want ErrInvalidConversion", err)
	}
	converted, err := reverse.Convert(third.RequestID(), 7300, shareReleasedAt.Add(time.Minute))
	if err != nil || converted.Status() != domain.FreezeConverted {
		t.Fatalf("convert the rest = %v / %v, want CONVERTED", converted.Status(), err)
	}
}

// 不合规则的份额释放不截断也不静默放过：金额非正、早于冻结、未知请求、已整笔释放的冻结。
func TestAFreezeRefusesAnIllFormedShareRelease(t *testing.T) {
	ledger := domain.NewFreezeLedger()
	request := freezeRequest(t, "request-1", 1000)
	if _, err := ledger.Freeze(request, balance(t, 20000, 0, 0, 0)); err != nil {
		t.Fatalf("freeze: %v", err)
	}
	unknown, _ := domain.NewControlRequestID("request-unknown")
	if _, err := ledger.ReleaseShare(unknown, 100, shareReleasedAt); !errors.Is(err, domain.ErrFreezeNotFound) {
		t.Fatalf("unknown request: err = %v, want ErrFreezeNotFound", err)
	}
	for name, probe := range map[string]struct {
		minor int64
		at    time.Time
	}{
		"零金额":  {0, shareReleasedAt},
		"负金额":  {-1, shareReleasedAt},
		"超出余额": {1001, shareReleasedAt},
		"早于冻结": {100, frozenAt.Add(-time.Second)},
		"没有时刻": {100, time.Time{}},
	} {
		if _, err := ledger.ReleaseShare(request.RequestID(), probe.minor, probe.at); !errors.Is(err, domain.ErrInvalidShareRelease) {
			t.Errorf("%s: err = %v, want ErrInvalidShareRelease", name, err)
		}
	}
	found, _ := ledger.FindByRequest(request.RequestID())
	if _, err := ledger.Release(found.FreezeID(), shareReleasedAt); err != nil {
		t.Fatalf("release: %v", err)
	}
	if _, err := ledger.ReleaseShare(request.RequestID(), 100, shareReleasedAt.Add(time.Minute)); !errors.Is(err, domain.ErrInvalidShareRelease) {
		t.Fatalf("share release of a released freeze: err = %v, want ErrInvalidShareRelease", err)
	}
}

// 暴露账本的份额释放与冻结账本同代数、另一份实现。
func TestAnExposureReleasesAParcelShareAndKeepsTheRestRecorded(t *testing.T) {
	scope := settlementScope(t, "legal-1", "account-1", "CNY")
	standing, err := domain.NewCreditStanding(scope, 20000, 0, false)
	if err != nil {
		t.Fatalf("standing: %v", err)
	}
	if standing, err = standing.WithAuthorizedLimit(20000, creditPolicyReference(t, "credit-1/v1")); err != nil {
		t.Fatalf("authorized: %v", err)
	}
	ledger := domain.NewCreditExposureLedger()
	request := exposureRequestFor(t, scope, "control-1", 16400)
	if _, err := ledger.Expose(request, standing); err != nil {
		t.Fatalf("expose: %v", err)
	}
	partial, err := ledger.ReleaseShare(request.RequestID(), 9100, shareReleasedAt)
	if err != nil || partial.Status() != domain.ExposureRecorded || ledger.ExposedMinor() != 7300 || partial.ShareReleasedMinor() != 9100 {
		t.Fatalf("partial = %v exposed %d err %v, want RECORDED 7300", partial.Status(), ledger.ExposedMinor(), err)
	}
	all, err := ledger.ReleaseShare(request.RequestID(), 7300, shareReleasedAt.Add(time.Minute))
	if err != nil || all.Status() != domain.ExposureReleased || ledger.ExposedMinor() != 0 || !all.ReleasedAt().Equal(shareReleasedAt.Add(time.Minute)) {
		t.Fatalf("all = %v exposed %d err %v, want RELEASED 0", all.Status(), ledger.ExposedMinor(), err)
	}
	if _, err := ledger.ReleaseShare(request.RequestID(), 1, shareReleasedAt.Add(time.Hour)); !errors.Is(err, domain.ErrInvalidShareRelease) {
		t.Fatalf("beyond: err = %v, want ErrInvalidShareRelease", err)
	}
}

// 重建门核份额释放两格与状态互相印证，不放过库里写坏的行。
func TestRehydratingAFreezeChecksTheShareReleaseColumns(t *testing.T) {
	scope := settlementScope(t, "legal-1", "account-1", "SYN")
	requestID, _ := domain.NewControlRequestID("request-1")
	association, _ := domain.NewBusinessAssociationReference("association-1")
	spec := func(status domain.FreezeStatus, converted, shareReleased int64, releasedAt time.Time) domain.RehydrateFundsFreezeSpec {
		one := domain.RehydrateFundsFreezeSpec{
			FreezeID: "FRZ-0001", RequestID: requestID, Scope: scope, AmountMinor: 1000, Association: association,
			Status: status, FrozenAt: frozenAt, Digest: "d", ConvertedMinor: converted, ShareReleasedMinor: shareReleased, ReleasedAt: releasedAt,
		}
		if converted > 0 {
			one.ConvertedAt = convertedAt
		}
		if shareReleased > 0 {
			one.ShareReleasedAt = shareReleasedAt
		}
		return one
	}
	for name, one := range map[string]domain.RehydrateFundsFreezeSpec{
		"放掉一份、其余占着":  spec(domain.FreezeHeld, 0, 400, time.Time{}),
		"转出一份、放掉一份":  spec(domain.FreezeHeld, 300, 400, time.Time{}),
		"各份都放掉即已释放":  spec(domain.FreezeReleased, 0, 1000, shareReleasedAt),
		"转出加放掉离开完":   spec(domain.FreezeConverted, 600, 400, time.Time{}),
		"放过一份之后整笔释放": spec(domain.FreezeReleased, 0, 400, shareReleasedAt.Add(time.Hour)),
	} {
		ledger, err := domain.RehydrateFreezeLedger([]domain.RehydrateFundsFreezeSpec{one})
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if found, _ := ledger.FindByRequest(requestID); found.ShareReleasedMinor() != one.ShareReleasedMinor {
			t.Fatalf("%s: 重建丢了按份额放掉的金额", name)
		}
	}
	bad := spec(domain.FreezeHeld, 0, 400, time.Time{})
	bad.ShareReleasedAt = time.Time{}
	early := spec(domain.FreezeHeld, 0, 400, time.Time{})
	early.ShareReleasedAt = frozenAt.Add(-time.Second)
	for name, one := range map[string]domain.RehydrateFundsFreezeSpec{
		"各份都离开了却仍占着": spec(domain.FreezeHeld, 600, 400, time.Time{}),
		"一分没转出却标已转出": spec(domain.FreezeConverted, 0, 1000, time.Time{}),
		"加起来超过原金额":   spec(domain.FreezeHeld, 700, 400, time.Time{}),
		"有金额无时刻":     bad,
		"时刻早于冻结":     early,
		"已转出却没离开完":   spec(domain.FreezeConverted, 500, 400, time.Time{}),
	} {
		if _, err := domain.RehydrateFreezeLedger([]domain.RehydrateFundsFreezeSpec{one}); !errors.Is(err, domain.ErrInvalidRehydratedLedger) {
			t.Errorf("%s: err = %v, want ErrInvalidRehydratedLedger", name, err)
		}
	}
}
