package ports

import "time"

// SegmentCostStanding 是一个对象在一个实际履约段里的有效参与，连同这一段在采购成本上走到哪一步。结算按件判直接成本到没到齐
// 时读它：一段没采用委托、也没声明自营，就说不出那一段的成本从哪里来，只减到了的几段会把毛利算高。
//
// Commissioned 是这一段此刻有一代未解除的委托采用；SelfPerformed 是这一段此刻有一代未解除的自营声明——自营之下没有供应商成本，
// 直接毛利本就不含它；两者互斥，由写侧在同一把锁下守。Closed 是段已关；CostUnformed 是实际履约未形成册上这一段这个对象还挂着
// 「未形成」（了结为已形成、不计费或运营决定失效的都不算）。从没进过未形成册的不计费不在册上，读作已到齐。
type SegmentCostStanding struct {
	Segment       string
	Object        string
	EnteredAt     time.Time
	Commissioned  bool
	SelfPerformed bool
	Closed        bool
	CostUnformed  bool
}

// SegmentParticipant 是一段里的一个有效参与：哪个对象、何时进的段。对象可能是包裹，也可能是集运单元，由读的一方展开。
type SegmentParticipant struct {
	Object    string
	EnteredAt time.Time
}
