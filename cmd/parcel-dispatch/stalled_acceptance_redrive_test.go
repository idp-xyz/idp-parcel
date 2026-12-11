package main

import (
	"context"
	"errors"
	"testing"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	psapplication "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
)

// 本文件证「受理没有跑起来」的再驱拍子：到期的每一份各一笔事务交给链处理方；一份硬错误不挡其余、交给循环记日志并在本进程压后；
// 压后期间运营重按一次照样再驱。到期本身（运营请求立即到期、其余静默满 quiet）由真库读口答，证在 PS 适配器那一侧。

type stalledDueDouble struct {
	items []ports.StalledAcceptanceDue
	asked []time.Duration
}

func (double *stalledDueDouble) DueStalledAcceptances(_ context.Context, _ time.Time, quiet time.Duration, _ int) ([]ports.StalledAcceptanceDue, error) {
	double.asked = append(double.asked, quiet)
	return double.items, nil
}

type stalledChainDouble struct {
	handled []string
	failOn  string
}

func (double *stalledChainDouble) Handle(_ context.Context, command psapplication.AdvanceAcceptanceChainCommand) (psapplication.AdvanceAcceptanceChainResult, error) {
	double.handled = append(double.handled, command.ShipmentRequestID.String()+"@"+command.SubmissionVersion.String())
	if command.ShipmentRequestID.String() == double.failOn {
		return psapplication.AdvanceAcceptanceChainResult{}, errors.New("settlement unreadable")
	}
	return psapplication.AdvanceAcceptanceChainResult{}, nil
}

type passThroughTransactor struct{ calls *int }

func (transactor passThroughTransactor) WithinTransaction(ctx context.Context, fn bentoapp.TxFunc) error {
	*transactor.calls++
	return fn(ctx)
}

type quietBeat struct{}

func (quietBeat) DispatchOnce(context.Context) (int, error) { return 0, nil }

type steppingClock struct{ now time.Time }

func (clock *steppingClock) Now() time.Time { return clock.now }

func stalledDue(t *testing.T, requestID string) ports.StalledAcceptanceDue {
	t.Helper()
	build := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	tenant, err := psdomain.NewTenantID("SYN-TENANT-01")
	build(err)
	customer, err := psdomain.NewCustomerAccountID("SYN-CUSTOMER-01")
	build(err)
	source, err := psdomain.NewSource("portal")
	build(err)
	key, err := psdomain.NewSourceRequestKey("key-" + requestID)
	build(err)
	identity, err := psdomain.NewSourceIdentity(tenant, customer, source, key)
	build(err)
	id, err := psdomain.NewShipmentRequestID(requestID)
	build(err)
	version, err := psdomain.NewSubmissionVersionID("SYN-VERSION-01")
	build(err)
	parcel, err := psdomain.NewDeclaredParcelID("SYN-PCL-" + requestID)
	build(err)
	return ports.StalledAcceptanceDue{Identity: identity, ShipmentRequestID: id, SubmissionVersion: version, DeclaredParcelIDs: []psdomain.DeclaredParcelID{parcel}}
}

func TestStalledAcceptanceBeatRedrivesEachDueRequestThroughTheChain(t *testing.T) {
	due := &stalledDueDouble{items: []ports.StalledAcceptanceDue{stalledDue(t, "SYN-REQ-A"), stalledDue(t, "SYN-REQ-B")}}
	chain := &stalledChainDouble{failOn: "SYN-REQ-A"}
	calls := 0
	clock := &steppingClock{now: time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)}
	beat := &stalledAcceptanceRedriveBeat{
		inner: quietBeat{}, due: due, chain: chain, transactor: passThroughTransactor{calls: &calls},
		clock: clock, quiet: 10 * time.Minute,
	}

	_, err := beat.DispatchOnce(t.Context())
	if err == nil || len(chain.handled) != 2 || calls != 2 {
		t.Fatalf("两份各一笔事务交给链，一份读不动不挡另一份：handled=%v calls=%d err=%v", chain.handled, calls, err)
	}
	if chain.handled[1] != "SYN-REQ-B@SYN-VERSION-01" {
		t.Fatalf("命令要带到期项的版本：%v", chain.handled)
	}
	if due.asked[0] != 10*time.Minute {
		t.Fatalf("要按 quiet 问到期：%v", due.asked)
	}

	// 下一拍读口还答这两份（这一轮什么都没留下）：本进程压后 quiet，不每拍再驱。
	if _, err := beat.DispatchOnce(t.Context()); err != nil || len(chain.handled) != 2 {
		t.Fatalf("压后期间不再驱：handled=%v err=%v", chain.handled, err)
	}
	// 运营重按：请求时刻变了，压后不挡。
	pressed := stalledDue(t, "SYN-REQ-B")
	pressed.RerunRequested = true
	pressed.RerunRequestedAt = clock.now
	due.items = []ports.StalledAcceptanceDue{pressed}
	if _, err := beat.DispatchOnce(t.Context()); err != nil || len(chain.handled) != 3 {
		t.Fatalf("运营重按要立即再驱：handled=%v err=%v", chain.handled, err)
	}
	// 同一份请求再出现一次（还没留下处理尝试）：同一个请求时刻，照旧压后。
	if _, err := beat.DispatchOnce(t.Context()); err != nil || len(chain.handled) != 3 {
		t.Fatalf("同一份请求不每拍再驱：handled=%v err=%v", chain.handled, err)
	}
	// 过了 quiet：压后解除。
	clock.now = clock.now.Add(11 * time.Minute)
	if _, err := beat.DispatchOnce(t.Context()); err != nil || len(chain.handled) != 4 {
		t.Fatalf("过了 quiet 要再驱：handled=%v err=%v", chain.handled, err)
	}
}

func TestStalledAcceptanceQuietOutlastsTheClaimBudget(t *testing.T) {
	short := dispatchSettings{config: dispatch.Config{MaxAttempts: 3, RetryAfter: 10 * time.Second}}
	if got := stalledAcceptanceQuiet(short); got != psapplication.AcceptanceStallGrace {
		t.Fatalf("预算短于宽限时取宽限：%s", got)
	}
	long := dispatchSettings{config: dispatch.Config{MaxAttempts: 10, RetryAfter: 5 * time.Minute}}
	if got := stalledAcceptanceQuiet(long); got != 50*time.Minute {
		t.Fatalf("预算长于宽限时取预算：%s", got)
	}
}
