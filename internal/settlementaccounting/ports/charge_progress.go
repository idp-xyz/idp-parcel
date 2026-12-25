package ports

// CustomerChargeProgress 是一笔客户费用走到哪、差什么，由读面从确认条件、已到的依据、替代关系与对账单现算。它不是费用阶段：
// 阶段是册上存着的三格，「等签收」与「没人登过确认条件」在册上同是预估，而两者要的人与要办的事都不同。
type CustomerChargeProgress string

const (
	// ChargeAwaitingBasis 等它要的那种依据，通常是签收；到了系统自己会确认。
	ChargeAwaitingBasis CustomerChargeProgress = "AWAITING_BASIS"
	// ChargeReadyToConfirm 依据已经到了却还没确认：到的那一刻没确认成，要人补一下。
	ChargeReadyToConfirm CustomerChargeProgress = "READY"
	// ChargeRateMissing 包裹没签收就结束了，租户还没登这种结局按几成收。
	ChargeRateMissing CustomerChargeProgress = "RATE_MISSING"
	// ChargeConditionMissing 这个费用项目还没登确认条件，等不到自己确认。
	ChargeConditionMissing CustomerChargeProgress = "CONDITION_MISSING"
	ChargeUnbilled         CustomerChargeProgress = "UNBILLED"
	ChargeBilled           CustomerChargeProgress = "BILLED"
	// ChargeProgressSuperseded 被后一代预估替代，不再确认。
	ChargeProgressSuperseded CustomerChargeProgress = "SUPERSEDED"
)

// CustomerChargeProgressWords 交回全部进展词，次序即筛选项的次序。
func CustomerChargeProgressWords() []string {
	return []string{
		string(ChargeReadyToConfirm), string(ChargeRateMissing), string(ChargeConditionMissing), string(ChargeAwaitingBasis),
		string(ChargeUnbilled), string(ChargeBilled), string(ChargeProgressSuperseded),
	}
}
