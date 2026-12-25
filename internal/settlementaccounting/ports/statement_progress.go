package ports

import (
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// CustomerStatementProgress 是一张已发布对账单走到哪，由读面从争议、作废留痕与没撤销的核销现算，不是单上存着的。
type CustomerStatementProgress string

const (
	// StatementAwaitingDispute 单上至少一项争议没有终局结果。作废之前提出的争议照旧要处理，所以排在作废前面。
	StatementAwaitingDispute CustomerStatementProgress = "DISPUTED"
	// StatementOutstanding 核到单上的净额还不等于总额；总额为负的是还没抵给客户。
	StatementOutstanding    CustomerStatementProgress = "OUTSTANDING"
	StatementSettled        CustomerStatementProgress = "SETTLED"
	StatementProgressVoided CustomerStatementProgress = "VOIDED"
)

// CustomerStatementProgressWords 交回全部进展词，次序即筛选项的次序。
func CustomerStatementProgressWords() []string {
	return []string{string(StatementAwaitingDispute), string(StatementOutstanding), string(StatementSettled), string(StatementProgressVoided)}
}

// StatementAutoCut 说一户的对账单会不会到点自己出；不会的缺哪一样。
type StatementAutoCut string

const (
	StatementAutoCutScheduled StatementAutoCut = "SCHEDULED"
	// StatementAutoCutNoCycle 没登对账周期：这一户只由人出单，不是漏配。
	StatementAutoCutNoCycle StatementAutoCut = "NO_CYCLE"
	// StatementAutoCutNoArrangement 登了周期却没登对账安排，算不出哪一刻截。
	StatementAutoCutNoArrangement StatementAutoCut = "NO_ARRANGEMENT"
	// StatementAutoCutNoMoment 租户还没登截单时点，到点与手工都不出单。
	StatementAutoCutNoMoment StatementAutoCut = "NO_MOMENT"
)

// UnbilledAccountRow 是还有钱没出账的一个应收账户：已确认没出账的费用、没被单带走的调整与赔付各几笔、合计多少，与下一次什么时候
// 自己出单。判据与截单同一份：在没作废的已发布单上的算出账；登过后续纳入又没撤回的调整算出账。
//
// AdjustmentMinor 是借项减贷项的净额，CompensationMinor 为正是抵给客户的；三项都按账户的结算币种。UnattributedCount 是还没有归属日
// 的那几笔费用，截单时当场判。EarliestAttribution、LatestAttribution 照有归属日的那些，一笔都没有时为空。
type UnbilledAccountRow struct {
	Account             string
	LegalEntity         string
	Counterparty        string
	Currency            string
	ChargeCount         int64
	ChargeMinor         int64
	EarliestAttribution string
	LatestAttribution   string
	UnattributedCount   int64
	AdjustmentCount     int64
	AdjustmentMinor     int64
	CompensationCount   int64
	CompensationMinor   int64
	AutoCut             StatementAutoCut
	// NextClosing 与 NextCutAt 只在会自己出单时有：下一个还没截过的截止日，与它能截的那一刻。那一刻已经过去的，是到点了还没截。
	NextClosing string
	NextCutAt   *time.Time
}

// UnbilledAccountPages 是还没出账的应收账户（GET /settlement-statements?registry=unbilled-account）的声明。缺省序是账户正序。q 覆盖
// 账户与结算相对方的标识；一笔都没有的账户不在册上。
var UnbilledAccountPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name:        "unbilled-accounts",
	Sorts:       []cataloguepage.SortDimension{{Name: "account", Kind: cataloguepage.Text}},
	DefaultSort: cataloguepage.Sort{Field: "account"},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters:     []cataloguepage.FilterDimension{{Name: "account"}, {Name: "customer"}},
	Selectors:   []string{"registry"},
})
