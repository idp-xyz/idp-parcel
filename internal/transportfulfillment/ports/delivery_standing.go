package ports

import (
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// DeliveryNextStep 是一件要派送的货此刻轮到人做哪一件事。各格互斥，签收了的与离开了派送段的不等人。
type DeliveryNextStep string

const (
	// DeliveryOpenTask：派送任务还没建成——记在派送待形成册上，或货已在派送段里而一项任务都没有。
	DeliveryOpenTask DeliveryNextStep = "OPEN_TASK"
	// DeliveryRecordResult：任务建了，这项任务上还没登过派送结果。
	DeliveryRecordResult DeliveryNextStep = "RECORD_RESULT"
	// DeliveryConfirmResult：最近一次派送的结果还待确认。
	DeliveryConfirmResult DeliveryNextStep = "CONFIRM_RESULT"
	// DeliverySign：最近一次派送妥投了，签收还没登。
	DeliverySign DeliveryNextStep = "SIGN"
	// DeliveryRedeliver：最近一次派送没交到，或那一次的签收已撤销，要再派一次。
	DeliveryRedeliver DeliveryNextStep = "REDELIVER"
	// DeliveryNone：上面都不是。
	DeliveryNone DeliveryNextStep = "NONE"
)

// DeliveryStandingPages 是「要派送的每件货」（registry=delivery-standing）的声明。
//
// 一件货一行：在末端派送段里、有过派送任务、派送结果或签收、或还记在派送待形成册上的才在册。缺省序是最近一件事发生的时刻倒序；
// waitingSince 是轮到这一步起算的时刻。nextStep 答分面。object 与 segment 点名标识，是原词相等不是 q 的包含；object 与 q 一起给时
// 命中哪一个都算：运单号认成了包裹的，照样按包裹找得到。
var DeliveryStandingPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "transport-fulfillment-records/delivery-standing",
	Sorts: []cataloguepage.SortDimension{
		{Name: "updatedAt", Kind: cataloguepage.Instant},
		{Name: "waitingSince", Kind: cataloguepage.Instant},
	},
	DefaultSort: cataloguepage.Sort{Field: "updatedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "nextStep", Facet: true, Vocabulary: []string{
			string(DeliveryOpenTask), string(DeliveryRecordResult), string(DeliveryConfirmResult),
			string(DeliverySign), string(DeliveryRedeliver), string(DeliveryNone),
		}},
		{Name: ObjectFilter},
		{Name: SegmentFilter},
	},
	Selectors: []string{RecordsRegistrySelector},
})

// DeliveryStandingRow 是一件要派送的货。各段在就有、不在就空：任务、最近一次派送、签收各取最近的那一份，更早的在各自的册上。
type DeliveryStandingRow struct {
	Object       string
	NextStep     DeliveryNextStep
	WaitingSince time.Time
	UpdatedAt    time.Time
	// Segment 是最近进的那个末端派送段，Carrier 是那一段当前认定的承运方，HandedTo 是交接单上写的接收方；没进过派送段的都空。
	Segment  string
	Carrier  string
	HandedTo string
	// Left 在场即货不在派送段里了，而且不是签收走的。
	Left *DeliveryDepartureRow
	// Pending 在场即派送待形成册上还缺着。
	Pending *DeliveryPendingRow
	Task    *DeliveryTaskRow
	// Attempts 是登过几次派送。
	Attempts int64
	Attempt  *DeliveryAttemptRow
	// Delivery 是还算数的那一份签收；没有时是最近撤销的那一份，带着撤销。
	Delivery *EffectiveDeliveryCatalogueRow
}

// DeliveryDepartureRow 说货怎么离开派送段的：转交了别人、控制终止，或那次交接改判失效。
type DeliveryDepartureRow struct {
	Kind string
	At   time.Time
}

// DeliveryDepartureVoided 是交接改判失效那一格的词；另两格取参与结束的原词。
const DeliveryDepartureVoided = "VOIDED"

// DeliveryPendingRow 是派送待形成册上的那一条。
type DeliveryPendingRow struct {
	Segment         string
	Missing         []string
	FirstAnsweredAt time.Time
	LastAskedAt     time.Time
}

// DeliveryTaskRow 是最近一项派送任务。OpenedBy 是人工建的那位操作者，系统建的为空。
type DeliveryTaskRow struct {
	Task       string
	State      string
	Place      string
	WindowFrom time.Time
	WindowTo   time.Time
	Conditions string
	OpenedAt   time.Time
	OpenedBy   string
}

// DeliveryAttemptRow 是最近一次派送与这件货在那一次上此刻的结果：待确认之后定了的取定下来的那一格。
type DeliveryAttemptRow struct {
	Attempt     string
	Task        string
	ExecutedBy  string
	Place       string
	PlannedFrom time.Time
	PlannedTo   time.Time
	ArrivedAt   time.Time
	Evidence    string
	Outcome     string
	Basis       string
	Source      string
	OccurredAt  time.Time
	// ConfirmedAt 在场即结果是待确认之后定下来的，ConfirmedBy 是定它的操作者，执行方自己补的为空。
	ConfirmedAt *time.Time
	ConfirmedBy string
	ManualEntry *ManualEntryNote
}
