package ports

import (
	"context"
	"errors"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
)

// NetworkDefinitionFamily 是「网络定义已登记」信封上报的那一族：稳定定义六族各一个。词与登记口路径、登记 CLI 的
// `-kind`、查阅的 `?family=` 逐字同一个，同一本册在几处不换词。
//
// 只收稳定定义：可达性判断答`未配置`的两种来由——网点目录是空的、判断时点没有适用的路线策略——只有这六族的登记解得开。
// 临时可用性调整与段计价区域不在里面：调整说的是一段时间里通不通，判断照样形成（形成成不可达）；段计价区域只管选路比价，
// 不管能不能判。把它们也报出去，多唤醒一轮无害，却会让读信的人以为它们能解开这一停。
type NetworkDefinitionFamily uint8

const (
	NetworkDefinitionFamilyInvalid NetworkDefinitionFamily = iota
	NodeDefinitionFamily
	ConnectionDefinitionFamily
	LineDefinitionFamily
	ServiceAreaDefinitionFamily
	ServiceCalendarDefinitionFamily
	RouteStrategyDefinitionFamily
)

func (family NetworkDefinitionFamily) String() string {
	switch family {
	case NodeDefinitionFamily:
		return "node"
	case ConnectionDefinitionFamily:
		return "connection"
	case LineDefinitionFamily:
		return "line"
	case ServiceAreaDefinitionFamily:
		return "service-area"
	case ServiceCalendarDefinitionFamily:
		return "service-calendar"
	case RouteStrategyDefinitionFamily:
		return "route-strategy"
	default:
		return ""
	}
}

// NetworkDefinitionRegisteredIntent 是一次网络定义落库的那一版：租户、哪一族、身份与版本号。身份与版本进信封标识——
// 同一版重放重发同一封、由入队去重吞掉，新登一版是另一封。服务日历没有自己的编码，身份取它的适用对象（种类加编码）。
type NetworkDefinitionRegisteredIntent struct {
	Tenant   domain.TenantID
	Family   NetworkDefinitionFamily
	Identity string
	Version  int32
}

// ErrNetworkDefinitionHandoffRejected 说明框架确定性拒收了这封信（信封不合形）。重试长不出一封合形的信，与库不可达分开。
var ErrNetworkDefinitionHandoffRejected = errors.New("network routing: network definition registered handoff rejected")

// NetworkDefinitionRegisteredHandoff 把「网络定义已登记」写入 Outbox，与版本行同一事务（ADR-0094 决定四：续办的触发与
// 入账同笔落地）。等着它的是小包托运那边停在`等待运营登记`、因为网络定义没登而判不出可达性的委托：没有这封信，那些
// 委托只能等下一封别的登记信封路过。交接失败上抛，信封与版本行同生共死。
type NetworkDefinitionRegisteredHandoff interface {
	HandOffNetworkDefinitionRegistered(ctx context.Context, intent NetworkDefinitionRegisteredIntent) error
}
