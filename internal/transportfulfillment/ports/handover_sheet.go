package ports

import (
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// HandoverSheetFilter 按交接范围点名一张单。
const HandoverSheetFilter = "scope"

// 一张交接单此刻的状况：先看有没有待确认的，再看有没有被拒收的，都没有就是全部交接了。与 domain.HandoverScopeSummary 同一口径，
// 测试拿它逐张对。
const (
	HandoverSheetPending    = "PENDING_CONFIRMATION"
	HandoverSheetRefused    = "REFUSED"
	HandoverSheetHandedOver = "HANDED_OVER"
)

// HandoverSheetPages 是交接单册（registry=handover-sheet）的声明：同一个交接范围里的各件收成一行，件数只数各件当前那一版。缺省序是
// 最近一次判的时刻倒序。standing 答分面，object 按货点名。逐件看 registry=transport-handover，用同名的 scope 一维点名。
var HandoverSheetPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name:        "transport-fulfillment-records/handover-sheet",
	Sorts:       []cataloguepage.SortDimension{{Name: "judgedAt", Kind: cataloguepage.Instant}},
	DefaultSort: cataloguepage.Sort{Field: "judgedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "standing", Facet: true, Vocabulary: []string{HandoverSheetPending, HandoverSheetRefused, HandoverSheetHandedOver}},
		{Name: HandoverSheetFilter},
		{Name: ObjectFilter},
	},
	Selectors: []string{RecordsRegistrySelector},
})

// HandoverSheetRow 是一张交接单。交接范围由登记方给，同一范围里各件的双方、站点与段声明可以不同，所以各是一列不重复的值，升序。
type HandoverSheetRow struct {
	Scope          string
	Standing       string
	JudgedAt       time.Time
	Objects        int64
	HandedOver     int64
	Refused        int64
	Pending        int64
	ReleasedBy     []string
	ReceivedBy     []string
	ReleasingNodes []string
	ReceivingNodes []string
	OnwardNodes    []string
	ServiceActions []string
	Segments       []string
	EnteredBy      []string
	Originals      []string
}
