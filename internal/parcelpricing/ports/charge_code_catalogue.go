package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// ChargeCodeSaveOutcome 是计价费用代码目录登一版的答复。
type ChargeCodeSaveOutcome string

const (
	// ChargeCodeRegistered：新代码，或给已有代码换了名称，追加了一版。
	ChargeCodeRegistered ChargeCodeSaveOutcome = "REGISTERED"
	// ChargeCodeReplayed：这个代码最新一版就是这个名称，什么都没写。
	ChargeCodeReplayed ChargeCodeSaveOutcome = "ALREADY_REGISTERED"
	// ChargeCodeConflict：登记的人照着的已不是最新一版，什么都没写。
	ChargeCodeConflict ChargeCodeSaveOutcome = "CONFLICT"
)

// ChargeCodeRegister 往目录登一版。写入在没有环境事务时拒绝。
type ChargeCodeRegister interface {
	SaveChargeCode(ctx context.Context, tenant domain.TenantID, registration domain.ChargeCodeRegistration, at time.Time) (ChargeCodeSaveOutcome, error)
}

// ChargeCodeCatalogue 是价卡、仓储计费方案与费用项目映射核对代码用的：交回给定各码里目录上没有的那些，按给定的次序。
// 产品内置的码不在这里判，由调用方先剔掉。
type ChargeCodeCatalogue interface {
	UncataloguedChargeCodes(ctx context.Context, tenant domain.TenantID, codes []string) ([]string, error)
}

// ChargeCodeEntry 是目录上一个代码的最新一版。Name 为空说明是迁移收进来、还没起名的那一版。
type ChargeCodeEntry struct {
	Code         string
	Name         string
	Revision     int
	RegisteredAt time.Time
}

// ChargeCodeCatalogueRead 列出租户目录上每个代码的最新一版，按代码升序。
type ChargeCodeCatalogueRead interface {
	ListChargeCodes(ctx context.Context, tenant domain.TenantID) ([]ChargeCodeEntry, error)
}

// ChargeCodeUsage 是一个代码在 at 这一刻被几张在用的价卡、几个在用的仓储计费方案用到。价卡按方案算，一个方案只算一张；
// 其中向客户收费的另数一份——只有它们会形成客户费用，结算那边的确认条件与归属日只管得着它们。
type ChargeCodeUsage struct {
	PriceCards     int
	SellPriceCards int
	WarehousePlans int
}

// ChargeCodeUsageRead 数每个代码此刻用在几处。在用的价卡是 at 这一刻选得中的版本（适用期、截止与退役的折法同选卡），
// 在用的仓储计费方案是每个范围此刻生效的那一版。价卡数的是结算时会出的码（含总额上下限补的内置码）。没用到的码不在答复里。
type ChargeCodeUsageRead interface {
	ChargeCodeUsage(ctx context.Context, tenant domain.TenantID, at time.Time) (map[string]ChargeCodeUsage, error)
}
