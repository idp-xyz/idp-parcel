package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// LedgerBookRevision 是一个账套的某一版设置。
type LedgerBookRevision struct {
	Book         domain.LedgerBook
	Revision     int
	RegisteredAt time.Time
}

// LedgerBookRegister 是账套册，一家责任法人一个。改了追加一版，内容不变答重放，照着的已不是最新一版答冲突。
type LedgerBookRegister interface {
	LedgerBook(ctx context.Context, tenant domain.TenantID, entity domain.LegalEntityReference) (LedgerBookRevision, bool, error)
	ListLedgerBooks(ctx context.Context, tenant domain.TenantID) ([]LedgerBookRevision, error)
	SaveLedgerBook(ctx context.Context, tenant domain.TenantID, book domain.LedgerBook, at time.Time) (CatalogueRegistrationEffect, error)
}

// VoucherAccountView 一次读出生成凭证要用的科目，与每个费用代码每一头选的科目。
type VoucherAccountView interface {
	VoucherAccounts(ctx context.Context, tenant domain.TenantID) (map[string]domain.VoucherAccount, map[domain.LedgerSide]map[string]string, error)
}

// VoucherKindWindow 是一种凭证从哪天起由本产品出。FromAt 是那一天在账套时区里开始的那一刻。
type VoucherKindWindow struct {
	Kind    domain.VoucherKind
	FromDay string
	FromAt  time.Time
}

// VoucherSourceQuery 收窄要取的来源：哪家法人、业务日到哪天为止、哪几种。Limit 是每一种来源各自的行数上限。
type VoucherSourceQuery struct {
	LegalEntity domain.LegalEntityReference
	Timezone    string
	Until       string
	Windows     []VoucherKindWindow
	Limit       int
}

// VoucherSourceView 取还没被任何未作废的批次占着的来源。业务日早于启用月、并且在启用月之前就已形成的不取：那部分财务已经自己记过。
type VoucherSourceView interface {
	UnvouchedSources(ctx context.Context, tenant domain.TenantID, query VoucherSourceQuery) ([]domain.VoucherSource, error)
}

// ChargeCompositionView 按评价读每个费用代码的金额。读不到的不在答复里。
type ChargeCompositionView interface {
	ChargeCompositions(ctx context.Context, tenant domain.TenantID, evaluations []string) (map[string][]domain.ChargeAmount, error)
}

// VoucherPartyView 读往来单位的名称与它在 system 那个外部系统里的编码。
type VoucherPartyView interface {
	VoucherParties(ctx context.Context, tenant domain.TenantID, system string, parties []string) (map[string]domain.VoucherParty, error)
}

// VoucherRateView 取记账汇率：序列在 inForceAt 那一刻在用的版本里，on 那一刻所在期次的取值。两个时刻分开问：
// 期初汇率总是当月一日公布之后才登记、复核，照一日那一刻的在用版本去取，每个月都会答没有。
type VoucherRateView interface {
	RateOn(ctx context.Context, tenant domain.TenantID, series string, inForceAt, on time.Time) (OperatingRate, bool, error)
	MinorScale(currency string) (int, bool)
}

// VoucherBatchState 是一批凭证走到哪一步。
type VoucherBatchState string

const (
	VoucherBatchGenerated VoucherBatchState = "GENERATED"
	VoucherBatchPosted    VoucherBatchState = "POSTED"
	VoucherBatchVoided    VoucherBatchState = "VOIDED"
)

// VoucherBatchPages 是凭证批次册（GET /settlement-voucher-batches）的声明：新的期间在前，同一期后出的在前。各家公司排在一起，按 legalEntity
// 收窄；state 带分面，还有几批没登入账由它答。q 覆盖批号，期间写在里面。
var VoucherBatchPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name:        "voucher-batches",
	Sorts:       []cataloguepage.SortDimension{{Name: "period", Kind: cataloguepage.Text}},
	DefaultSort: cataloguepage.Sort{Field: "period", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Integer, cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "legalEntity"},
		{Name: "period"},
		{Name: "state", Vocabulary: []string{string(VoucherBatchGenerated), string(VoucherBatchPosted), string(VoucherBatchVoided)}, Facet: true},
	},
})

// VoucherEntityStanding 是一家公司的凭证出到哪了：没作废的批次里最晚的那一期，与还没登入账的批数。一批都没出过的不在其中。
type VoucherEntityStanding struct {
	LegalEntity string
	LastPeriod  string
	Waiting     int
}

// VoucherBatchEventKind 是一批凭证上发生的一件事。
type VoucherBatchEventKind string

const (
	VoucherEventGenerated        VoucherBatchEventKind = "GENERATED"
	VoucherEventPosted           VoucherBatchEventKind = "POSTED"
	VoucherEventPostingWithdrawn VoucherBatchEventKind = "POSTING_WITHDRAWN"
	VoucherEventVoided           VoucherBatchEventKind = "VOIDED"
)

// VoucherBatchEvent 是经过里的一行。
type VoucherBatchEvent struct {
	Kind     VoucherBatchEventKind
	At       time.Time
	Operator string
	Reason   string
}

// VoucherBatch 是一批凭证的抬头。
type VoucherBatch struct {
	ID           string
	LegalEntity  string
	Period       string
	Sequence     int
	BookRevision int
	BookCurrency string
	FirstNumber  int
	LastNumber   int
	Vouchers     int
	Sources      int
	BookMinor    int64
	Digest       string
	State        VoucherBatchState
	Events       []VoucherBatchEvent
}

// VouchedSourceRow 是一批里的一条来源，给人从凭证点回到结算事实。
type VouchedSourceRow struct {
	Key         string
	Kind        domain.VoucherSourceKind
	Document    string
	Date        string
	Party       string
	Currency    string
	AmountMinor int64
	Voucher     int
}

// VoucherBatchStore 是凭证批次册。
type VoucherBatchStore interface {
	// LockLedgerBook 让同一账套的生成与作废排队：两个人同时生成，后到的那一个读到先到那一批占走了什么。
	LockLedgerBook(ctx context.Context, tenant domain.TenantID, entity domain.LegalEntityReference) error
	// NextVoucherNumber 是这一期接着往下的凭证号，作废的批次不占号。
	NextVoucherNumber(ctx context.Context, tenant domain.TenantID, entity domain.LegalEntityReference, period domain.AccountingPeriod) (int, error)
	// SaveVoucherBatch 落一批，交回它的号。
	SaveVoucherBatch(ctx context.Context, tenant domain.TenantID, batch VoucherBatch, composition domain.VoucherComposition, event VoucherBatchEvent) (VoucherBatch, error)
	// MoveVoucherBatch 把一批从 from 移到 to、记下这件事；作废同时放开它占着的来源。此刻不在 from 答假。
	MoveVoucherBatch(ctx context.Context, tenant domain.TenantID, batch string, from, to VoucherBatchState, event VoucherBatchEvent) (bool, error)
	VoucherBatch(ctx context.Context, tenant domain.TenantID, batch string) (VoucherBatch, bool, error)
	ListVoucherBatches(ctx context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query) (cataloguepage.Result[VoucherBatch], error)
	VoucherStandings(ctx context.Context, tenant domain.TenantID) ([]VoucherEntityStanding, error)
	Vouchers(ctx context.Context, tenant domain.TenantID, batch string) ([]domain.Voucher, error)
	// VoucherSources 列一张凭证的来源，至多 limit 行。
	VoucherSources(ctx context.Context, tenant domain.TenantID, batch string, voucher, limit int) ([]VouchedSourceRow, error)
	// HasVouchers 说这个账套有没有出过没作废的凭证：出过就不能再换本位币。
	HasVouchers(ctx context.Context, tenant domain.TenantID, entity domain.LegalEntityReference) (bool, error)
}
