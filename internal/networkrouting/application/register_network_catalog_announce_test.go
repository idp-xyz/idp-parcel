package application_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/networkrouting/application"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// registeredHandoffDouble 记下登记用例交出的每一封「网络定义已登记」；err 在场时照它答，看失败是否随登记上抛。
type registeredHandoffDouble struct {
	intents []ports.NetworkDefinitionRegisteredIntent
	err     error
}

func (double *registeredHandoffDouble) HandOffNetworkDefinitionRegistered(
	_ context.Context,
	intent ports.NetworkDefinitionRegisteredIntent,
) error {
	if double.err != nil {
		return double.err
	}
	double.intents = append(double.intents, intent)
	return nil
}

// Covers: 稳定六族每登成一版交一封「网络定义已登记」，族词、身份与版本照那一版——可达性判断停在`网络定义未配置`的
// 委托等的就是它；服务日历没有自己的编码，身份取适用对象。临时可用性调整与段计价区域解不开那一停，不交。
func TestEachStableFamilyRegistrationAnnouncesItsVersion(t *testing.T) {
	cases := []struct {
		family   ports.NetworkDefinitionFamily
		identity string
		register registerCall
	}{
		{ports.NodeDefinitionFamily, "SYN-NODE-HUB", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			return s.RegisterNodeVersion(context.Background(), application.RegisterNodeVersionCommand{TenantID: catalogTenant(t), Node: validNode()})
		}},
		{ports.ConnectionDefinitionFamily, "SYN-CONN-A-B", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			return s.RegisterConnectionVersion(context.Background(), application.RegisterConnectionVersionCommand{TenantID: catalogTenant(t), Connection: validConnection()})
		}},
		{ports.LineDefinitionFamily, "SYN-LINE-EU", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			return s.RegisterLineVersion(context.Background(), application.RegisterLineVersionCommand{TenantID: catalogTenant(t), Line: validLine()})
		}},
		{ports.ServiceAreaDefinitionFamily, "SYN-AREA-DE", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			return s.RegisterServiceAreaVersion(context.Background(), application.RegisterServiceAreaVersionCommand{TenantID: catalogTenant(t), Area: validArea()})
		}},
		{ports.ServiceCalendarDefinitionFamily, "NODE/SYN-NODE-HUB", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			return s.RegisterServiceCalendarVersion(context.Background(), application.RegisterServiceCalendarVersionCommand{TenantID: catalogTenant(t), Calendar: validCalendar()})
		}},
		{ports.RouteStrategyDefinitionFamily, "SYN-STRATEGY-1", func(t *testing.T, s *application.NetworkCatalogRegistration) (application.RegisterCatalogResult, error) {
			return s.RegisterRouteStrategyVersion(context.Background(), application.RegisterRouteStrategyVersionCommand{TenantID: catalogTenant(t), Strategy: validStrategy()})
		}},
	}
	for _, tc := range cases {
		t.Run(tc.family.String(), func(t *testing.T) {
			handoff := &registeredHandoffDouble{}
			service := newCatalogRegistration(t, &catalogRegistryDouble{}).WithRegisteredHandoff(handoff)

			result, err := tc.register(t, service)
			if err != nil || result.Outcome() != application.CatalogRegistered {
				t.Fatalf("result = %v, err = %v, want REGISTERED", result.Outcome(), err)
			}
			if len(handoff.intents) != 1 {
				t.Fatalf("交了 %d 封, want 1", len(handoff.intents))
			}
			intent := handoff.intents[0]
			if intent.Family != tc.family || intent.Identity != tc.identity || intent.Version != 1 ||
				intent.Tenant.String() != "SYN-TENANT-1" {
				t.Fatalf("intent = %+v, want %s/%s@1 under SYN-TENANT-1", intent, tc.family, tc.identity)
			}
		})
	}

	t.Run("the temporary families stay quiet", func(t *testing.T) {
		handoff := &registeredHandoffDouble{}
		service := newCatalogRegistration(t, &catalogRegistryDouble{}).WithRegisteredHandoff(handoff)
		if _, err := service.RegisterAvailabilityAdjustment(context.Background(), application.RegisterAvailabilityAdjustmentCommand{
			TenantID: catalogTenant(t), Adjustment: validAdjustment(),
		}); err != nil {
			t.Fatalf("登调整：%v", err)
		}
		if len(handoff.intents) != 0 {
			t.Fatalf("可用性调整交了 %d 封", len(handoff.intents))
		}
	})
}

// Covers: 被拒的登记不交信——没写行就没有可报的登记；写行失败同样不交。
func TestARefusedOrFailedRegistrationAnnouncesNothing(t *testing.T) {
	handoff := &registeredHandoffDouble{}
	service := newCatalogRegistration(t, &catalogRegistryDouble{}).WithRegisteredHandoff(handoff)
	refused := validNode()
	refused.BusinessTimezone = ""
	result, err := service.RegisterNodeVersion(context.Background(), application.RegisterNodeVersionCommand{TenantID: catalogTenant(t), Node: refused})
	if err != nil || result.Outcome() != application.CatalogRegistrationRefused {
		t.Fatalf("result = %v, err = %v, want REFUSED", result.Outcome(), err)
	}

	failing := newCatalogRegistration(t, &catalogRegistryDouble{err: errors.New("库不可达")}).WithRegisteredHandoff(handoff)
	if _, err := failing.RegisterNodeVersion(context.Background(), application.RegisterNodeVersionCommand{TenantID: catalogTenant(t), Node: validNode()}); err == nil {
		t.Fatal("写行失败却没上抛")
	}
	if len(handoff.intents) != 0 {
		t.Fatalf("交了 %d 封, want 0", len(handoff.intents))
	}
}

// Covers: 交接失败随登记上抛——环境事务据此整笔回滚，不留一版没发信的登记。
func TestAFailedAnnouncementFailsTheRegistration(t *testing.T) {
	handoff := &registeredHandoffDouble{err: errors.New("outbox 写不进")}
	service := newCatalogRegistration(t, &catalogRegistryDouble{}).WithRegisteredHandoff(handoff)
	if _, err := service.RegisterRouteStrategyVersion(context.Background(), application.RegisterRouteStrategyVersionCommand{
		TenantID: catalogTenant(t), Strategy: validStrategy(),
	}); err == nil {
		t.Fatal("交接失败却交回了业务答案")
	}
}
