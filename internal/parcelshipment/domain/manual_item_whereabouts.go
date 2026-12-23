package domain

import "time"

// 本文件核「这件事是在哪个网点办的」与货此刻在谁手里对不对得上。登记处理结果只凭人写一句说明时，货已经在目的地网点，照样能登成在始发网点
// 装了回程车；说明是给人看的，核不了，所以网点单独报一格。

// ManualItemNode 指名办理一项待人工处理项的网点，写法与节点作业控制记录上的节点相同。
type ManualItemNode struct{ requiredValue }

func NewManualItemNode(value string) (ManualItemNode, error) {
	required, err := newRequiredValue("manual item node", value)
	return ManualItemNode{required}, err
}

// Stated 说这一格报了没有。
func (node ManualItemNode) Stated() bool { return node.valid() }

// ParcelNodeStay 是一件包裹的一件实物在某个网点的控制之下的一段：从何时起，LeftAt 为零值即还在。
type ParcelNodeStay struct {
	Node   ManualItemNode
	Since  time.Time
	LeftAt time.Time
}

// Present 说货还在这个网点手里。
func (stay ParcelNodeStay) Present() bool { return stay.LeftAt.IsZero() }

// ManualItemNodeQuestion 是登记「已处理」时要不要报网点、报的是什么。
type ManualItemNodeQuestion uint8

const (
	// ManualItemAsksNoNode：这一项不在网点办（请承运商截停、放掉没用上的运力），货在哪都办得了。
	ManualItemAsksNoNode ManualItemNodeQuestion = iota
	// ManualItemAsksHandledAt：在网点动手办的（扣件、装回程车），报在哪个网点办的。
	ManualItemAsksHandledAt
	// ManualItemAsksDepartsFrom：重排路线，报从哪个网点起运。
	ManualItemAsksDepartsFrom
)

func (question ManualItemNodeQuestion) String() string {
	switch question {
	case ManualItemAsksHandledAt:
		return "HANDLED_AT"
	case ManualItemAsksDepartsFrom:
		return "DEPARTS_FROM"
	default:
		return ""
	}
}

// NodeQuestion 是产品策略：系统里还没有执行器的六个动作各问哪一种。
func (action DispositionOwnerAction) NodeQuestion() ManualItemNodeQuestion {
	switch action {
	case DispositionActionHoldAtControl, DispositionActionLoadForReturn:
		return ManualItemAsksHandledAt
	case DispositionActionReplanToAlternateDestination, DispositionActionPlanReturnRoute:
		return ManualItemAsksDepartsFrom
	default:
		return ManualItemAsksNoNode
	}
}

// ManualItemNodeCheck 是核对的封闭结果。
type ManualItemNodeCheck uint8

const (
	ManualItemNodeCheckInvalid ManualItemNodeCheck = iota
	ManualItemNodeAccepted
	// ManualItemNodeNotStated：该报网点而没报。
	ManualItemNodeNotStated
	// ManualItemNodeElsewhere：报的网点与控制记录对不上。
	ManualItemNodeElsewhere
)

// CheckManualItemNode 核登记「已处理」时报的网点。
//
//   - 在网点动手办的：必报，且货此刻在那个网点，或在决定之后才离开它——先装车交出、过后补登是正当的。
//   - 重排路线：货在某个网点手里时必报，且就是那一个；货在路上时没有起运网点可核，报不报都收。
//
// 册上一份控制都没有（场外揽收的件进网点没做收寄）时无从核，动手办的照样要报，按报的记。
func CheckManualItemNode(action DispositionOwnerAction, node ManualItemNode, decidedAt time.Time, stays []ParcelNodeStay) ManualItemNodeCheck {
	question := action.NodeQuestion()
	if question == ManualItemAsksNoNode {
		return ManualItemNodeAccepted
	}
	anyPresent, matched := false, false
	for _, stay := range stays {
		anyPresent = anyPresent || stay.Present()
		holds := stay.Present() || (question == ManualItemAsksHandledAt && !stay.LeftAt.Before(decidedAt))
		matched = matched || (holds && stay.Node == node)
	}
	if question == ManualItemAsksDepartsFrom && !anyPresent {
		return ManualItemNodeAccepted
	}
	switch {
	case !node.Stated():
		return ManualItemNodeNotStated
	case matched || len(stays) == 0:
		return ManualItemNodeAccepted
	default:
		return ManualItemNodeElsewhere
	}
}
