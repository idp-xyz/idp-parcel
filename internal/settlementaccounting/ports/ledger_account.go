package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// LedgerAccountEntry 是会计科目的最新一版。Parent 为空即一级科目。
type LedgerAccountEntry struct {
	Code         string
	Name         string
	Category     domain.LedgerAccountCategory
	Direction    domain.BalanceDirection
	Parent       string
	Active       bool
	Revision     int
	RegisteredAt time.Time
}

// LedgerAccountRegister 是会计科目册。登记用例先读科目、上级与下级，判过再存；存的时候与最新一版的名称、停用都相同答重放，
// 照着的版次（见 domain.SeenRevision）已不是最新答冲突，再不然追加一版。类别、余额方向与上级登了不改，由用例在存之前判。
type LedgerAccountRegister interface {
	LedgerAccount(ctx context.Context, tenant domain.TenantID, code domain.LedgerAccountCode) (LedgerAccountEntry, bool, error)
	// LedgerAccountChildren 数这个科目直接的下级：一共几个、其中几个没停用。
	LedgerAccountChildren(ctx context.Context, tenant domain.TenantID, code domain.LedgerAccountCode) (total int, active int, err error)
	SaveLedgerAccount(ctx context.Context, tenant domain.TenantID, registration domain.LedgerAccountRegistration, at time.Time) (CatalogueRegistrationEffect, error)
}

// ChargeCodeLedgerAccountRegister 是费用代码的科目册：每个代码每一头一行最新的科目。与最新一版同科目答重放，照着的版次已不是最新答
// 冲突，改选追加一版。
type ChargeCodeLedgerAccountRegister interface {
	SaveChargeCodeLedgerAccount(ctx context.Context, tenant domain.TenantID, mapping domain.ChargeCodeLedgerAccount, at time.Time) (CatalogueRegistrationEffect, error)
	// ChargeCodesOnLedgerAccount 数此刻记到这个科目上的费用代码头数。停用科目前要它是零。
	ChargeCodesOnLedgerAccount(ctx context.Context, tenant domain.TenantID, code domain.LedgerAccountCode) (int, error)
}
