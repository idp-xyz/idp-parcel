package ports

import "time"

// 手工登记两张表单的挑选册（registry=open-delivery-task、delivered-attempt）的行。运输外包的租户照签收单登派送结果与有效交付时，
// 任务、地点、窗口、货与尝试都是系统里已有的东西：从册里挑一行带进表单，不让人照单据把这几格再抄一遍。两册都只是读面，
// 不立任何新事实；行上全是引用与时刻的原样，判不判得过仍由各登记口自己答。

// OpenDeliveryTaskRow 是一项开着的末端派送任务：工作范围原样，货按对象引用升序。
type OpenDeliveryTaskRow struct {
	Task       string
	Place      string
	WindowFrom time.Time
	WindowTo   time.Time
	Conditions string
	OpenedAt   time.Time
	Objects    []string
}

// DeliveredAttemptRow 是一次至少有一件妥投的派送尝试：尝试本身的几格与逐件此刻的结果（对象升序）。
type DeliveredAttemptRow struct {
	Attempt     string
	Task        string
	ExecutedBy  string
	Place       string
	PlannedFrom time.Time
	ArrivedAt   time.Time
	Results     []DeliveredAttemptObjectResult
}

// DeliveredAttemptObjectResult 是一件货在这次尝试上此刻的结果：待确认之后有更正的取更正那一格，没有的取首次登记的那一格。
type DeliveredAttemptObjectResult struct {
	Object  string
	Outcome string
}
