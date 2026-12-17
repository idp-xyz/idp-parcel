package ports

import "time"

// SegmentCostStanding 是一个对象在一个实际履约段里的有效参与，连同这一件在采购成本上走到哪一步。结算按件判直接成本到没到齐
// 时读它：一段没采用委托、也没声明自营，就说不出那一段的成本从哪里来，只减到了的几段会把毛利算高。
//
// Commissioned 是这一段此刻有一代未解除的委托采用；SelfPerformed 是这一段此刻有一代未解除的自营声明——自营之下没有供应商成本，
// 直接毛利本就不含它；两者互斥，由写侧在同一把锁下守。Closed 是段已关：此后不再有新的对象进来，不是说这一件的成本到了。
//
// Left 是这一件已离段（参与有终点）。CostAnswer 是离段之后它的运费有没有确定的答复，没离段、没采用委托时不用看。
type SegmentCostStanding struct {
	Segment       string
	Object        string
	EnteredAt     time.Time
	Commissioned  bool
	SelfPerformed bool
	Closed        bool
	Left          bool
	CostAnswer    SegmentCostAnswer
}

// SegmentCostAnswer 是一件离段之后，采用的那份委托怎么答它的运费，封闭四值。离段与运费不是同一刻的事：实际履约发生项由派发进程
// 随后形成，只凭「已离段」就当成本到齐，会在运费还没算出来的那一会儿把毛利算高。
type SegmentCostAnswer uint8

const (
	SegmentCostAnswerInvalid SegmentCostAnswer = iota
	// SegmentCostAnswered：有一项仍有效的实际履约发生项盖住它；或作答的那一版协议明说不计费；或运营判过它的发生项不成立，此后这一段
	// 没有再采用过委托。
	SegmentCostAnswered
	// SegmentCostUnformed：实际履约未形成册上它还挂着「未形成」，要人去补。
	SegmentCostUnformed
	// SegmentCostPending：它以交接或有效交付离段，系统会自己算，这一刻还没算出来。
	SegmentCostPending
	// SegmentCostNotAsked：系统不会自己去算它的运费——明确终止离段的不自动形成发生项；或离段登记在本册还不记离段登记时刻的时候，
	// 那时第一次就答的不计费没有留痕，说不出当初答没答过。关段才说得清它没有别的费用。
	SegmentCostNotAsked
)

// SegmentParticipant 是进过一段的一个对象与它进段的时刻，含此后被更正、改判失效的参与。对象可能是包裹，也可能是集运单元，由读的
// 一方展开。
type SegmentParticipant struct {
	Object    string
	EnteredAt time.Time
}
