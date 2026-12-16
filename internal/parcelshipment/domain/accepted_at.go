package domain

import "time"

// AcceptedAtFor 按声明包裹答委托作出接受决定的时间。
//
// 两格：时间（`已接受`且包裹属本委托接受基线的成员集合）/ 没有（对象不属成员集合，或委托未接受）。包裹 → 委托与
// CommercialResolutionReferenceFor 同一条路；`已接受`的委托恒有接受决定，没有「已接受却没有时间」那一格——重建门已经拒了它。
//
// 答的是决定作出的时间，不是客户提交的时间，也不是接受的商业选择锚点：按接单起算的期限从我方应下这一单那一刻算。
func (request ShipmentRequest) AcceptedAtFor(parcel DeclaredParcelID) (time.Time, bool) {
	if request.state != ShipmentRequestAccepted || !request.baseline.covers(parcel) {
		return time.Time{}, false
	}
	decision, present := request.AcceptanceDecision()
	if !present {
		return time.Time{}, false
	}
	return decision.DecidedAt(), true
}
