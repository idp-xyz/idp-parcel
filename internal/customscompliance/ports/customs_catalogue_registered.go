package ports

import (
	"context"
	"errors"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
)

// CustomsCatalogueRegister 是「关务目录已登记」信封上报的那一本：口岸或申报路径。词与登记 CLI 的子命令、查阅的 `?registry=`
// 逐字同一个。
type CustomsCatalogueRegister uint8

const (
	CustomsCatalogueRegisterInvalid CustomsCatalogueRegister = iota
	CandidatePortRegister
	DeclarationPathRegister
)

func (register CustomsCatalogueRegister) String() string {
	switch register {
	case CandidatePortRegister:
		return "candidate-port"
	case DeclarationPathRegister:
		return "declaration-path"
	default:
		return ""
	}
}

// CustomsCatalogueRegisteredIntent 是一次口岸或申报路径落库的那一版。身份与生效起点进信封标识：同一版重放重发同一封、由入队
// 去重吞掉，新登一版是另一封。
type CustomsCatalogueRegisteredIntent struct {
	Tenant      domain.TenantID
	Register    CustomsCatalogueRegister
	Identity    string
	AppliesFrom time.Time
}

// ErrCustomsCatalogueHandoffRejected 说明框架确定性拒收了这封信（信封不合形）。重试长不出一封合形的信，与库不可达分开。
var ErrCustomsCatalogueHandoffRejected = errors.New("customs compliance: customs catalogue registered handoff rejected")

// CustomsCatalogueRegisteredHandoff 把「关务目录已登记」写入 Outbox，与版本行同一事务。等着它的是关务适用性答`状态未知`、
// 而缺的正是口岸或申报路径登记的那些：停在`等待运营登记`的委托，与已受理、没定出初始路由的包裹。没有这封信，补上登记之后
// 没有东西去推它们。交接失败上抛，信封与版本行同生共死。
type CustomsCatalogueRegisteredHandoff interface {
	HandOffCustomsCatalogueRegistered(ctx context.Context, intent CustomsCatalogueRegisteredIntent) error
}
