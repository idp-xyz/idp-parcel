package domain

import (
	"time"

	"go.idp.xyz/idp-parcel/referenceconfig"
)

// ClaimStartEvent 是首次索赔期限从哪件事起算，封闭三值。规则里写的是随产品发布的起算事件引用，ClaimStartEventCited 把它读成
// 这三格之一；时刻从哪里来各不相同：签收与我方收到取已接受的事实（ClaimStartFromFacts），接单取委托的接受决定，那一份不在本上下文。
type ClaimStartEvent uint8

const (
	ClaimStartEventInvalid ClaimStartEvent = iota
	ClaimStartsWhenDelivered
	ClaimStartsWhenReceived
	ClaimStartsWhenOrderAccepted
)

func (event ClaimStartEvent) String() string {
	switch event {
	case ClaimStartsWhenDelivered:
		return "DELIVERED"
	case ClaimStartsWhenReceived:
		return "RECEIVED"
	case ClaimStartsWhenOrderAccepted:
		return "ORDER_ACCEPTED"
	default:
		return ""
	}
}

// ClaimStartEventCited 把规则里的起算事件读成系统折得出时刻的那几种。按「标识 + 版本」逐条认，不按标识放宽：参考配置换版就是
// 换了「时刻怎么取」，拿旧的取法去算新版，截止日会悄悄错开。认不出答 false——早先发布的规则里有手写的词，那样的期限算不出来。
func ClaimStartEventCited(reference string) (ClaimStartEvent, bool) {
	switch citedConfiguration(reference) {
	case citation{"visibility-exception/first-claim-start-events/DELIVERED", 1}:
		return ClaimStartsWhenDelivered, true
	case citation{"visibility-exception/first-claim-start-events/RECEIVED", 1}:
		return ClaimStartsWhenReceived, true
	case citation{"visibility-exception/first-claim-start-events/ORDER-ACCEPTED", 1}:
		return ClaimStartsWhenOrderAccepted, true
	default:
		return ClaimStartEventInvalid, false
	}
}

// SupplementStartsWhenRequested 答资料补充期限的起算事件是不是「要求客户补充资料」，ReviewStartsWhenConcluded 答结论复核期限的
// 是不是「作出责任结论」。这两种期限各只有一个起算点，都是本上下文自己作出判断的那一刻，不用去查事实。
func SupplementStartsWhenRequested(reference string) bool {
	return citedConfiguration(reference) == citation{"visibility-exception/material-supplement-start-events/SUPPLEMENT-REQUESTED", 1}
}

func ReviewStartsWhenConcluded(reference string) bool {
	return citedConfiguration(reference) == citation{"visibility-exception/conclusion-review-start-events/CONCLUSION-FORMED", 1}
}

type citation struct {
	identifier string
	version    int
}

func citedConfiguration(reference string) citation {
	cited, ok := referenceconfig.ParseCitation(reference)
	if !ok {
		return citation{}
	}
	return citation{identifier: cited.Identifier(), version: cited.Version()}
}

// ClaimStartFromFacts 从一件包裹已接受的全部事实里取起算时刻。先滤掉被替代的（CurrentlyEffective）：签收更正过的按更正后那一份算。
//
//   - 签收取最晚的一份有效交付：同一件包裹有几份都有效的交付（替代链分叉、重派后再次交付），取早的会在客户真正拿到货之前就开始走
//     期限，错拒一次索赔是补不回来的。
//   - 我方收到取最早的一份收寄：网点收寄与上门揽收谁先谁算，转运途中再入一次网点不重新起算。
//
// 没有对应的事实答 false：还没签收、丢了永远不会签收、没经我方网点或揽收，在这里是同一个样子。接单不从事实取，也答 false。
func ClaimStartFromFacts(event ClaimStartEvent, facts []AcceptedSourceFact) (time.Time, bool) {
	var start time.Time
	found := false
	for _, fact := range CurrentlyEffective(facts) {
		switch event {
		case ClaimStartsWhenDelivered:
			if !fact.is(SourceTransportFulfillment, EffectiveDeliveryFactKind) {
				continue
			}
			if !found || fact.OccurredAt().After(start) {
				start, found = fact.OccurredAt(), true
			}
		case ClaimStartsWhenReceived:
			if !fact.is(SourceNodeOperations, NodeIntakeFactKind) && !fact.is(SourceTransportFulfillment, OffsitePickupFactKind) {
				continue
			}
			if !found || fact.OccurredAt().Before(start) {
				start, found = fact.OccurredAt(), true
			}
		}
	}
	return start, found
}

func (fact AcceptedSourceFact) is(source SourceContext, kind string) bool {
	return fact.source == source && fact.kind.String() == kind
}

// NaturalDaysDeadline 按自然日算截止：起算当日不算，从次日起数满 days 天，到那一天结束为止（给定时区的 24:00）。交回的就是
// 那个 24:00。按日历日而不按 24 小时的倍数推：有夏令时的时区，一天可能是 23 或 25 小时，按小时推会在当天 23:00 或次日 01:00 截止。
func NaturalDaysDeadline(start time.Time, days int, zone *time.Location) (time.Time, bool) {
	if start.IsZero() || days <= 0 || zone == nil {
		return time.Time{}, false
	}
	year, month, day := start.In(zone).Date()
	return time.Date(year, month, day+days+1, 0, 0, 0, 0, zone).UTC(), true
}
