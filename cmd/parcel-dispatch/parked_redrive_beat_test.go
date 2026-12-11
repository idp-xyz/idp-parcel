package main

import (
	"context"
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-bento-go/eventing"

	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
)

type failingBeat struct{ err error }

func (beat failingBeat) DispatchOnce(context.Context) (int, error) { return 2, beat.err }

// directTransactor 直接在调用方的上下文里跑：空停放表不碰库。
type directTransactor struct{}

func (directTransactor) WithinTransaction(ctx context.Context, fn application.TxFunc) error {
	return fn(ctx)
}

type emptyParked struct{ claimed, gapChecks int }

func (parked *emptyParked) ClaimDue(context.Context, time.Time, time.Time, int) ([]dispatch.ParkedDelivery, error) {
	parked.claimed++
	return nil, nil
}

func (*emptyParked) RecordRedrive(context.Context, dispatch.RedriveOutcome) error { return nil }

func (parked *emptyParked) AssemblyGapTypes(context.Context) ([]eventing.EventType, error) {
	parked.gapChecks++
	return nil, nil
}

func (*emptyParked) ResolveAssemblyGaps(context.Context, dispatch.AssemblyGapResolution) (dispatch.AssemblyGapOutcome, error) {
	return dispatch.AssemblyGapOutcome{}, nil
}

type noRoutes struct{}

func (noRoutes) Standing(eventing.EventType) dispatch.RouteStanding { return dispatch.StandingUnrouted }

// 派发一拍报错时装配缺口与停放重投照跑：几步互不拦，错误合在一起交给 Loop 记下。
func TestTheParkedRedriveRunsEvenWhenTheDispatchBeatFails(t *testing.T) {
	parked := &emptyParked{}
	settings := dispatchSettings{
		config:                  dispatch.Config{Limit: 10, LeaseFor: time.Minute, MaxAttempts: 3, RetryAfter: 10 * time.Second},
		undecidedBackoffCeiling: time.Hour,
		undecidedHorizon:        7 * 24 * time.Hour,
	}
	redriver, err := dispatch.NewRedriver(parked, directTransactor{}, eventing.PublisherFunc(func(context.Context, eventing.Envelope) error { return nil }),
		systemClock{}, settings.redrivePolicy(), settings.config.Limit, settings.config.LeaseFor)
	if err != nil {
		t.Fatalf("装重投一拍：%v", err)
	}
	gaps, err := dispatch.NewAssemblyGapSettler(parked, directTransactor{}, noRoutes{}, systemClock{})
	if err != nil {
		t.Fatalf("装装配缺口了结：%v", err)
	}
	boom := errors.New("SYN 派发一拍失败")
	published, err := parkedRedriveBeat{inner: failingBeat{err: boom}, gaps: gaps, redriver: redriver}.DispatchOnce(t.Context())
	if !errors.Is(err, boom) || published != 2 || parked.claimed != 1 || parked.gapChecks != 1 {
		t.Fatalf("published=%d err=%v claimed=%d gapChecks=%d，want 2 / 派发的错误 / 重投与缺口各照跑一次",
			published, err, parked.claimed, parked.gapChecks)
	}
}

// 停放之后的重投节奏：起步间隔与硬失败预算取派发一拍的同一个数，退避封顶与期限取各自那一格。
func TestTheRedrivePolicyReusesTheDispatchIntervalAndBudget(t *testing.T) {
	policy := dispatchSettings{
		config:                  dispatch.Config{MaxAttempts: 4, RetryAfter: 15 * time.Second},
		undecidedBackoffCeiling: 2 * time.Hour,
		undecidedHorizon:        72 * time.Hour,
	}.redrivePolicy()
	want := dispatch.RedrivePolicy{RetryAfter: 15 * time.Second, BackoffCeiling: 2 * time.Hour, Horizon: 72 * time.Hour, MaxHardFailures: 4}
	if policy != want {
		t.Fatalf("policy = %+v, want %+v", policy, want)
	}
}
