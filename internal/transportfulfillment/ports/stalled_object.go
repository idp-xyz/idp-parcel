package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// 停滞的货为什么停（StalledObjectRow.Kind 的词表）。一件货同时只列一行，取最说得清下一步的那一种：派送任务没形成，派送窗口已过，
// 都不是才是在承运商手里没有动静。
const (
	// StalledWithoutNews 是货交给承运商之后，一直没有到达、轨迹或下一次交接。
	StalledWithoutNews = "NO_NEWS_FROM_CARRIER"
	// StalledPastDeliveryWindow 是派送窗口已过，还没有签收。
	StalledPastDeliveryWindow = "DELIVERY_WINDOW_PASSED"
	// StalledDeliveryTaskUnformed 是末端承运商已经接了货，派送任务却缺收件地点、窗口或交付条件而没形成。
	StalledDeliveryTaskUnformed = "DELIVERY_TASK_NOT_FORMED"
)

// StalledObjectPages 是停滞的货（GET /stalled-transport-objects）的声明。缺省停得最久的在前。行标识是（停法，段或任务，对象）。
var StalledObjectPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name:        "stalled-transport-objects",
	Sorts:       []cataloguepage.SortDimension{{Name: "since", Kind: cataloguepage.Instant}},
	DefaultSort: cataloguepage.Sort{Field: "since"},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text, cataloguepage.Text, cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "kind", Vocabulary: []string{StalledWithoutNews, StalledPastDeliveryWindow, StalledDeliveryTaskUnformed}},
	},
})

// StalledObjectRow 是一件停在路上的货。Since 随停法不同：没有动静的是最后一次听到它的时刻，窗口已过的是窗口结束的时刻，任务没形成的
// 是第一次答缺的时刻。Segment 与 Task 按停法各有其一；Carrier 与 OnwardNode 取此刻作数的最近一次交接，读不到即空。
type StalledObjectRow struct {
	Kind       string
	Object     string
	Segment    string
	Task       string
	Place      string
	Carrier    string
	OnwardNode string
	Since      time.Time
	// Missing 只在派送任务没形成时有：缺的是收件地点、窗口还是交付条件。
	Missing []string
	// LastOutcome 与 LastAttemptAt 是那项派送任务上最近一次到场的结果；没有到场过即空与零值。
	LastOutcome   string
	LastAttemptAt time.Time
}

// StalledObjectCutoffs 是判停滞的两个时刻，由编排按产品常量与钟算出，读口只比较。
type StalledObjectCutoffs struct {
	// Now 判派送窗口过没过。
	Now time.Time
	// SilentBefore 是最后一次动静早于它就算没有动静。
	SilentBefore time.Time
}

// StalledObjectQueue 列租户内停在路上的货。
type StalledObjectQueue interface {
	ListStalledObjects(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		cutoffs StalledObjectCutoffs,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[StalledObjectRow], error)
}
