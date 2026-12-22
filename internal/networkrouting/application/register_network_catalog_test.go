package application_test

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/networkrouting/application"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// 本文件证目录登记用例的三件职责：受理门把缺件译成指名拒绝且不放行到写入口、齐备的
// 登记原样透传（一个字段都不补不改）、写入口的错误上抛不折格。写入口本身的版本纪律
// （接续闭合、修订同事务 +1、主键与部分唯一索引）由适配器真库用例证，这里用替身。
// 验证值一律 SYN- 合成（隔离合成只记 S）。

var catalogEffective = time.Date(2026, 8, 20, 12, 0, 0, 0, time.UTC)

type catalogRegistryDouble struct {
	err   error
	calls int
	// order 记写入口各方法被调的先后，线路版本行与它的成本依据谁先落要看得见。
	order []string

	lastTenant domain.TenantID
	node       ports.NodeDefinitionVersion
	connection ports.ConnectionDefinitionVersion
	line       ports.LineDefinitionVersion
	area       ports.ServiceAreaDefinitionVersion
	calendar   ports.ServiceCalendarDefinitionVersion
	strategy   ports.RouteStrategyDefinitionVersion
	adjustment ports.AvailabilityAdjustmentStatement

	costBasesErr     error
	zonesLine        string
	zonesVersion     int32
	zones            []ports.LegPricingZone
	zonesErr         error
	costBasesLine    string
	costBasesVersion int32
	costBases        []ports.LineSegmentCostBasis
}

func (double *catalogRegistryDouble) RegisterNodeVersion(
	_ context.Context, tenant domain.TenantID, row ports.NodeDefinitionVersion,
) error {
	double.calls++
	double.lastTenant, double.node = tenant, row
	return double.err
}

func (double *catalogRegistryDouble) RegisterConnectionVersion(
	_ context.Context, tenant domain.TenantID, row ports.ConnectionDefinitionVersion,
) error {
	double.calls++
	double.lastTenant, double.connection = tenant, row
	return double.err
}

func (double *catalogRegistryDouble) RegisterLineVersion(
	_ context.Context, tenant domain.TenantID, row ports.LineDefinitionVersion,
) error {
	double.calls++
	double.order = append(double.order, "line")
	double.lastTenant, double.line = tenant, row
	return double.err
}

func (double *catalogRegistryDouble) RegisterServiceAreaVersion(
	_ context.Context, tenant domain.TenantID, row ports.ServiceAreaDefinitionVersion,
) error {
	double.calls++
	double.lastTenant, double.area = tenant, row
	return double.err
}

func (double *catalogRegistryDouble) RegisterServiceCalendarVersion(
	_ context.Context, tenant domain.TenantID, row ports.ServiceCalendarDefinitionVersion,
) error {
	double.calls++
	double.lastTenant, double.calendar = tenant, row
	return double.err
}

func (double *catalogRegistryDouble) RegisterRouteStrategyVersion(
	_ context.Context, tenant domain.TenantID, row ports.RouteStrategyDefinitionVersion,
) error {
	double.calls++
	double.lastTenant, double.strategy = tenant, row
	return double.err
}

func (double *catalogRegistryDouble) RegisterLineCostBases(
	_ context.Context, tenant domain.TenantID, lineCode string, version int32, bases []ports.LineSegmentCostBasis,
) error {
	double.calls++
	double.order = append(double.order, "line-cost-bases")
	double.lastTenant = tenant
	double.costBasesLine, double.costBasesVersion, double.costBases = lineCode, version, bases
	if double.costBasesErr != nil {
		return double.costBasesErr
	}
	return double.err
}

func (double *catalogRegistryDouble) RegisterLegPricingZones(
	_ context.Context, tenant domain.TenantID, lineCode string, version int32, zones []ports.LegPricingZone,
) error {
	double.calls++
	double.lastTenant = tenant
	double.zonesLine, double.zonesVersion, double.zones = lineCode, version, zones
	return double.zonesErr
}

func (double *catalogRegistryDouble) RegisterAvailabilityAdjustment(
	_ context.Context, tenant domain.TenantID, row ports.AvailabilityAdjustmentStatement,
) error {
	double.calls++
	double.lastTenant, double.adjustment = tenant, row
	return double.err
}

func newCatalogRegistration(t *testing.T, registry ports.NetworkCatalogRegistry) *application.NetworkCatalogRegistration {
	t.Helper()
	service, err := application.NewNetworkCatalogRegistration(registry)
	if err != nil {
		t.Fatalf("构造目录登记用例：%v", err)
	}
	return service
}

func catalogTenant(t *testing.T) domain.TenantID {
	t.Helper()
	return value(t, domain.NewTenantID, "SYN-TENANT-1")
}

func validNode() ports.NodeDefinitionVersion {
	return ports.NodeDefinitionVersion{
		Code: "SYN-NODE-HUB", Version: 1, BusinessTimezone: "Asia/Shanghai",
		EffectiveFrom: catalogEffective,
	}
}

func validConnection() ports.ConnectionDefinitionVersion {
	return ports.ConnectionDefinitionVersion{
		Code: "SYN-CONN-A-B", Version: 1, FromNode: "SYN-NODE-A", ToNode: "SYN-NODE-B",
		BusinessTimezone: "Asia/Shanghai", EffectiveFrom: catalogEffective,
	}
}

func validLine() ports.LineDefinitionVersion {
	return ports.LineDefinitionVersion{
		Code: "SYN-LINE-EU", Version: 1, Segments: []string{"SYN-CONN-A-B"},
		BusinessTimezone: "Asia/Shanghai", ApplicableScopes: []string{"SYN-SCOPE-DECLARED"},
		EffectiveFrom: catalogEffective,
	}
}

func validArea() ports.ServiceAreaDefinitionVersion {
	return ports.ServiceAreaDefinitionVersion{
		Code: "SYN-AREA-DE", Version: 1, EffectiveFrom: catalogEffective,
	}
}

func validCalendar() ports.ServiceCalendarDefinitionVersion {
	return ports.ServiceCalendarDefinitionVersion{
		TargetKind: ports.TargetNode, TargetCode: "SYN-NODE-HUB", Version: 1,
		EffectiveFrom: catalogEffective, ProcessingMinutes: minutes(240),
	}
}

func validStrategy() ports.RouteStrategyDefinitionVersion {
	return ports.RouteStrategyDefinitionVersion{
		Code: "SYN-STRATEGY-1", Version: 1, ApplicableScopes: []string{"SYN-SCOPE-DECLARED"},
		EffectiveFrom: catalogEffective,
	}
}

func validAdjustment() ports.AvailabilityAdjustmentStatement {
	return ports.AvailabilityAdjustmentStatement{
		Code: "SYN-ADJ-1", Version: 1,
		TargetKind: ports.TargetLine, TargetCode: "SYN-LINE-EU",
		Kind: ports.AdjustmentSuspension, Source: "SYN-NET-OPS/EVT-1",
		EffectiveAt: catalogEffective,
	}
}

// register 把七族登记收敛成一个签名，让门用例按族查表；它只透传结果，不吸收错误。
type registerCall func(t *testing.T, service *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error)

// Covers: 票 04 件①「受理门齐备：拒零值、逐格指名」。每格改坏一件，期望指名拒绝且
// 写入口零调用——被拒的登记到达写入口，环境事务就会带着半份检查进库。
func TestCatalogRegistrationRefusesIncompleteRowsBySlot(t *testing.T) {
	tenant := func(t *testing.T) domain.TenantID { return catalogTenant(t) }

	cases := []struct {
		name string
		call registerCall
		want application.CatalogRefusalReason
	}{
		{"节点缺租户", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			return s.RegisterNodeVersion(t.Context(), application.RegisterNodeVersionCommand{Node: validNode()})
		}, application.CatalogTenantMissing},
		{"节点缺身份码", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validNode()
			row.Code = "  "
			return s.RegisterNodeVersion(t.Context(), application.RegisterNodeVersionCommand{TenantID: tenant(t), Node: row})
		}, application.CatalogIdentityMissing},
		{"节点缺版本号", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validNode()
			row.Version = 0
			return s.RegisterNodeVersion(t.Context(), application.RegisterNodeVersionCommand{TenantID: tenant(t), Node: row})
		}, application.CatalogVersionMissing},
		{"节点缺业务时区", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validNode()
			row.BusinessTimezone = ""
			return s.RegisterNodeVersion(t.Context(), application.RegisterNodeVersionCommand{TenantID: tenant(t), Node: row})
		}, application.CatalogTimezoneMissing},
		{"节点缺生效时间", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validNode()
			row.EffectiveFrom = time.Time{}
			return s.RegisterNodeVersion(t.Context(), application.RegisterNodeVersionCommand{TenantID: tenant(t), Node: row})
		}, application.CatalogEffectiveTimeMissing},
		{"节点区间倒序", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validNode()
			row.EffectiveTo, row.HasEffectiveTo = row.EffectiveFrom, true
			return s.RegisterNodeVersion(t.Context(), application.RegisterNodeVersionCommand{TenantID: tenant(t), Node: row})
		}, application.CatalogEffectiveRangeReversed},

		{"连接缺端点", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validConnection()
			row.ToNode = ""
			return s.RegisterConnectionVersion(t.Context(), application.RegisterConnectionVersionCommand{TenantID: tenant(t), Connection: row})
		}, application.CatalogEndpointMissing},
		{"连接两端相同", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validConnection()
			row.ToNode = row.FromNode
			return s.RegisterConnectionVersion(t.Context(), application.RegisterConnectionVersionCommand{TenantID: tenant(t), Connection: row})
		}, application.CatalogEndpointsNotDistinct},
		{"连接缺业务时区", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validConnection()
			row.BusinessTimezone = " "
			return s.RegisterConnectionVersion(t.Context(), application.RegisterConnectionVersionCommand{TenantID: tenant(t), Connection: row})
		}, application.CatalogTimezoneMissing},
		// AT-NR-094：带 `+` 的代码换的是代码，不是补身份。
		{"连接代码带窗口依据分隔符", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validConnection()
			row.Code = "SYN-CONN-A+B"
			return s.RegisterConnectionVersion(t.Context(), application.RegisterConnectionVersionCommand{TenantID: tenant(t), Connection: row})
		}, application.CatalogConnectionCodeCarriesBasisSeparator},

		{"线路零段", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validLine()
			row.Segments = nil
			return s.RegisterLineVersion(t.Context(), application.RegisterLineVersionCommand{TenantID: tenant(t), Line: row})
		}, application.CatalogSegmentsMissing},
		{"线路段链带空身份", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validLine()
			row.Segments = []string{"SYN-CONN-A-B", "  "}
			return s.RegisterLineVersion(t.Context(), application.RegisterLineVersionCommand{TenantID: tenant(t), Line: row})
		}, application.CatalogSegmentBlank},
		{"线路缺适用范围", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validLine()
			row.ApplicableScopes = nil
			return s.RegisterLineVersion(t.Context(), application.RegisterLineVersionCommand{TenantID: tenant(t), Line: row})
		}, application.CatalogApplicableScopeMissing},
		{"线路适用范围带空项", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validLine()
			row.ApplicableScopes = []string{"NETWORK_SERVICE", " "}
			return s.RegisterLineVersion(t.Context(), application.RegisterLineVersionCommand{TenantID: tenant(t), Line: row})
		}, application.CatalogApplicableScopeMissing},
		{"线路适用范围同一项登两次", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validLine()
			row.ApplicableScopes = []string{"SYN-PRODUCT-EXPRESS", "SYN-PRODUCT-EXPRESS"}
			return s.RegisterLineVersion(t.Context(), application.RegisterLineVersionCommand{TenantID: tenant(t), Line: row})
		}, application.CatalogApplicableScopeDuplicated},
		// 段链之后还有一格给交付段（段号等于段链长度），再往后才是越界。
		{"线路成本依据段号越出段链与交付段", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			return s.RegisterLineVersion(t.Context(), application.RegisterLineVersionCommand{TenantID: tenant(t), Line: validLine(),
				CostBases: []ports.LineSegmentCostBasis{{SegmentIndex: 2, Kind: ports.SupplierBuyPlanBasis, Reference: "SYN-PLAN-1/v1"}}})
		}, application.CatalogCostBasisMalformed},
		{"线路既给段链又指名唯一节点", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validLine()
			row.SoleNode = "SYN-NODE-A"
			return s.RegisterLineVersion(t.Context(), application.RegisterLineVersionCommand{TenantID: tenant(t), Line: row})
		}, application.CatalogSoleNodeWithSegments},
		{"单节点线路的节点空白等于零段", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validLine()
			row.Segments, row.SoleNode = nil, "  "
			return s.RegisterLineVersion(t.Context(), application.RegisterLineVersionCommand{TenantID: tenant(t), Line: row})
		}, application.CatalogSegmentsMissing},
		{"线路成本依据段号为负", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			return s.RegisterLineVersion(t.Context(), application.RegisterLineVersionCommand{TenantID: tenant(t), Line: validLine(),
				CostBases: []ports.LineSegmentCostBasis{{SegmentIndex: -1, Kind: ports.SupplierBuyPlanBasis, Reference: "SYN-PLAN-1/v1"}}})
		}, application.CatalogCostBasisMalformed},
		{"线路同一段登两条成本依据", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			return s.RegisterLineVersion(t.Context(), application.RegisterLineVersionCommand{TenantID: tenant(t), Line: validLine(),
				CostBases: []ports.LineSegmentCostBasis{
					{SegmentIndex: 0, Kind: ports.SupplierBuyPlanBasis, Reference: "SYN-PLAN-1/v1"},
					{SegmentIndex: 0, Kind: ports.InternalPolicyBasis, Reference: "SYN-POLICY-1/v1"},
				}})
		}, application.CatalogCostBasisMalformed},
		{"线路成本依据种类不在封闭两类", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			return s.RegisterLineVersion(t.Context(), application.RegisterLineVersionCommand{TenantID: tenant(t), Line: validLine(),
				CostBases: []ports.LineSegmentCostBasis{{SegmentIndex: 0, Kind: ports.LineCostBasisKindInvalid, Reference: "SYN-PLAN-1/v1"}}})
		}, application.CatalogCostBasisMalformed},
		{"线路成本依据引用空白", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			return s.RegisterLineVersion(t.Context(), application.RegisterLineVersionCommand{TenantID: tenant(t), Line: validLine(),
				CostBases: []ports.LineSegmentCostBasis{{SegmentIndex: 0, Kind: ports.SupplierBuyPlanBasis, Reference: "  "}}})
		}, application.CatalogCostBasisMalformed},

		{"区域缺身份码", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validArea()
			row.Code = ""
			return s.RegisterServiceAreaVersion(t.Context(), application.RegisterServiceAreaVersionCommand{TenantID: tenant(t), Area: row})
		}, application.CatalogIdentityMissing},

		{"日历适用对象类别不在封闭三类", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validCalendar()
			row.TargetKind = ports.CatalogTargetKindInvalid
			return s.RegisterServiceCalendarVersion(t.Context(), application.RegisterServiceCalendarVersionCommand{TenantID: tenant(t), Calendar: row})
		}, application.CatalogTargetKindUnknown},
		{"日历缺对象身份", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validCalendar()
			row.TargetCode = ""
			return s.RegisterServiceCalendarVersion(t.Context(), application.RegisterServiceCalendarVersionCommand{TenantID: tenant(t), Calendar: row})
		}, application.CatalogIdentityMissing},
		{"日历截单越出当日分钟", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validCalendar()
			row.CutoffLocalMinute = minutes(1440)
			return s.RegisterServiceCalendarVersion(t.Context(), application.RegisterServiceCalendarVersionCommand{TenantID: tenant(t), Calendar: row})
		}, application.CatalogCalendarContentOutOfRange},
		{"日历截单为负", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validCalendar()
			row.CutoffLocalMinute = minutes(-1)
			return s.RegisterServiceCalendarVersion(t.Context(), application.RegisterServiceCalendarVersionCommand{TenantID: tenant(t), Calendar: row})
		}, application.CatalogCalendarContentOutOfRange},
		{"日历处理时长为负", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validCalendar()
			row.ProcessingMinutes = minutes(-1)
			return s.RegisterServiceCalendarVersion(t.Context(), application.RegisterServiceCalendarVersionCommand{TenantID: tenant(t), Calendar: row})
		}, application.CatalogCalendarContentOutOfRange},
		{"日历衔接缓冲为负", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validCalendar()
			row.TargetKind, row.TargetCode = ports.TargetConnection, "SYN-CONN-A-B"
			row.ProcessingMinutes = nil
			row.BufferMinutes = minutes(-1)
			return s.RegisterServiceCalendarVersion(t.Context(), application.RegisterServiceCalendarVersionCommand{TenantID: tenant(t), Calendar: row})
		}, application.CatalogCalendarContentOutOfRange},
		// 日历的格按适用对象分：排路线只读对得上对象的那几格，放错的格照收就成了一段悄悄缺席的时长。
		{"网点日历登了运输时长", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validCalendar()
			row.BufferMinutes = minutes(60)
			return s.RegisterServiceCalendarVersion(t.Context(), application.RegisterServiceCalendarVersionCommand{TenantID: tenant(t), Calendar: row})
		}, application.CatalogCalendarFieldNotForTarget},
		{"网点日历没登处理时长", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validCalendar()
			row.ProcessingMinutes = nil
			row.CutoffLocalMinute = minutes(1080)
			return s.RegisterServiceCalendarVersion(t.Context(), application.RegisterServiceCalendarVersionCommand{TenantID: tenant(t), Calendar: row})
		}, application.CatalogCalendarRequiredFieldMissing},
		{"连接日历把运输时长登成了派送时长", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validCalendar()
			row.TargetKind, row.TargetCode = ports.TargetConnection, "SYN-CONN-A-B"
			row.ProcessingMinutes = nil
			row.DeliveryMinutes = minutes(1440)
			return s.RegisterServiceCalendarVersion(t.Context(), application.RegisterServiceCalendarVersionCommand{TenantID: tenant(t), Calendar: row})
		}, application.CatalogCalendarFieldNotForTarget},
		{"连接日历没登运输时长", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validCalendar()
			row.TargetKind, row.TargetCode = ports.TargetConnection, "SYN-CONN-A-B"
			row.ProcessingMinutes = nil
			return s.RegisterServiceCalendarVersion(t.Context(), application.RegisterServiceCalendarVersionCommand{TenantID: tenant(t), Calendar: row})
		}, application.CatalogCalendarRequiredFieldMissing},
		{"线路不登日历", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validCalendar()
			row.TargetKind, row.TargetCode = ports.TargetLine, "SYN-LINE-A-C"
			return s.RegisterServiceCalendarVersion(t.Context(), application.RegisterServiceCalendarVersionCommand{TenantID: tenant(t), Calendar: row})
		}, application.CatalogCalendarTargetNotTimed},
		// AT-NR-063：派送时长与截单、处理时长、衔接缓冲同一受理门。
		{"日历派送时长为负", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validCalendar()
			row.DeliveryMinutes = minutes(-1)
			return s.RegisterServiceCalendarVersion(t.Context(), application.RegisterServiceCalendarVersionCommand{TenantID: tenant(t), Calendar: row})
		}, application.CatalogCalendarContentOutOfRange},
		// 派送出车时刻与截单同一写法：当日分钟，越出当日或为负都拒。
		{"日历派送出车时刻越出当日分钟", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validCalendar()
			row.DeliveryDepartureLocalMinute = minutes(1440)
			return s.RegisterServiceCalendarVersion(t.Context(), application.RegisterServiceCalendarVersionCommand{TenantID: tenant(t), Calendar: row})
		}, application.CatalogCalendarContentOutOfRange},
		{"日历派送出车时刻为负", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validCalendar()
			row.DeliveryDepartureLocalMinute = minutes(-1)
			return s.RegisterServiceCalendarVersion(t.Context(), application.RegisterServiceCalendarVersionCommand{TenantID: tenant(t), Calendar: row})
		}, application.CatalogCalendarContentOutOfRange},

		{"策略缺适用范围", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validStrategy()
			row.ApplicableScopes = []string{"  "}
			return s.RegisterRouteStrategyVersion(t.Context(), application.RegisterRouteStrategyVersionCommand{TenantID: tenant(t), Strategy: row})
		}, application.CatalogApplicableScopeMissing},
		{"策略适用范围同一项登两次", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validStrategy()
			row.ApplicableScopes = []string{"NETWORK_SERVICE", "NETWORK_SERVICE"}
			return s.RegisterRouteStrategyVersion(t.Context(), application.RegisterRouteStrategyVersionCommand{TenantID: tenant(t), Strategy: row})
		}, application.CatalogApplicableScopeDuplicated},
		{"策略排序形态不在族内", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validStrategy()
			row.RankingForm = domain.RankingForm(99)
			return s.RegisterRouteStrategyVersion(t.Context(), application.RegisterRouteStrategyVersionCommand{TenantID: tenant(t), Strategy: row})
		}, application.CatalogRankingFormUnknown},

		{"调整种类不在封闭四格", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validAdjustment()
			row.Kind = ports.AvailabilityAdjustmentKindInvalid
			return s.RegisterAvailabilityAdjustment(t.Context(), application.RegisterAvailabilityAdjustmentCommand{TenantID: tenant(t), Adjustment: row})
		}, application.CatalogAdjustmentKindUnknown},
		{"调整缺来源", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validAdjustment()
			row.Source = ""
			return s.RegisterAvailabilityAdjustment(t.Context(), application.RegisterAvailabilityAdjustmentCommand{TenantID: tenant(t), Adjustment: row})
		}, application.CatalogSourceMissing},
		{"调整缺生效时刻", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validAdjustment()
			row.EffectiveAt = time.Time{}
			return s.RegisterAvailabilityAdjustment(t.Context(), application.RegisterAvailabilityAdjustmentCommand{TenantID: tenant(t), Adjustment: row})
		}, application.CatalogEffectiveTimeMissing},
		{"调整解除不晚于生效", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			row := validAdjustment()
			row.LiftedAt, row.HasLiftedAt = row.EffectiveAt, true
			return s.RegisterAvailabilityAdjustment(t.Context(), application.RegisterAvailabilityAdjustmentCommand{TenantID: tenant(t), Adjustment: row})
		}, application.CatalogEffectiveRangeReversed},
	}

	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			double := &catalogRegistryDouble{}
			result, err := test.call(t, newCatalogRegistration(t, double))
			if err != nil {
				t.Fatalf("受理门拒绝是业务答案不是错误，实得：%v", err)
			}
			if result.Outcome() != application.CatalogRegistrationRefused {
				t.Fatalf("outcome = %s，想要 REFUSED", result.Outcome())
			}
			if result.RefusalReason() != test.want {
				t.Fatalf("refusal = %s，想要 %s", result.RefusalReason(), test.want)
			}
			if double.calls != 0 {
				t.Fatal("被拒的登记到达了写入口")
			}
		})
	}
}

// Covers: 齐备登记的透传——七族各自过门后原样到达写入口（租户与整行逐字段同），
// 结果为`已登记`且不带拒绝理由。补历史（已闭区间）是正当用法，节点样例带闭区间证它
// 过得了门。
func TestCatalogRegistrationPassesCompleteRowsThroughUntouched(t *testing.T) {
	double := &catalogRegistryDouble{}
	service := newCatalogRegistration(t, double)
	tenant := catalogTenant(t)
	ctx := t.Context()

	closedNode := validNode()
	closedNode.EffectiveTo, closedNode.HasEffectiveTo = catalogEffective.Add(24*time.Hour), true

	checks := []struct {
		name string
		run  func() (application.RegisterCatalogResult, error)
		got  func() any
		want any
	}{
		{"节点（补历史闭区间）", func() (application.RegisterCatalogResult, error) {
			return service.RegisterNodeVersion(ctx, application.RegisterNodeVersionCommand{TenantID: tenant, Node: closedNode})
		}, func() any { return double.node }, closedNode},
		{"连接", func() (application.RegisterCatalogResult, error) {
			return service.RegisterConnectionVersion(ctx, application.RegisterConnectionVersionCommand{TenantID: tenant, Connection: validConnection()})
		}, func() any { return double.connection }, validConnection()},
		{"线路", func() (application.RegisterCatalogResult, error) {
			return service.RegisterLineVersion(ctx, application.RegisterLineVersionCommand{TenantID: tenant, Line: validLine()})
		}, func() any { return double.line }, validLine()},
		{"服务区域", func() (application.RegisterCatalogResult, error) {
			return service.RegisterServiceAreaVersion(ctx, application.RegisterServiceAreaVersionCommand{TenantID: tenant, Area: validArea()})
		}, func() any { return double.area }, validArea()},
		{"服务日历", func() (application.RegisterCatalogResult, error) {
			return service.RegisterServiceCalendarVersion(ctx, application.RegisterServiceCalendarVersionCommand{TenantID: tenant, Calendar: validCalendar()})
		}, func() any { return double.calendar }, validCalendar()},
		{"路由策略", func() (application.RegisterCatalogResult, error) {
			return service.RegisterRouteStrategyVersion(ctx, application.RegisterRouteStrategyVersionCommand{TenantID: tenant, Strategy: validStrategy()})
		}, func() any { return double.strategy }, validStrategy()},
		{"可用性调整", func() (application.RegisterCatalogResult, error) {
			return service.RegisterAvailabilityAdjustment(ctx, application.RegisterAvailabilityAdjustmentCommand{TenantID: tenant, Adjustment: validAdjustment()})
		}, func() any { return double.adjustment }, validAdjustment()},
	}

	for _, check := range checks {
		result, err := check.run()
		if err != nil {
			t.Fatalf("%s：%v", check.name, err)
		}
		if result.Outcome() != application.CatalogRegistered ||
			result.RefusalReason() != application.CatalogRefusalReasonNone {
			t.Fatalf("%s：outcome=%s refusal=%s，想要 REGISTERED 且无拒绝理由",
				check.name, result.Outcome(), result.RefusalReason())
		}
		if !reflect.DeepEqual(check.got(), check.want) {
			t.Fatalf("%s：写入口收到 %+v，想要原样 %+v", check.name, check.got(), check.want)
		}
		if double.lastTenant != tenant {
			t.Fatalf("%s：租户没有原样到达写入口", check.name)
		}
	}
	if double.calls != len(checks) {
		t.Fatalf("写入口应被调 %d 次，实得 %d", len(checks), double.calls)
	}
}

// Covers: 写入口错误上抛不折格——依赖故障时登记与否未知，没有一个如实的业务格可记，
// 交回错误由进程级入口译成`未决`。
func TestCatalogRegistrationSurfacesRegistryErrors(t *testing.T) {
	boom := errors.New("catalog store is down")
	double := &catalogRegistryDouble{err: boom}
	service := newCatalogRegistration(t, double)

	result, err := service.RegisterNodeVersion(t.Context(),
		application.RegisterNodeVersionCommand{TenantID: catalogTenant(t), Node: validNode()})
	if !errors.Is(err, boom) {
		t.Fatalf("写入口的错误没有原样上抛：%v", err)
	}
	if result.Outcome() != application.RegisterCatalogOutcomeInvalid {
		t.Fatalf("错误路上不得携带业务结果，实得 %s", result.Outcome())
	}
}

// Covers: 构造门——没有写入口的登记用例什么也登不了，nil 依赖在构造期拒绝。
func TestCatalogRegistrationRequiresARegistry(t *testing.T) {
	if _, err := application.NewNetworkCatalogRegistration(nil); err == nil {
		t.Fatal("nil 写入口应在构造期被拒")
	}
}

func minutes(value int) *int { return &value }

// Covers: AT-NR-111（应用半边）——受理门不看名称：带名称的节点行原样到写入口，名称一格不改；没登名称的行照旧登记，
// 不补默认名称、也不因缺名称被拒。
func TestCatalogRegistrationCarriesTheNodeDisplayNameUntouched(t *testing.T) {
	double := &catalogRegistryDouble{}
	service := newCatalogRegistration(t, double)
	tenant := catalogTenant(t)

	named := validNode()
	named.DisplayName = value(t, domain.NewNodeDisplayName, "上海枢纽")
	result, err := service.RegisterNodeVersion(t.Context(), application.RegisterNodeVersionCommand{TenantID: tenant, Node: named})
	if err != nil || result.Outcome() != application.CatalogRegistered || double.node != named {
		t.Fatalf("带名称：outcome=%v err=%v 到达写入口 %+v", result.Outcome(), err, double.node)
	}

	unnamed := validNode()
	result, err = service.RegisterNodeVersion(t.Context(), application.RegisterNodeVersionCommand{TenantID: tenant, Node: unnamed})
	if err != nil || result.Outcome() != application.CatalogRegistered || double.node.DisplayName.Registered() {
		t.Fatalf("不带名称：outcome=%v err=%v 到达写入口 %+v", result.Outcome(), err, double.node)
	}
}

// Covers: 登记依据与日历三格是这一版的内容，过门后一字不改地到达写入口；日历登了 0 就是 0，不与没登混成一格
// （ADR-0175 决定一）。
func TestCatalogRegistrationCarriesBasisAndCalendarContentUntouched(t *testing.T) {
	double := &catalogRegistryDouble{}
	service := newCatalogRegistration(t, double)
	tenant := catalogTenant(t)
	ctx := t.Context()
	basis := value(t, domain.NewCatalogBasisReference, "SYN-NET-OPS/CHANGE-0001")

	node := validNode()
	node.Basis = basis
	connection := validConnection()
	connection.Basis = basis
	line := validLine()
	line.Basis = basis
	area := validArea()
	area.Basis = basis
	calendar := validCalendar()
	calendar.Basis = basis
	calendar.CutoffLocalMinute, calendar.ProcessingMinutes = minutes(1080), minutes(0)
	calendar.DeliveryMinutes, calendar.DeliveryDepartureLocalMinute = minutes(540), minutes(540)
	strategy := validStrategy()
	strategy.Basis = basis

	runs := []struct {
		name string
		run  func() (application.RegisterCatalogResult, error)
		got  func() any
		want any
	}{
		{"节点", func() (application.RegisterCatalogResult, error) {
			return service.RegisterNodeVersion(ctx, application.RegisterNodeVersionCommand{TenantID: tenant, Node: node})
		}, func() any { return double.node }, node},
		{"连接", func() (application.RegisterCatalogResult, error) {
			return service.RegisterConnectionVersion(ctx, application.RegisterConnectionVersionCommand{TenantID: tenant, Connection: connection})
		}, func() any { return double.connection }, connection},
		{"线路", func() (application.RegisterCatalogResult, error) {
			return service.RegisterLineVersion(ctx, application.RegisterLineVersionCommand{TenantID: tenant, Line: line})
		}, func() any { return double.line }, line},
		{"服务区域", func() (application.RegisterCatalogResult, error) {
			return service.RegisterServiceAreaVersion(ctx, application.RegisterServiceAreaVersionCommand{TenantID: tenant, Area: area})
		}, func() any { return double.area }, area},
		{"服务日历", func() (application.RegisterCatalogResult, error) {
			return service.RegisterServiceCalendarVersion(ctx, application.RegisterServiceCalendarVersionCommand{TenantID: tenant, Calendar: calendar})
		}, func() any { return double.calendar }, calendar},
		{"路由策略", func() (application.RegisterCatalogResult, error) {
			return service.RegisterRouteStrategyVersion(ctx, application.RegisterRouteStrategyVersionCommand{TenantID: tenant, Strategy: strategy})
		}, func() any { return double.strategy }, strategy},
	}
	for _, run := range runs {
		result, err := run.run()
		if err != nil || result.Outcome() != application.CatalogRegistered {
			t.Fatalf("%s：outcome=%s refusal=%s err=%v", run.name, result.Outcome(), result.RefusalReason(), err)
		}
		if !reflect.DeepEqual(run.got(), run.want) {
			t.Fatalf("%s：写入口收到 %+v，想要原样 %+v", run.name, run.got(), run.want)
		}
	}
}

// Covers: 线路版本的逐段成本依据随版本行一起登（票 routing-first-cut/10 的写入口，本票接上登记用例）：版本行先落、
// 依据行跟在后面，同一环境事务；依据原样到达，段没挂依据就不补。
func TestALineVersionRegistersItsCostBasesAfterTheVersionRow(t *testing.T) {
	double := &catalogRegistryDouble{}
	service := newCatalogRegistration(t, double)
	tenant := catalogTenant(t)
	line := validLine()
	line.Segments = []string{"SYN-CONN-A-B", "SYN-CONN-B-C", "SYN-CONN-C-D"}
	bases := []ports.LineSegmentCostBasis{
		{SegmentIndex: 0, Kind: ports.SupplierBuyPlanBasis, Reference: "SYN-PLAN-COST-1/v1"},
		{SegmentIndex: 2, Kind: ports.InternalPolicyBasis, Reference: "SYN-POLICY-1/v1"},
	}

	result, err := service.RegisterLineVersion(t.Context(),
		application.RegisterLineVersionCommand{TenantID: tenant, Line: line, CostBases: bases})
	if err != nil || result.Outcome() != application.CatalogRegistered {
		t.Fatalf("outcome=%s refusal=%s err=%v", result.Outcome(), result.RefusalReason(), err)
	}
	if !reflect.DeepEqual(double.order, []string{"line", "line-cost-bases"}) {
		t.Fatalf("写入口调用次序 = %v，想要先版本行后依据行", double.order)
	}
	if double.costBasesLine != line.Code || double.costBasesVersion != line.Version || !reflect.DeepEqual(double.costBases, bases) {
		t.Fatalf("依据行 = %s@%d %+v，想要 %s@%d %+v",
			double.costBasesLine, double.costBasesVersion, double.costBases, line.Code, line.Version, bases)
	}
}

// Covers: 单节点线路——只指名一个节点、不带连接的线路版本原样登进去；交付段的成本依据挂在段号等于段链长度的那一格
// （单节点线路即段号 0），带段链的线路同样多这一格。只做尾程的租户用一个派送站就能开网。
func TestASoleNodeLineRegistersWithADeliveryLegCostBasis(t *testing.T) {
	double := &catalogRegistryDouble{}
	service := newCatalogRegistration(t, double)
	tenant := catalogTenant(t)
	line := validLine()
	// 带首尾空白的节点身份按去空白后的落库：候选生成拿它逐字对节点与区域角色。
	line.Segments, line.SoleNode = nil, " SYN-NODE-LM "
	bases := []ports.LineSegmentCostBasis{{SegmentIndex: 0, Kind: ports.SupplierBuyPlanBasis, Reference: "SYN-PLAN-LM/v1"}}

	result, err := service.RegisterLineVersion(t.Context(),
		application.RegisterLineVersionCommand{TenantID: tenant, Line: line, CostBases: bases})
	if err != nil || result.Outcome() != application.CatalogRegistered {
		t.Fatalf("outcome=%s refusal=%s err=%v", result.Outcome(), result.RefusalReason(), err)
	}
	if double.line.SoleNode != "SYN-NODE-LM" || len(double.line.Segments) != 0 || !reflect.DeepEqual(double.costBases, bases) {
		t.Fatalf("写入口收到 line=%+v bases=%+v", double.line, double.costBases)
	}

	withSegments := validLine()
	withSegments.Segments = []string{"SYN-CONN-A-B", "SYN-CONN-B-C"}
	result, err = service.RegisterLineVersion(t.Context(), application.RegisterLineVersionCommand{TenantID: tenant, Line: withSegments,
		CostBases: []ports.LineSegmentCostBasis{{SegmentIndex: 2, Kind: ports.InternalPolicyBasis, Reference: "SYN-POLICY-LM/v1"}}})
	if err != nil || result.Outcome() != application.CatalogRegistered {
		t.Fatalf("两段线路挂交付段依据 outcome=%s refusal=%s err=%v", result.Outcome(), result.RefusalReason(), err)
	}
}

// Covers: 依据行的写入口出错照样上抛不折格——版本行已在同一事务里，进程级入口回滚整笔。
func TestALineCostBasesRegistryErrorSurfaces(t *testing.T) {
	boom := errors.New("line cost basis store is down")
	double := &catalogRegistryDouble{costBasesErr: boom}
	service := newCatalogRegistration(t, double)

	_, err := service.RegisterLineVersion(t.Context(), application.RegisterLineVersionCommand{
		TenantID: catalogTenant(t), Line: validLine(),
		CostBases: []ports.LineSegmentCostBasis{{SegmentIndex: 0, Kind: ports.SupplierBuyPlanBasis, Reference: "SYN-PLAN-1/v1"}},
	})
	if !errors.Is(err, boom) {
		t.Fatalf("写入口的错误没有原样上抛：%v", err)
	}
}

// Covers: ADR-0189 决定二的登记门——段计价区域守形状（没给段、段号为负、同段两次、区域或依据空白各拒），写入口说
// 「段没挂依据」时译成那一格拒因，其余错误原样上抛；合规的一笔原样交给写入口。
func TestLegPricingZonesRegisterOnlyWellFormedRowsOnCostBasedSegments(t *testing.T) {
	tenant := catalogTenant(t)
	valid := []ports.LegPricingZone{{SegmentIndex: 0, Zone: "Z1", Basis: "SYN-ZONE-BASIS-1"}, {SegmentIndex: 2, Zone: "Z3", Basis: "SYN-ZONE-BASIS-1"}}
	command := func(zones []ports.LegPricingZone) application.RegisterLegPricingZonesCommand {
		return application.RegisterLegPricingZonesCommand{TenantID: tenant, LineCode: "SYN-LINE-1", LineVersion: 1, Zones: zones}
	}

	double := &catalogRegistryDouble{}
	result, err := newCatalogRegistration(t, double).RegisterLegPricingZones(t.Context(), command(valid))
	if err != nil || result.Outcome() != application.CatalogRegistered {
		t.Fatalf("outcome=%s refusal=%s err=%v", result.Outcome(), result.RefusalReason(), err)
	}
	if double.zonesLine != "SYN-LINE-1" || double.zonesVersion != 1 || !reflect.DeepEqual(double.zones, valid) {
		t.Fatalf("交给写入口的 = %s@%d %+v", double.zonesLine, double.zonesVersion, double.zones)
	}

	malformed := map[string][]ports.LegPricingZone{
		"没给一段":    nil,
		"段号为负":    {{SegmentIndex: -1, Zone: "Z1", Basis: "b"}},
		"同段两次":    {{SegmentIndex: 0, Zone: "Z1", Basis: "b"}, {SegmentIndex: 0, Zone: "Z2", Basis: "b"}},
		"区域空白":    {{SegmentIndex: 0, Zone: " ", Basis: "b"}},
		"区域带首尾空白": {{SegmentIndex: 0, Zone: "Z1 ", Basis: "b"}},
		"依据空白":    {{SegmentIndex: 0, Zone: "Z1", Basis: ""}},
	}
	for name, zones := range malformed {
		double := &catalogRegistryDouble{}
		result, err := newCatalogRegistration(t, double).RegisterLegPricingZones(t.Context(), command(zones))
		if err != nil || result.RefusalReason() != application.CatalogLegZoneMalformed || double.calls != 0 {
			t.Errorf("%s: refusal=%s err=%v calls=%d", name, result.RefusalReason(), err, double.calls)
		}
	}

	unbased := &catalogRegistryDouble{zonesErr: fmt.Errorf("segment 2: %w", ports.ErrLegPricingZoneWithoutCostBasis)}
	result, err = newCatalogRegistration(t, unbased).RegisterLegPricingZones(t.Context(), command(valid))
	if err != nil || result.RefusalReason() != application.CatalogLegZoneWithoutCostBasis {
		t.Fatalf("没挂依据：refusal=%s err=%v", result.RefusalReason(), err)
	}

	taken := &catalogRegistryDouble{zonesErr: fmt.Errorf("segment 0: %w", ports.ErrLegPricingZoneAlreadyRegistered)}
	result, err = newCatalogRegistration(t, taken).RegisterLegPricingZones(t.Context(), command(valid))
	if err != nil || result.RefusalReason() != application.CatalogLegZoneAlreadyRegistered {
		t.Fatalf("已登过：refusal=%s err=%v", result.RefusalReason(), err)
	}

	boom := errors.New("leg pricing zone store is down")
	_, err = newCatalogRegistration(t, &catalogRegistryDouble{zonesErr: boom}).RegisterLegPricingZones(t.Context(), command(valid))
	if !errors.Is(err, boom) {
		t.Fatalf("写入口的错误没有原样上抛：%v", err)
	}
}
