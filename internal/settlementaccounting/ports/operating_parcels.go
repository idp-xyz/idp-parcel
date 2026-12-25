package ports

import (
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// OperatingParcelProgress 是一件包裹的毛利走到哪：采用的各口径都出了，还是有一口答不出、答不出的那一样要不要人去补。由读面从答案上的
// 原因词现算，不是册上存着的。
type OperatingParcelProgress string

const (
	// OperatingParcelToFix 缺的那一样不会自己来：要指定委托、补登离段、写明由谁报关、登换算或分摊规则、补成本。
	OperatingParcelToFix OperatingParcelProgress = "TO_FIX"
	// OperatingParcelWaiting 缺的各样到了时候自己会到：货没终局、运费在算、客户费用没确认、供应商账单没审完；采用的一个口径两侧都还没有
	// 事实、册上连答不出都没写的，也是等着。
	OperatingParcelWaiting OperatingParcelProgress = "WAITING"
	// OperatingParcelNotAllocated 有一笔指到多件的金额，它的费用项目登记为不分摊：租户自己定的，既不用补也等不来。
	OperatingParcelNotAllocated OperatingParcelProgress = "NOT_ALLOCATED"
	OperatingParcelAnswered     OperatingParcelProgress = "ANSWERED"
)

// OperatingParcelProgressWords 交回全部进度词，次序即几样都占时先说哪一样。
func OperatingParcelProgressWords() []string {
	return []string{string(OperatingParcelToFix), string(OperatingParcelWaiting), string(OperatingParcelNotAllocated), string(OperatingParcelAnswered)}
}

// directOperatingReasons 是答不出毛利的全部原因词（application.DirectOperatingReason）与各自落到的进度，次序即筛选项的次序。
var directOperatingReasons = []struct {
	word     string
	progress OperatingParcelProgress
}{
	{"SEGMENT_UNCOMMISSIONED", OperatingParcelToFix},
	// 终局了才判到段：包裹走完了还在段上，是那一次交接或离段漏登了，不会自己来。
	{"SEGMENT_NOT_LEFT", OperatingParcelToFix},
	{"SEGMENT_OPEN", OperatingParcelToFix},
	{"SEGMENT_COST_UNFORMED", OperatingParcelToFix},
	{"SUPPLIER_COST_UNFORMED", OperatingParcelToFix},
	{"SUPPLIER_SIDE_MISSING", OperatingParcelToFix},
	{"CUSTOMS_HANDLER_UNSTATED", OperatingParcelToFix},
	{"CUSTOMS_CHARGE_UNRESOLVED", OperatingParcelToFix},
	// 预估口径上缺客户一侧是没算出来；已确认口径上只是还没确认，见 DirectOperatingAwaitsConfirmation。
	{"CUSTOMER_SIDE_MISSING", OperatingParcelToFix},
	{"SHARED_COST_UNCONFIGURED", OperatingParcelToFix},
	{"ALLOCATION_BASIS_MISSING", OperatingParcelToFix},
	{"ALLOCATION_MEMBERS_UNRESOLVED", OperatingParcelToFix},
	{"CURRENCY_MIXED", OperatingParcelToFix},
	{"CONVERSION_UNREGISTERED", OperatingParcelToFix},
	{"RATE_UNAVAILABLE", OperatingParcelToFix},
	{"SERVICE_FORM_UNOBSERVED", OperatingParcelToFix},
	{"NOT_FINAL", OperatingParcelWaiting},
	{"SEGMENT_COST_PENDING", OperatingParcelWaiting},
	{"SUPPLIER_COST_UNAUDITED", OperatingParcelWaiting},
	{"SHARED_COST_NOT_ALLOCATED", OperatingParcelNotAllocated},
}

// DirectOperatingAwaitsConfirmation 是已确认口径上的 CUSTOMER_SIDE_MISSING：预估口径也采用着的，没算出来由那一口说，这一口只是等确认，
// 算等着；只采用已确认的，没有哪一口替它说没算出来，照样算要人补。
const DirectOperatingAwaitsConfirmation = "CUSTOMER_SIDE_MISSING"

// DirectOperatingReasonWords 交回全部原因词。
func DirectOperatingReasonWords() []string {
	words := make([]string, 0, len(directOperatingReasons))
	for _, reason := range directOperatingReasons {
		words = append(words, reason.word)
	}
	return words
}

// DirectOperatingReasonsAt 交回落到这一步的原因词。
func DirectOperatingReasonsAt(progress OperatingParcelProgress) []string {
	words := []string{}
	for _, reason := range directOperatingReasons {
		if reason.progress == progress {
			words = append(words, reason.word)
		}
	}
	return words
}

// OperatingParcelRow 是经营结果册上的一件包裹：各口径已经派生的毛利快照，与答不出的那几口。两样合在一行，按包裹翻页：分开翻，一件包裹的
// 两口会落在不同的页上，页底的总数也对不上列着的行。RecordedAt 是其中最近写下的一刻。
type OperatingParcelRow struct {
	Scope        string
	RecordedAt   time.Time
	Progress     OperatingParcelProgress
	Results      []OperatingResultCatalogueRow
	Dispositions []DirectOperatingDispositionRecord
}

// OperatingParcelPages 是经营结果册（GET /settlement-operating-results?registry=operating-result）的声明，一件包裹一行。
//
// 缺省序是最近写下的在前；另放分析范围。progress 与 loss（有一口毛利是负的）、reason（缺的是哪几样，一件包裹可以缺几样）带分面：页面
// 照它们摆要办的几队。margin 是至少有一口出了毛利。scope 与 customer 不设词表：前者由页面把运单号认成包裹再点名，后者点名包裹所属
// 委托的客户账户。q 覆盖分析范围，与 customer 一起给时取并。
var OperatingParcelPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "operating-parcels",
	Sorts: []cataloguepage.SortDimension{
		{Name: "recordedAt", Kind: cataloguepage.Instant},
		{Name: "scope", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "recordedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "progress", Vocabulary: OperatingParcelProgressWords(), Facet: true},
		{Name: "loss", Vocabulary: cataloguepage.BooleanVocabulary(), Facet: true},
		{Name: "reason", Vocabulary: DirectOperatingReasonWords(), Facet: true},
		{Name: "margin", Vocabulary: cataloguepage.BooleanVocabulary()},
		{Name: "scope"},
		{Name: "customer"},
	},
	Selectors: []string{"registry"},
})
