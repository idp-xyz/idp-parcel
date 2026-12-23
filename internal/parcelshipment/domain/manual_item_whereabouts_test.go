package domain

import (
	"testing"
	"time"
)

// Covers: 登「已处理」时报的网点与货在哪对不对得上——真实撞上的那一格是货已在新加坡末端网点，仍登成在上海装了回程车。
func TestTheStatedNodeMustMatchWhereTheGoodsAre(t *testing.T) {
	decidedAt := time.Date(2026, 12, 9, 5, 0, 0, 0, time.UTC)
	node := func(code string) ManualItemNode {
		value, err := NewManualItemNode(code)
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	shanghai, singapore := node("SYN-NODE-SHA"), node("SYN-NODE-SIN")
	present := []ParcelNodeStay{{Node: singapore, Since: decidedAt.Add(-time.Hour)}}
	leftAfter := []ParcelNodeStay{{Node: shanghai, Since: decidedAt.Add(-time.Hour), LeftAt: decidedAt.Add(time.Hour)}}
	leftBefore := []ParcelNodeStay{{Node: shanghai, Since: decidedAt.Add(-2 * time.Hour), LeftAt: decidedAt.Add(-time.Hour)}}
	movedOn := []ParcelNodeStay{{Node: singapore, Since: decidedAt.Add(5 * time.Hour)}, leftAfter[0]}
	cases := map[string]struct {
		action DispositionOwnerAction
		node   ManualItemNode
		stays  []ParcelNodeStay
		want   ManualItemNodeCheck
	}{
		"装回程车报了货所在的网点":       {DispositionActionLoadForReturn, singapore, present, ManualItemNodeAccepted},
		"货在新加坡却报上海":          {DispositionActionLoadForReturn, shanghai, present, ManualItemNodeElsewhere},
		"该报没报":               {DispositionActionLoadForReturn, ManualItemNode{}, present, ManualItemNodeNotStated},
		"决定之后装车离开，过后补登":      {DispositionActionLoadForReturn, shanghai, leftAfter, ManualItemNodeAccepted},
		"决定之后装车离开，货到了下一站才补登": {DispositionActionLoadForReturn, shanghai, movedOn, ManualItemNodeAccepted},
		"决定之前就离开了":           {DispositionActionHoldAtControl, shanghai, leftBefore, ManualItemNodeElsewhere},
		"册上没有控制记录，按报的记":      {DispositionActionHoldAtControl, shanghai, nil, ManualItemNodeAccepted},
		"册上没有控制记录也要报":        {DispositionActionHoldAtControl, ManualItemNode{}, nil, ManualItemNodeNotStated},
		"规划退运从货所在的网点起运":      {DispositionActionPlanReturnRoute, singapore, present, ManualItemNodeAccepted},
		"规划退运从别处起运":          {DispositionActionPlanReturnRoute, shanghai, present, ManualItemNodeElsewhere},
		"货在路上时规划路线没有起运网点可核":  {DispositionActionPlanReturnRoute, ManualItemNode{}, leftAfter, ManualItemNodeAccepted},
		"请承运商截停不问网点":         {DispositionActionHoldOnwardMovement, ManualItemNode{}, present, ManualItemNodeAccepted},
	}
	for name, test := range cases {
		t.Run(name, func(t *testing.T) {
			if got := CheckManualItemNode(test.action, test.node, decidedAt, test.stays); got != test.want {
				t.Fatalf("check = %d, want %d", got, test.want)
			}
		})
	}
	// 每个要人办的动作都有一种问法：新添动作时这里逼着想清楚它在不在网点办。
	for _, action := range DispositionOwnerActions() {
		if asks := action.NodeQuestion(); action.ExecutedBySystem() && asks != ManualItemAsksNoNode {
			t.Errorf("系统执行的 %s 不该问网点", action)
		}
	}
}
