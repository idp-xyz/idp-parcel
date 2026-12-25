package ports

import (
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// SupplierBillProgress 是一张已登记的供应商账单走到哪，由读面从审核决定、此刻的审核授权册与同一份主张的各版现算，不是册上存着的。
type SupplierBillProgress string

const (
	// SupplierBillReplaced 同一份主张有更新的一版。审核决定按主张与行共享、不分版本，旧的一版不再单独算「要审」。
	SupplierBillReplaced SupplierBillProgress = "REPLACED"
	// SupplierBillAwaitingAudit 还有金额没有任何审核结果，而这家供应商在这个责任法人下登着一位能审的操作者。
	SupplierBillAwaitingAudit SupplierBillProgress = "AWAITING_AUDIT"
	// SupplierBillNoAuditor 还有金额没有审核结果，却没登审核人，或登的不是操作者：谁来点都停在未决。
	SupplierBillNoAuditor SupplierBillProgress = "NO_AUDITOR"
	// SupplierBillDisputed 每一分都有了结果，但争议里还有没再审的。
	SupplierBillDisputed SupplierBillProgress = "DISPUTED"
	SupplierBillAudited  SupplierBillProgress = "AUDITED"
)

// SupplierBillProgressWords 交回全部进展词，次序即筛选项的次序。
func SupplierBillProgressWords() []string {
	return []string{
		string(SupplierBillAwaitingAudit), string(SupplierBillNoAuditor), string(SupplierBillDisputed),
		string(SupplierBillAudited), string(SupplierBillReplaced),
	}
}

// SupplierCostProgress 是一笔该付给供应商的成本走到哪：上没上账单、有没有形成应付。
type SupplierCostProgress string

const (
	SupplierCostAwaitingBill SupplierCostProgress = "AWAITING_BILL"
	// SupplierCostOnBill 有账单行对着它，还没有一分审核通过。整行都拒绝了的账单行不算。
	SupplierCostOnBill SupplierCostProgress = "ON_BILL"
	// SupplierCostPayable 凭它至少形成了一笔审核应付。
	SupplierCostPayable SupplierCostProgress = "PAYABLE"
	// SupplierCostSupplierUnrecorded 没记下是哪家供应商的旧行：账单行点名它会被接收口拒，等不来账单。
	SupplierCostSupplierUnrecorded SupplierCostProgress = "SUPPLIER_UNRECORDED"
	// SupplierCostWithdrawn 人工登记的撤下了，或算出来的那份因发生项失效不再成立。
	SupplierCostWithdrawn SupplierCostProgress = "WITHDRAWN"
)

func SupplierCostProgressWords() []string {
	return []string{
		string(SupplierCostAwaitingBill), string(SupplierCostOnBill), string(SupplierCostPayable),
		string(SupplierCostSupplierUnrecorded), string(SupplierCostWithdrawn),
	}
}

// SupplierCostRow 是该付给供应商的一笔成本：系统照协议算出来的（只取版本链上最新的一版），或人工登记的（Manual）。两种同在一个版本
// 名字空间里，账单行点名 Version 就对上了。
//
// Reason 对算出来的是发生原因，对人工登记的是种类。OccurredAt 是服务发生的时刻；承运商事后调整没有那一刻，取登记时刻。
// BilledMinor 是最新一版账单上对着它的各行主张金额减去已拒绝的（逐行减到零为止），PayableMinor 是凭它审核通过的；两样都按版本链数，账单对着被纠正掉的
// 那一版也算。Bills 是那几行账单。Scope、OccurrenceBasis 与 LegalEntity 取自发生项，读不到就空着；Basis、Original、EnteredBy 与
// 撤下三格只有人工登记的有。
type SupplierCostRow struct {
	Version          string
	Manual           bool
	Supplier         string
	FeeItem          string
	Reason           string
	Currency         string
	AmountMinor      int64
	OccurredAt       time.Time
	RecordedAt       time.Time
	Parcels          []string
	Declaration      string
	Scope            string
	OccurrenceBasis  string
	LegalEntity      string
	Agreement        string
	Basis            string
	Original         string
	EnteredBy        string
	WithdrawalReason string
	WithdrawnBy      string
	WithdrawnAt      *time.Time
	Progress         SupplierCostProgress
	BilledMinor      int64
	PayableMinor     int64
	Bills            []SupplierCostBillLine
}

// SupplierCostBillLine 是对着一笔成本的一行账单。BillNumber 为空读作未记。
type SupplierCostBillLine struct {
	Claim         string `json:"claim"`
	ClaimVersion  string `json:"version"`
	BillNumber    string `json:"number"`
	Line          string `json:"line"`
	ClaimedMinor  int64  `json:"claimed"`
	RejectedMinor int64  `json:"rejected"`
}

// SupplierCostPages 是该付给供应商的成本（GET /settlement-charges?registry=supplier-cost）的声明。缺省序是发生时刻正序：等账单最久的
// 在前。q 覆盖版本、费用项目、供应商、协议与报关批次；parcel 与 q 取或。
var SupplierCostPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "supplier-costs",
	Sorts: []cataloguepage.SortDimension{
		{Name: "occurredAt", Kind: cataloguepage.Instant},
		{Name: "recordedAt", Kind: cataloguepage.Instant},
	},
	DefaultSort: cataloguepage.Sort{Field: "occurredAt"},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "progress", Vocabulary: SupplierCostProgressWords(), Facet: true},
		{Name: "manual", Vocabulary: cataloguepage.BooleanVocabulary()},
		{Name: "supplier"},
		{Name: "currency"},
		{Name: "feeItem"},
		{Name: "declaration"},
		{Name: "version"},
		{Name: "parcel"},
	},
	Selectors: []string{"registry"},
})

// UnbilledSupplierRow 是还有成本没上账单的一家供应商、一种币种：几笔、多少，其中人工登记的几笔，最早与最晚发生在什么时候。
type UnbilledSupplierRow struct {
	Supplier    string
	Currency    string
	CostCount   int64
	CostMinor   int64
	ManualCount int64
	EarliestAt  time.Time
	LatestAt    time.Time
}

// UnbilledSupplierPages 是等账单的供应商（GET /settlement-charges?registry=unbilled-supplier）的声明。缺省序是最早那一笔的发生时刻
// 正序。一笔都不等的供应商不在册上；没记下供应商的成本不算在里面。
var UnbilledSupplierPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "unbilled-suppliers",
	Sorts: []cataloguepage.SortDimension{
		{Name: "earliestAt", Kind: cataloguepage.Instant},
		{Name: "supplier", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "earliestAt"},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text, cataloguepage.Text},
	Filters:     []cataloguepage.FilterDimension{{Name: "supplier"}, {Name: "currency"}},
	Selectors:   []string{"registry"},
})
