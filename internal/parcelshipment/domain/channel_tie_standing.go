package domain

import "errors"

// 本文件是「并列的去向」：一条结论为并列的择优决定，此刻还等不等人裁。
//
// 去向不存，由登记册现算。并列的决定自己不会变——裁决是重比一遍、挂在重比出的那条决定上，手工指名渠道建立的面单交易
// 更不经过决定册——所以「处理了没有」不在这条决定上，在它之后发生了什么上：同一对象、同一件包裹有没有更新的决定，有
// 没有建成覆盖这件包裹的面单交易。两样都没有，才是还等人裁。

// ErrChannelTieStandingWithoutTie 说所指的决定结论不是并列，谈不上去向。
var ErrChannelTieStandingWithoutTie = errors.New("parcel shipment: only a tied channel selection decision has a standing")

// ChannelTieStanding 是并列决定的去向，封闭四格。
type ChannelTieStanding uint8

const (
	ChannelTieStandingInvalid ChannelTieStanding = iota
	// ChannelTieAwaiting：这件包裹在这个对象下最新的一次比较就是这一条，此后也没有建成覆盖它的面单交易。这一条上若已有
	// 裁决，说明裁了而交易没建成（依据没译出来），仍等人接着办。
	ChannelTieAwaiting
	// ChannelTieSuperseded：同一对象、同一件包裹此后又比过一次，等不等人裁看更新的那一条。
	ChannelTieSuperseded
	// ChannelTieEstablished：这一条之后已经建成覆盖这件包裹的面单交易——裁决建立的、重比选出的、或手工指名渠道建立的。
	ChannelTieEstablished
	// ChannelTieUntraceable：这条决定没记是给哪件包裹比的，去向判不出。不当成已处理。
	ChannelTieUntraceable
)

func (standing ChannelTieStanding) String() string {
	switch standing {
	case ChannelTieAwaiting:
		return "AWAITING"
	case ChannelTieSuperseded:
		return "SUPERSEDED"
	case ChannelTieEstablished:
		return "ESTABLISHED"
	case ChannelTieUntraceable:
		return "UNTRACEABLE"
	default:
		return ""
	}
}

// StillAwaited 说这一格还该留在等人裁的清单上：还等人裁的，和判不出的。
func (standing ChannelTieStanding) StillAwaited() bool {
	return standing == ChannelTieAwaiting || standing == ChannelTieUntraceable
}

// JudgeChannelTieStanding 从一条并列决定和它之后的两样登记册事实判去向。supersededLater 是同一对象、同一件包裹有没有更新
// 的决定；establishedSince 是这条决定之后有没有建成覆盖这件包裹的面单交易。建成交易压过又比过一次：交易建成了，这件包裹
// 的渠道就定了，不论中间又比过几回。
func JudgeChannelTieStanding(decision ChannelSelectionDecision, supersededLater, establishedSince bool) (ChannelTieStanding, error) {
	if decision.Conclusion() != ChannelSelectionConcludedTied {
		return ChannelTieStandingInvalid, ErrChannelTieStandingWithoutTie
	}
	if _, recorded := decision.Parcel(); !recorded {
		return ChannelTieUntraceable, nil
	}
	switch {
	case establishedSince:
		return ChannelTieEstablished, nil
	case supersededLater:
		return ChannelTieSuperseded, nil
	default:
		return ChannelTieAwaiting, nil
	}
}
