package networkrouting_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	tfinbox "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/inbox"
	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/networkrouting"
	tfapplication "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

// 本文件钉初始路由进运输准备那一缝（票 demo-chain-gaps/18，ADR-0201 决定二、七）：计划段按 NR 拼写读出连接代码与起讫、
// 段引用照「版本#序位」拼；无路线判断照样交编排；读不回答未决，NR 库里重建不出来的坏行、记录对不上键与说不清连接的段
// 响亮失败；编排各格落成消费两格。NR 与编排两侧都用替身，夹具全部合成。

var routeJudgedAt = time.Date(2026, 10, 21, 2, 0, 0, 0, time.UTC)

func nr[T any](t *testing.T, construct func(string) (T, error), raw string) T {
	t.Helper()
	value, err := construct(raw)
	if err != nil {
		t.Fatalf("construct %q: %v", raw, err)
	}
	return value
}

var formedRoute = tfinbox.FormedInitialRoute{
	TenantID: "SYN-TENANT-01", CustomerAccountID: "SYN-CUSTOMER-01", Shipment: "SYN-REQ-01",
	Parcel: "SYN-PARCEL-01", Baseline: "SYN-VER-01", Purpose: "NETWORK_SERVICE",
}

func routeKey(t *testing.T) nrdomain.InitialRouteJudgmentKey {
	t.Helper()
	return nrdomain.InitialRouteJudgmentKey{
		TenantID:           nr(t, nrdomain.NewTenantID, formedRoute.TenantID),
		CustomerAccountID:  nr(t, nrdomain.NewCustomerAccountID, formedRoute.CustomerAccountID),
		ShipmentRequestID:  nr(t, nrdomain.NewShipmentRequestID, formedRoute.Shipment),
		AcceptanceBaseline: nr(t, nrdomain.NewAcceptanceBaselineReference, formedRoute.Baseline),
		DeclaredParcelID:   nr(t, nrdomain.NewDeclaredParcelID, formedRoute.Parcel),
		ServicePurpose:     nr(t, nrdomain.NewServicePurpose, formedRoute.Purpose),
	}
}

func legOn(t *testing.T, basis, from, to string, offset time.Duration) nrdomain.PlannedLeg {
	t.Helper()
	window, err := nrdomain.NewPlannedTimeWindow(routeJudgedAt.Add(offset), routeJudgedAt.Add(offset+4*time.Hour),
		nr(t, nrdomain.NewWindowBasisReference, basis))
	if err != nil {
		t.Fatalf("窗口：%v", err)
	}
	leg, err := nrdomain.NewPlannedLeg(nrdomain.PlannedLegSpec{
		From: nr(t, nrdomain.NewPlanNodeReference, from), To: nr(t, nrdomain.NewPlanNodeReference, to),
		Responsible: nr(t, nrdomain.NewResponsiblePartyReference, "SYN-PARTY-01"), Window: window,
	})
	if err != nil {
		t.Fatalf("段：%v", err)
	}
	return leg
}

func formedRecord(t *testing.T, legs ...nrdomain.PlannedLeg) nrports.InitialRouteRecord {
	t.Helper()
	qualified, err := nrdomain.NewRouteCandidate(nr(t, nrdomain.NewCandidateID, "SYN-CAND-01"), nrdomain.CandidateQualified, nrdomain.CandidateReason{})
	if err != nil {
		t.Fatalf("候选：%v", err)
	}
	plan, err := nrdomain.FormInitialRoutePlan(nrdomain.InitialRoutePlanSpec{
		Key: routeKey(t), Version: nr(t, nrdomain.NewRoutePlanVersionID, "RPV-7"),
		Selected: qualified.ID(), Candidates: []nrdomain.RouteCandidate{qualified}, Legs: legs,
		Strategy:     nr(t, nrdomain.NewRouteStrategyReference, "SYN-STRATEGY@1"),
		ViewRevision: nr(t, nrdomain.NewNetworkViewRevision, "SYN-NETVIEW-01"),
		JudgedAt:     routeJudgedAt, EffectiveFrom: routeJudgedAt,
	})
	if err != nil {
		t.Fatalf("计划：%v", err)
	}
	return nrports.InitialRouteRecord{Key: routeKey(t), Plan: plan, HasPlan: true, RecordedAt: routeJudgedAt}
}

type routeFinderStub struct {
	record nrports.InitialRouteRecord
	found  bool
	err    error
}

func (stub routeFinderStub) FindByKey(context.Context, nrdomain.InitialRouteJudgmentKey) (nrports.InitialRouteRecord, bool, error) {
	return stub.record, stub.found, stub.err
}

type preparationTriggerStub struct {
	calls   int
	command tfapplication.PrepareOnPlannedLegsCommand
	result  tfapplication.PrepareOnPlannedLegsResult
}

func (stub *preparationTriggerStub) Prepare(
	_ context.Context, command tfapplication.PrepareOnPlannedLegsCommand,
) (tfapplication.PrepareOnPlannedLegsResult, error) {
	stub.calls++
	stub.command = command
	return stub.result, nil
}

func handle(t *testing.T, finder routeFinderStub, trigger *preparationTriggerStub) error {
	t.Helper()
	processing, err := adapter.NewPrepareOnInitialRoute(finder, trigger)
	if err != nil {
		t.Fatalf("构造：%v", err)
	}
	return processing.HandleFormedInitialRoute(t.Context(), formedRoute)
}

// Covers: AT-TF-126——三段计划逐段译成本上下文的读法：段引用 `RPV-7#序位`，连接代码取窗口依据里唯一那一格 `CONNECTION/`、
// 去掉版本（与别的依据以 `+` 连着也认得），起讫照 NR 拼写，窗口照抄；对象取判断键上的声明包裹。
func TestPlannedLegsAreTranslatedFromTheConnectionBasis(t *testing.T) {
	record := formedRecord(t,
		legOn(t, "CONNECTION/SYN-CONN-SHA-SZX@1", "SYN-NODE-SHA-HUB", "SYN-NODE-SZX-GATE", 0),
		legOn(t, "NODE/SYN-NODE-SZX-GATE@1+CONNECTION/SYN-CONN-SZX-SIN@3", "SYN-NODE-SZX-GATE", "SYN-NODE-SIN-HUB", 4*time.Hour),
		legOn(t, "CONNECTION/SYN@CONN@2", "SYN-NODE-SIN-HUB", "SYN-NODE-SIN-LM", 8*time.Hour),
	)
	trigger := &preparationTriggerStub{}
	if err := handle(t, routeFinderStub{record: record, found: true}, trigger); err == nil ||
		!errors.Is(err, adapter.ErrUnexpectedPreparationOutcome) {
		t.Fatalf("零值结果应答封闭集合以外：%v", err)
	}
	command := trigger.command
	if command.TenantID.String() != "SYN-TENANT-01" || command.Object != "SYN-PARCEL-01" ||
		command.Route != tfapplication.PlannedRouteFormed || len(command.Legs) != 3 {
		t.Fatalf("命令 = %+v", command)
	}
	want := []struct{ reference, connection, from, to string }{
		{"RPV-7#1", "SYN-CONN-SHA-SZX", "SYN-NODE-SHA-HUB", "SYN-NODE-SZX-GATE"},
		{"RPV-7#2", "SYN-CONN-SZX-SIN", "SYN-NODE-SZX-GATE", "SYN-NODE-SIN-HUB"},
		{"RPV-7#3", "SYN@CONN", "SYN-NODE-SIN-HUB", "SYN-NODE-SIN-LM"},
	}
	for index, leg := range command.Legs {
		if leg.Reference().String() != want[index].reference || leg.Direction().Connection().String() != want[index].connection ||
			leg.Direction().From().String() != want[index].from || leg.Direction().To().String() != want[index].to {
			t.Fatalf("段 %d = %s %s %s→%s", index+1, leg.Reference(), leg.Direction().Connection(),
				leg.Direction().From(), leg.Direction().To())
		}
	}
	if !command.Legs[1].WindowStart().Equal(routeJudgedAt.Add(4*time.Hour)) || !command.Legs[1].WindowEnd().Equal(routeJudgedAt.Add(8*time.Hour)) {
		t.Fatalf("窗口没照抄：%s – %s", command.Legs[1].WindowStart(), command.Legs[1].WindowEnd())
	}
}

// Covers: AT-TF-127——无路线判断也交编排，由编排答零写入；翻译层不悄悄跳过。
func TestANoRouteJudgmentReachesThePreparationAsNotFormed(t *testing.T) {
	eliminated, err := nrdomain.NewRouteCandidate(nr(t, nrdomain.NewCandidateID, "SYN-CAND-01"), nrdomain.CandidateEliminated,
		nr(t, nrdomain.NewCandidateReason, "SYN-PATH-CLOSED"))
	if err != nil {
		t.Fatalf("候选：%v", err)
	}
	judgment, err := nrdomain.FormNoCurrentRouteJudgment(nrdomain.NoCurrentRouteJudgmentSpec{
		Key: routeKey(t), Candidates: []nrdomain.RouteCandidate{eliminated},
		Strategy:     nr(t, nrdomain.NewRouteStrategyReference, "SYN-STRATEGY@1"),
		ViewRevision: nr(t, nrdomain.NewNetworkViewRevision, "SYN-NETVIEW-01"), JudgedAt: routeJudgedAt,
	})
	if err != nil {
		t.Fatalf("无路线判断：%v", err)
	}
	trigger := &preparationTriggerStub{}
	_ = handle(t, routeFinderStub{record: nrports.InitialRouteRecord{Key: routeKey(t), NoRoute: judgment, HasNoRoute: true}, found: true}, trigger)
	if trigger.calls != 1 || trigger.command.Route != tfapplication.PlannedRouteNotFormed || len(trigger.command.Legs) != 0 {
		t.Fatalf("无路线交编排 = %d 次 %+v", trigger.calls, trigger.command)
	}
}

// Covers: AT-TF-135、计划 D01-1 的哨兵分格——读不回与读失败答未决哨兵；NR 库里那一行重建不出来带着 NR 的坏行哨兵
// 上抛，不进未决；记录对不上键答不变量已破；窗口依据一格连接都不指或指两格，答译不过去、不交编排——不折成`未配置`。
func TestUnreadableOrUntranslatableRoutesFailWithTheirOwnSentinels(t *testing.T) {
	trigger := &preparationTriggerStub{}
	if err := handle(t, routeFinderStub{}, trigger); !errors.Is(err, adapter.ErrInitialRouteNotVisible) {
		t.Fatalf("读不回：%v", err)
	}
	if err := handle(t, routeFinderStub{err: errors.New("down")}, trigger); !errors.Is(err, adapter.ErrInitialRouteNotVisible) {
		t.Fatalf("读失败：%v", err)
	}
	// 坏行重投推不动：保住 NR 哨兵的链上抛，不包成`判断还看不见`。
	badRow := fmt.Errorf("find initial route: %w: bad plan", nrports.ErrStoredRouteRecordUnreadable)
	if err := handle(t, routeFinderStub{err: badRow}, trigger); !errors.Is(err, nrports.ErrStoredRouteRecordUnreadable) ||
		errors.Is(err, adapter.ErrInitialRouteNotVisible) {
		t.Fatalf("坏行：%v", err)
	}
	inconsistent := formedRecord(t, legOn(t, "CONNECTION/C@1", "A", "B", 0))
	inconsistent.HasNoRoute = true
	if err := handle(t, routeFinderStub{record: inconsistent, found: true}, trigger); !errors.Is(err, adapter.ErrInitialRouteRecordInconsistent) {
		t.Fatalf("两支都带：%v", err)
	}
	for name, basis := range map[string]string{
		"不指连接":   "SYN-CALENDAR/v1",
		"指两条连接":  "CONNECTION/C1@1+CONNECTION/C2@1",
		"连接没有版本": "CONNECTION/C1",
	} {
		record := formedRecord(t, legOn(t, basis, "A", "B", 0))
		if err := handle(t, routeFinderStub{record: record, found: true}, trigger); !errors.Is(err, adapter.ErrUntranslatableAnswer) {
			t.Fatalf("%s：%v", name, err)
		}
	}
	if trigger.calls != 0 {
		t.Fatalf("读不回或译不过去时调了编排 %d 次", trigger.calls)
	}
}

// Covers: AT-TF-201 的翻译半边（ADR-0217）——计划末尾的交付段不译成准备腿：它的窗口依据指交付节点日历、不指连接，
// 译它只会答说不清连接、把信封变成毒丸。前面的节点间段照译，序位不变。
func TestTheDeliveryLegIsNotTranslatedIntoAPreparationLeg(t *testing.T) {
	window, err := nrdomain.NewPlannedTimeWindow(routeJudgedAt.Add(12*time.Hour), routeJudgedAt.Add(15*time.Hour),
		nr(t, nrdomain.NewWindowBasisReference, "NODE/SYN-NODE-SIN-LM@2"))
	if err != nil {
		t.Fatalf("交付段窗口：%v", err)
	}
	delivery, err := nrdomain.NewDeliveryLeg(nrdomain.DeliveryLegSpec{
		From:        nr(t, nrdomain.NewPlanNodeReference, "SYN-NODE-SIN-LM"),
		Scope:       nr(t, nrdomain.NewServiceAreaVersionReference, "SYN-AREA-SG@1"),
		Responsible: nr(t, nrdomain.NewResponsiblePartyReference, "SYN-AREA-SG@1"),
		Window:      window,
	})
	if err != nil {
		t.Fatalf("交付段：%v", err)
	}
	record := formedRecord(t,
		legOn(t, "CONNECTION/SYN-CONN-SZX-SIN@1", "SYN-NODE-SZX-GATE", "SYN-NODE-SIN-HUB", 0),
		legOn(t, "CONNECTION/SYN-CONN-SIN-LM@1", "SYN-NODE-SIN-HUB", "SYN-NODE-SIN-LM", 4*time.Hour),
		delivery,
	)
	trigger := &preparationTriggerStub{}
	if err := handle(t, routeFinderStub{record: record, found: true}, trigger); errors.Is(err, adapter.ErrUntranslatableAnswer) {
		t.Fatalf("交付段让整封信封译不过去：%v", err)
	}
	if trigger.calls != 1 || len(trigger.command.Legs) != 2 {
		t.Fatalf("交编排 %d 次、%d 段，想要一次、只有两段节点间段", trigger.calls, len(trigger.command.Legs))
	}
	if got := trigger.command.Legs[1].Reference().String(); got != "RPV-7#2" {
		t.Fatalf("第二段引用 = %s，跳过交付段不该动前面的序位", got)
	}
}

// Covers: 单节点线路的计划只有交付段——没有一条网络连接可备班次，零写入入账：不交编排（编排会把「成了路线却零段」
// 当命令写坏了拒掉），也不当无路线、不报译不过去。
func TestADeliveryOnlyPlanPreparesNothingAndIsConsumed(t *testing.T) {
	window, err := nrdomain.NewPlannedTimeWindow(routeJudgedAt.Add(2*time.Hour), routeJudgedAt.Add(5*time.Hour),
		nr(t, nrdomain.NewWindowBasisReference, "NODE/SYN-NODE-SIN-LM@2"))
	if err != nil {
		t.Fatalf("交付段窗口：%v", err)
	}
	delivery, err := nrdomain.NewDeliveryLeg(nrdomain.DeliveryLegSpec{
		From:        nr(t, nrdomain.NewPlanNodeReference, "SYN-NODE-SIN-LM"),
		Scope:       nr(t, nrdomain.NewServiceAreaVersionReference, "SYN-AREA-SG@1"),
		Responsible: nr(t, nrdomain.NewResponsiblePartyReference, "SYN-AREA-SG@1"),
		Window:      window,
	})
	if err != nil {
		t.Fatalf("交付段：%v", err)
	}
	trigger := &preparationTriggerStub{}
	if err := handle(t, routeFinderStub{record: formedRecord(t, delivery), found: true}, trigger); err != nil {
		t.Fatalf("只有交付段的计划：%v", err)
	}
	if trigger.calls != 0 {
		t.Fatalf("交编排 %d 次，想要零次", trigger.calls)
	}
}
