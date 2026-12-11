package dispatch

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-bento-go/eventing"
)

// 装配缺口的自动了结：因为没有接收方而停下等人的投递（最近一次失败码是 dispatch.no_subscriber），同一类的每一份都一样
// 送不到，人点重新投递没用；要改的是装配。改好、部署之后，机器认得出这类事件现在怎样了，不必等人：
//
//   - 有路了：排回 WAITING，经同一条重投路送出，记自动理由 ROUTE_WIRED，不冒充人的重新投递请求；
//   - 登为终局事实了：了结成 DELIVERED，记自动理由 DECLARED_TERMINAL——它送到零个订阅者就是送到。
//
// 仍然没有路也没登的不动，照旧等装配改好。只看 ABANDONED 的行：WAITING 的本来就会被重投一拍按此刻的发布通道送一次。

// AutomaticCause 是派发自己动过一份停放投递的理由，与人请求重新投递的留痕分开记。
type AutomaticCause string

const (
	// CauseRouteWired 是这类事件部署之后有了路，派发自动把它排回重投。
	CauseRouteWired AutomaticCause = "ROUTE_WIRED"
	// CauseDeclaredTerminal 是这类事件部署之后登为终局事实，派发自动把它了结成已送到。
	CauseDeclaredTerminal AutomaticCause = "DECLARED_TERMINAL"
)

// RouteStanding 是一类事件此刻在发布通道上的处境。
type RouteStanding int

const (
	// StandingUnrouted 是既没有路、也没登为终局事实：装配缺口。
	StandingUnrouted RouteStanding = iota
	// StandingRouted 是有路。
	StandingRouted
	// StandingTerminal 是登为终局事实。
	StandingTerminal
)

// RouteStandings 答一类事件此刻的处境。DirectPublisher 实现它：处境取自发布通道自己的那张表，不另抄一份。
type RouteStandings interface {
	Standing(eventType eventing.EventType) RouteStanding
}

// Standing 答一类事件在本发布通道上有路、登为终局，还是都不是。
func (publisher *DirectPublisher) Standing(eventType eventing.EventType) RouteStanding {
	if _, routed := publisher.routes[eventType]; routed {
		return StandingRouted
	}
	if _, terminal := publisher.terminal[eventType]; terminal {
		return StandingTerminal
	}
	return StandingUnrouted
}

var _ RouteStandings = (*DirectPublisher)(nil)

// AssemblyGapResolution 是一次了结：哪几类此刻有路、哪几类此刻登为终局，在什么时刻。
type AssemblyGapResolution struct {
	At       time.Time
	Routed   []eventing.EventType
	Terminal []eventing.EventType
}

// AssemblyGapOutcome 是一次了结动了几行。
type AssemblyGapOutcome struct {
	// Requeued 是排回 WAITING 的行数。
	Requeued int
	// Settled 是了结成 DELIVERED 的行数。
	Settled int
}

// AssemblyGapBook 是停放表的装配缺口半边。两口都只在调用方的事务里写读。
type AssemblyGapBook interface {
	// AssemblyGapTypes 交回此刻停着装配缺口（ABANDONED 且最近一次是 dispatch.no_subscriber）的各类事件，跨租户。
	AssemblyGapTypes(ctx context.Context) ([]eventing.EventType, error)
	// ResolveAssemblyGaps 只动 ABANDONED 且最近一次是 dispatch.no_subscriber 的行，所以再跑一遍什么也不动。
	ResolveAssemblyGaps(ctx context.Context, resolution AssemblyGapResolution) (AssemblyGapOutcome, error)
}

// AssemblyGapSettler 每拍对一遍装配缺口与此刻的发布通道。它与重投一拍并排跑在同一个进程里、用同一只发布通道答处境：
// 排回 WAITING 的行在同一拍里接着被重投认领、送出。
type AssemblyGapSettler struct {
	book       AssemblyGapBook
	transactor application.Transactor
	standings  RouteStandings
	clock      Clock
}

// NewAssemblyGapSettler 装装配缺口的自动了结。transactor 与停放表同库。
func NewAssemblyGapSettler(book AssemblyGapBook, transactor application.Transactor, standings RouteStandings, clock Clock) (*AssemblyGapSettler, error) {
	if book == nil || transactor == nil || standings == nil || clock == nil {
		return nil, errors.New("dispatch: assembly gap settler dependencies are required")
	}
	return &AssemblyGapSettler{book: book, transactor: transactor, standings: standings, clock: clock}, nil
}

// SettleOnce 在一笔事务里取出停着缺口的各类事件、按此刻的发布通道分好、一次写回。没有缺口时什么也不写。
func (settler *AssemblyGapSettler) SettleOnce(ctx context.Context) (AssemblyGapOutcome, error) {
	var outcome AssemblyGapOutcome
	err := settler.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		types, err := settler.book.AssemblyGapTypes(txCtx)
		if err != nil {
			return err
		}
		resolution := AssemblyGapResolution{At: settler.clock.Now().UTC()}
		for _, eventType := range types {
			switch settler.standings.Standing(eventType) {
			case StandingRouted:
				resolution.Routed = append(resolution.Routed, eventType)
			case StandingTerminal:
				resolution.Terminal = append(resolution.Terminal, eventType)
			}
		}
		if len(resolution.Routed) == 0 && len(resolution.Terminal) == 0 {
			return nil
		}
		outcome, err = settler.book.ResolveAssemblyGaps(txCtx, resolution)
		return err
	})
	if err != nil {
		return AssemblyGapOutcome{}, fmt.Errorf("dispatch: settle assembly gaps: %w", err)
	}
	return outcome, nil
}
