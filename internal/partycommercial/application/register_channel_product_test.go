package application_test

import (
	"context"
	"reflect"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// fakeChannelProducts 是渠道产品登记册的内存替身：同修订同内容重放、异内容冲突，LoadLatestChannelProduct 交回最高修订。
type fakeChannelProducts struct {
	rows map[string][]domain.ChannelProductRegistration
}

var _ ports.ChannelProductRegistry = (*fakeChannelProducts)(nil)

func (fake *fakeChannelProducts) SaveChannelProduct(
	_ context.Context,
	registration domain.ChannelProductRegistration,
) (ports.ChannelProductSaveOutcome, error) {
	key := registration.Channel().String()
	for _, existing := range fake.rows[key] {
		if existing.Revision() != registration.Revision() {
			continue
		}
		if reflect.DeepEqual(existing, registration) {
			return ports.ChannelProductAlreadyRegistered, nil
		}
		return ports.ChannelProductContentConflict, nil
	}
	fake.rows[key] = append(fake.rows[key], registration)
	return ports.ChannelProductSaved, nil
}

func (fake *fakeChannelProducts) LoadLatestChannelProduct(
	_ context.Context,
	_ domain.TenantID,
	channel domain.ChannelProductReference,
) (domain.ChannelProductRegistration, bool, error) {
	var latest domain.ChannelProductRegistration
	found := false
	for _, existing := range fake.rows[channel.String()] {
		if !found || existing.Revision() > latest.Revision() {
			latest, found = existing, true
		}
	}
	return latest, found, nil
}

// channelProductsWith 造一本登记册，所给渠道各有一笔 2026-01-01 起、不设止期的修订 1。
func channelProductsWith(t *testing.T, channels ...string) *fakeChannelProducts {
	t.Helper()
	fake := &fakeChannelProducts{rows: map[string][]domain.ChannelProductRegistration{}}
	for _, channel := range channels {
		registration, err := domain.NewChannelProductRegistration(
			value(t, domain.NewTenantID, "tenant-1"), value(t, domain.NewChannelProductReference, channel), 1,
			channelProductSpec(t, "provider-1", "", time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), time.Time{}),
		)
		if err != nil {
			t.Fatalf("channel product %s: %v", channel, err)
		}
		fake.rows[channel] = []domain.ChannelProductRegistration{registration}
	}
	return fake
}

func channelProductSpec(t *testing.T, provider, carrier string, startsAt, endsAt time.Time) domain.ChannelProductSpec {
	t.Helper()
	effective, err := domain.NewEffectiveInterval(startsAt, endsAt)
	if err != nil {
		t.Fatalf("new effective interval: %v", err)
	}
	spec := domain.ChannelProductSpec{
		Name:      value(t, domain.NewChannelProductName, "渠道一号"),
		Provider:  value(t, domain.NewPartyID, provider),
		Effective: effective,
		Basis:     value(t, domain.NewChannelProductBasisReference, "basis-cp-1"),
	}
	if carrier != "" {
		spec.Carrier = value(t, domain.NewPartyID, carrier)
	}
	return spec
}

// channelProductParties 是往来单位身份册的替身：只答登进来的那几家。
type channelProductParties map[string]domain.BusinessPartyRegistration

func (parties channelProductParties) LoadLatestBusinessParty(
	_ context.Context,
	_ domain.TenantID,
	party domain.PartyID,
) (domain.BusinessPartyRegistration, bool, error) {
	registration, found := parties[party.String()]
	return registration, found, nil
}

func partiesWith(t *testing.T, ids ...string) channelProductParties {
	t.Helper()
	parties := channelProductParties{}
	lifecycle, err := domain.NewIdentityLifecycle(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range ids {
		party, err := domain.NewBusinessParty(value(t, domain.NewTenantID, "tenant-1"), value(t, domain.NewPartyID, id), value(t, domain.NewPartyName, id))
		if err != nil {
			t.Fatal(err)
		}
		registration, err := domain.NewBusinessPartyRegistration(party, 1, value(t, domain.NewIdentityBasisReference, "basis-"+id), lifecycle)
		if err != nil {
			t.Fatal(err)
		}
		parties[id] = registration
	}
	return parties
}

// pcmHandler 造映射用例：测试里映射指到的那几个渠道都已在册，渠道产品门不挡它们。
func pcmHandler(
	t *testing.T,
	products ports.ServiceProductFormRegistry,
	mappings ports.ProductChannelMappingRegistry,
) *application.RegisterProductChannelHandler {
	t.Helper()
	return application.NewRegisterProductChannelHandler(
		products, mappings, channelProductsWith(t, "CH-01", "CH-02", "CH-03", "CH-99"), partiesWith(t),
	)
}

func channelProductCommand(t *testing.T, revision int, provider, carrier string) application.RegisterChannelProductCommand {
	t.Helper()
	return application.RegisterChannelProductCommand{
		Tenant:   value(t, domain.NewTenantID, "tenant-1"),
		Channel:  value(t, domain.NewChannelProductReference, "CH-NEW"),
		Revision: revision,
		Spec:     channelProductSpec(t, provider, carrier, time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), time.Time{}),
	}
}

// Covers: 渠道产品登记的写路与修订代数——首笔必须是 1、跳号拒绝、同修订同内容重放、同修订异内容冲突。
func TestChannelProductRevisionsStayContinuous(t *testing.T) {
	channels := channelProductsWith(t)
	handler := application.NewRegisterProductChannelHandler(
		&pcmPublicationsDouble{}, newFakeMappingRegistry(), channels, partiesWith(t, "aggregator-1", "carrier-1"),
	)
	ctx := context.Background()

	if result, _ := handler.RegisterChannelProduct(ctx, channelProductCommand(t, 2, "aggregator-1", "carrier-1")); result.Outcome() != application.ProductChannelNotAccepted {
		t.Fatalf("首笔修订 2：outcome = %s, want NOT_ACCEPTED", result.Outcome())
	}
	first := channelProductCommand(t, 1, "aggregator-1", "carrier-1")
	if result, err := handler.RegisterChannelProduct(ctx, first); err != nil || result.Outcome() != application.ProductChannelRegistered {
		t.Fatalf("首笔：outcome = %s（原因 %v）err = %v", result.Outcome(), result.Cause(), err)
	}
	if result, _ := handler.RegisterChannelProduct(ctx, first); result.Outcome() != application.ProductChannelAlreadyRegistered {
		t.Fatalf("重放：outcome = %s, want ALREADY_REGISTERED", result.Outcome())
	}
	if result, _ := handler.RegisterChannelProduct(ctx, channelProductCommand(t, 1, "aggregator-1", "")); result.Outcome() != application.ProductChannelContentConflict {
		t.Fatalf("同修订异内容：outcome = %s, want CONTENT_CONFLICT", result.Outcome())
	}
	if result, _ := handler.RegisterChannelProduct(ctx, channelProductCommand(t, 3, "aggregator-1", "")); result.Outcome() != application.ProductChannelNotAccepted {
		t.Fatalf("跳号：outcome = %s, want NOT_ACCEPTED", result.Outcome())
	}

	latest, found, _ := channels.LoadLatestChannelProduct(ctx, value(t, domain.NewTenantID, "tenant-1"), value(t, domain.NewChannelProductReference, "CH-NEW"))
	carrier, declared := latest.Carrier()
	if !found || latest.Provider().String() != "aggregator-1" || !declared || carrier.String() != "carrier-1" {
		t.Fatalf("册上那笔 = provider %s carrier %s(%v)", latest.Provider(), carrier, declared)
	}
}

// Covers: 渠道服务方与标称承运商要是在册、没停用的往来单位；原因点名是哪一方。
func TestChannelProductPartiesMustBeRegisteredAndActive(t *testing.T) {
	parties := partiesWith(t, "aggregator-1", "carrier-1")
	stopped, err := parties["carrier-1"].Deactivate(value(t, domain.NewIdentityBasisReference, "stop"), time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	parties["carrier-1"] = stopped
	handler := application.NewRegisterProductChannelHandler(&pcmPublicationsDouble{}, newFakeMappingRegistry(), channelProductsWith(t), parties)

	for _, tc := range []struct {
		name, provider, carrier, want string
	}{
		{"provider unknown", "nobody", "", "渠道服务方 nobody 不是在册的往来单位"},
		{"carrier deactivated", "aggregator-1", "carrier-1", "标称承运商 carrier-1 已停用"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result, err := handler.RegisterChannelProduct(context.Background(), channelProductCommand(t, 1, tc.provider, tc.carrier))
			if err != nil {
				t.Fatal(err)
			}
			if result.Outcome() != application.ProductChannelNotAccepted || !strings.Contains(result.Cause().Error(), tc.want) {
				t.Fatalf("outcome = %s（原因 %v）, want NOT_ACCEPTED 含 %q", result.Outcome(), result.Cause(), tc.want)
			}
		})
	}
}

// Covers: 映射的新修订要求所指渠道产品在册、且映射起点落在它的有效期里；已登的修订照旧重放，不因渠道产品后来才立册被挡。
func TestMappingNeedsRegisteredChannelProducts(t *testing.T) {
	products := &pcmPublicationsDouble{registry: pcmRegistryWith(t, pcmProductVersion(t, "product-1", "v1", "scope-a", "effective"))}
	mappings := newFakeMappingRegistry()
	channels := channelProductsWith(t, "CH-01")
	handler := application.NewRegisterProductChannelHandler(products, mappings, channels, partiesWith(t))
	ctx := context.Background()

	result, err := handler.RegisterMapping(ctx, pcmMappingCommand(t, 1, pcmConfiguredBinding(t, "CH-01", "CH-GHOST")))
	if err != nil {
		t.Fatal(err)
	}
	if result.Outcome() != application.ProductChannelNotAccepted || !strings.Contains(result.Cause().Error(), "渠道产品 CH-GHOST 未登记") {
		t.Fatalf("未登记的渠道：outcome = %s（原因 %v）", result.Outcome(), result.Cause())
	}

	late, err := domain.NewChannelProductRegistration(value(t, domain.NewTenantID, "tenant-1"), value(t, domain.NewChannelProductReference, "CH-LATE"), 1,
		channelProductSpec(t, "provider-1", "", time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC), time.Time{}))
	if err != nil {
		t.Fatal(err)
	}
	channels.rows["CH-LATE"] = []domain.ChannelProductRegistration{late}
	result, _ = handler.RegisterMapping(ctx, pcmMappingCommand(t, 1, pcmConfiguredBinding(t, "CH-LATE")))
	if result.Outcome() != application.ProductChannelNotAccepted || !strings.Contains(result.Cause().Error(), "不在有效期内") {
		t.Fatalf("映射起点早于渠道产品生效：outcome = %s（原因 %v）", result.Outcome(), result.Cause())
	}

	registered := pcmMappingCommand(t, 1, pcmConfiguredBinding(t, "CH-01"))
	if result, _ = handler.RegisterMapping(ctx, registered); result.Outcome() != application.ProductChannelRegistered {
		t.Fatalf("在册渠道：outcome = %s（原因 %v）", result.Outcome(), result.Cause())
	}
	delete(channels.rows, "CH-01")
	if result, _ = handler.RegisterMapping(ctx, registered); result.Outcome() != application.ProductChannelAlreadyRegistered {
		t.Fatalf("已登修订的重放：outcome = %s（原因 %v）, want ALREADY_REGISTERED", result.Outcome(), result.Cause())
	}

	unconfigured := pcmMappingCommand(t, 2, domain.UnconfiguredChannelBinding())
	if result, _ = handler.RegisterMapping(ctx, unconfigured); result.Outcome() != application.ProductChannelRegistered {
		t.Fatalf("显式未配置不指任何渠道：outcome = %s（原因 %v）", result.Outcome(), result.Cause())
	}
}

// Covers: 账号使用授权的登记同样要求所指渠道产品在册。
func TestChannelAccountUseNeedsARegisteredChannelProduct(t *testing.T) {
	registry := newChannelAccountUseRegistryStub()
	handler := application.NewRegisterChannelAccountUseHandler(registry, channelProductsWith(t))

	result, err := handler.Register(t.Context(), registerChannelUseCommand(t, "operator-1", 1))
	if err != nil {
		t.Fatal(err)
	}
	if result.Outcome() != application.ChannelAccountUseNotAccepted || !strings.Contains(result.Cause().Error(), "渠道产品 CH-SG-POST 未登记") {
		t.Fatalf("outcome = %s（原因 %v）, want NOT_ACCEPTED 点名渠道", result.Outcome(), result.Cause())
	}
	if len(registry.saved) != 0 {
		t.Fatal("渠道产品没登，授权仍落了册")
	}
}
