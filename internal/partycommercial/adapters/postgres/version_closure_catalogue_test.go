package postgres_test

import (
	"context"
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// closureCatalogueEcho 是各本目录行上与收尾有关的那几格，抹平行类型之后逐本同口径断言。
type closureCatalogueEcho struct {
	label     string
	status    string
	endsAt    time.Time
	hasEnd    bool
	cutAt     time.Time
	hasCut    bool
	retiredAt time.Time
	successor string
}

// Covers: `AT-PC-065` 在真库上的那一半——带版本的九本目录与供应商协议同口径回显收尾（ADR-0233 决定五）：按后继截止后旧版回显
// 截止点，截止点已过的状态为已到期、截止点还没到的照旧已生效；同起点退役后回显后继与退役时刻、状态为已退役；三种情形原区间都
// 不被覆盖，没收尾的后继不带收尾；status 筛出来的与行上显示的是同一格。以正文为行的四本另登正文，收尾仍只记在版本上。
func TestCommercialCataloguesEchoTheVersionClosure(t *testing.T) {
	books := map[domain.CommercialObjectKind]struct {
		pages *cataloguepage.Catalogue
		list  func(context.Context, *adapter.OperationsCatalogue, domain.TenantID, cataloguepage.Query) ([]closureCatalogueEcho, error)
		body  func(*testing.T, cutFixture, domain.CommercialVersion)
	}{
		domain.ServiceProductObject: {pages: ports.ServiceProductPages, list: func(ctx context.Context, c *adapter.OperationsCatalogue, tenant domain.TenantID, query cataloguepage.Query) ([]closureCatalogueEcho, error) {
			rows, err := rowsOf(c.ListServiceProducts(ctx, tenant, 20, query))
			echoes := make([]closureCatalogueEcho, 0, len(rows))
			for _, r := range rows {
				echoes = append(echoes, closureCatalogueEcho{r.ObjectID + "/" + r.VersionLabel, r.Status, r.EffectiveEndsAt, r.HasEffectiveEnd,
					r.SelectionEndsAt, r.HasSelectionCut, r.RetiredAt, r.Successor})
			}
			return echoes, err
		}},
		domain.CustomerContractObject: {pages: ports.CustomerContractPages, list: func(ctx context.Context, c *adapter.OperationsCatalogue, tenant domain.TenantID, query cataloguepage.Query) ([]closureCatalogueEcho, error) {
			rows, err := rowsOf(c.ListCustomerContracts(ctx, tenant, 20, query))
			echoes := make([]closureCatalogueEcho, 0, len(rows))
			for _, r := range rows {
				echoes = append(echoes, closureCatalogueEcho{r.ObjectID + "/" + r.VersionLabel, r.Status, r.EffectiveEndsAt, r.HasEffectiveEnd,
					r.SelectionEndsAt, r.HasSelectionCut, r.RetiredAt, r.Successor})
			}
			return echoes, err
		}},
		domain.AuthorizationRuleObject: {pages: ports.AuthorizationRulePages, list: func(ctx context.Context, c *adapter.OperationsCatalogue, tenant domain.TenantID, query cataloguepage.Query) ([]closureCatalogueEcho, error) {
			rows, err := rowsOf(c.ListAuthorizationRules(ctx, tenant, 20, query))
			echoes := make([]closureCatalogueEcho, 0, len(rows))
			for _, r := range rows {
				echoes = append(echoes, closureCatalogueEcho{r.ObjectID + "/" + r.VersionLabel, r.Status, r.EffectiveEndsAt, r.HasEffectiveEnd,
					r.SelectionEndsAt, r.HasSelectionCut, r.RetiredAt, r.Successor})
			}
			return echoes, err
		}},
		domain.PreAcceptanceFinancialControlPolicyObject: {pages: ports.PreAcceptanceFinancialControlPolicyPages, list: func(ctx context.Context, c *adapter.OperationsCatalogue, tenant domain.TenantID, query cataloguepage.Query) ([]closureCatalogueEcho, error) {
			rows, err := rowsOf(c.ListPreAcceptanceFinancialControlPolicies(ctx, tenant, 20, query))
			echoes := make([]closureCatalogueEcho, 0, len(rows))
			for _, r := range rows {
				echoes = append(echoes, closureCatalogueEcho{r.ObjectID + "/" + r.VersionLabel, r.Status, r.EffectiveEndsAt, r.HasEffectiveEnd,
					r.SelectionEndsAt, r.HasSelectionCut, r.RetiredAt, r.Successor})
			}
			return echoes, err
		}},
		domain.CustomerServiceRuleObject: {pages: ports.CustomerServiceRulePages, list: func(ctx context.Context, c *adapter.OperationsCatalogue, tenant domain.TenantID, query cataloguepage.Query) ([]closureCatalogueEcho, error) {
			rows, err := rowsOf(c.ListCustomerServiceRules(ctx, tenant, 20, query))
			echoes := make([]closureCatalogueEcho, 0, len(rows))
			for _, r := range rows {
				echoes = append(echoes, closureCatalogueEcho{r.ObjectID + "/" + r.VersionLabel, r.Status, r.EffectiveEndsAt, r.HasEffectiveEnd,
					r.SelectionEndsAt, r.HasSelectionCut, r.RetiredAt, r.Successor})
			}
			return echoes, err
		}},
		domain.AcceptanceRulePackageObject: {pages: ports.AcceptanceRulePackagePages, list: func(ctx context.Context, c *adapter.OperationsCatalogue, tenant domain.TenantID, query cataloguepage.Query) ([]closureCatalogueEcho, error) {
			rows, err := rowsOf(c.ListAcceptanceRulePackages(ctx, tenant, 20, query))
			echoes := make([]closureCatalogueEcho, 0, len(rows))
			for _, r := range rows {
				echoes = append(echoes, closureCatalogueEcho{r.ObjectID + "/" + r.VersionLabel, r.Status, r.EffectiveEndsAt, r.HasEffectiveEnd,
					r.SelectionEndsAt, r.HasSelectionCut, r.RetiredAt, r.Successor})
			}
			return echoes, err
		}, body: func(t *testing.T, fixture cutFixture, version domain.CommercialVersion) {
			saveRulePackageBodyOn(t, fixture, version, "SYN-PRODUCT-1", "SYN-CONTRACT-1", "SYN-LE-1")
		}},
		domain.PriceRuleObject: {pages: ports.PricePolicyPages, list: func(ctx context.Context, c *adapter.OperationsCatalogue, tenant domain.TenantID, query cataloguepage.Query) ([]closureCatalogueEcho, error) {
			rows, err := rowsOf(c.ListPricePolicies(ctx, tenant, 20, query))
			echoes := make([]closureCatalogueEcho, 0, len(rows))
			for _, r := range rows {
				echoes = append(echoes, closureCatalogueEcho{r.ObjectID + "/" + r.VersionLabel, r.Status, r.EffectiveEndsAt, r.HasEffectiveEnd,
					r.SelectionEndsAt, r.HasSelectionCut, r.RetiredAt, r.Successor})
			}
			return echoes, err
		}, body: func(t *testing.T, fixture cutFixture, version domain.CommercialVersion) {
			savePricePolicyBodyOn(t, fixture, version, domain.SellDirection, "SYN-PLAN-SELL-1")
		}},
		domain.SettlementPolicyObject: {pages: ports.SettlementPolicyPages, list: func(ctx context.Context, c *adapter.OperationsCatalogue, tenant domain.TenantID, query cataloguepage.Query) ([]closureCatalogueEcho, error) {
			rows, err := rowsOf(c.ListSettlementPolicies(ctx, tenant, 20, query))
			echoes := make([]closureCatalogueEcho, 0, len(rows))
			for _, r := range rows {
				echoes = append(echoes, closureCatalogueEcho{r.ObjectID + "/" + r.VersionLabel, r.Status, r.EffectiveEndsAt, r.HasEffectiveEnd,
					r.SelectionEndsAt, r.HasSelectionCut, r.RetiredAt, r.Successor})
			}
			return echoes, err
		}, body: func(t *testing.T, fixture cutFixture, version domain.CommercialVersion) {
			saveSettlementPolicyBodyOn(t, fixture, version, domain.TermsMethod, "SYN-CUSTOMER-1", "SYN-CHARGE-FREIGHT")
		}},
		domain.CreditPolicyObject: {pages: ports.CreditPolicyPages, list: func(ctx context.Context, c *adapter.OperationsCatalogue, tenant domain.TenantID, query cataloguepage.Query) ([]closureCatalogueEcho, error) {
			rows, err := rowsOf(c.ListCreditPolicies(ctx, tenant, 20, query))
			echoes := make([]closureCatalogueEcho, 0, len(rows))
			for _, r := range rows {
				echoes = append(echoes, closureCatalogueEcho{r.ObjectID + "/" + r.VersionLabel, r.Status, r.EffectiveEndsAt, r.HasEffectiveEnd,
					r.SelectionEndsAt, r.HasSelectionCut, r.RetiredAt, r.Successor})
			}
			return echoes, err
		}, body: func(t *testing.T, fixture cutFixture, version domain.CommercialVersion) {
			saveCreditPolicyBodyOn(t, fixture, version, "SYN-LE-1", "SYN-LEVEL-COMMERCIAL", "SYN-CHARGE-FREIGHT", creditAmountLimit(t, 100000))
		}},
	}

	for kind, book := range books {
		t.Run(kind.String(), func(t *testing.T) {
			fixture := newCutFixture(t)
			ctx := t.Context()
			// 对象 cut-1：v1 被 v2 按后继截止；对象 ahead-1：同样截止，截止点还没到；对象 retire-1：v1 与 v2 同起点，v1 让位给
			// v2 退役。
			aheadAt := cutRowEnd.AddDate(-1, 0, 0)
			cutOld := cutVersion(t, kind, "cut-1", "v1", cutRowPredecessorStart)
			aheadOld := cutVersion(t, kind, "ahead-1", "v1", cutRowPredecessorStart)
			retireOld := cutVersion(t, kind, "retire-1", "v1", cutRowPredecessorStart)
			for _, version := range []domain.CommercialVersion{
				cutOld,
				cutVersion(t, kind, "cut-1", "v2", cutRowSuccessorStart),
				aheadOld,
				cutVersion(t, kind, "ahead-1", "v2", aheadAt),
				retireOld,
				cutVersion(t, kind, "retire-1", "v2", cutRowPredecessorStart),
			} {
				fixture.save(t, version)
				if book.body != nil {
					book.body(t, fixture, version)
				}
			}
			for _, old := range []domain.CommercialVersion{cutOld, aheadOld} {
				if result := fixture.cut(t, cutCommand(t, old, "v2", "SYN-CUT-CATALOGUE")); result.Outcome() != application.VersionClosureRegistered {
					t.Fatalf("cut outcome = %q (cause %v)", result.Outcome(), result.Cause())
				}
			}
			if result := fixture.retire(t, retireCommand(t, retireOld, "v2", "SYN-RETIRE-CATALOGUE")); result.Outcome() != application.VersionClosureRegistered {
				t.Fatalf("retire outcome = %q (cause %v)", result.Outcome(), result.Cause())
			}

			catalogue, err := adapter.NewOperationsCatalogue(fixture.db)
			if err != nil {
				t.Fatal(err)
			}
			echoes, err := book.list(ctx, catalogue, cutOld.Tenant(), firstPage(t, book.pages))
			if err != nil {
				t.Fatalf("目录上列：%v", err)
			}
			byLabel := map[string]closureCatalogueEcho{}
			for _, echo := range echoes {
				byLabel[echo.label] = echo
			}
			effective, expired, retired := domain.CommercialVersionEffective.String(), domain.CommercialVersionExpired.String(), domain.CommercialVersionRetired.String()

			cut := byLabel["cut-1/v1"]
			if cut.status != expired || !cut.hasCut || !cut.cutAt.Equal(cutRowSuccessorStart) || cut.successor != "" || !cut.retiredAt.IsZero() {
				t.Fatalf("目录 cut-1/v1 = %+v, want 已到期且截止于 v2 的生效时点", cut)
			}
			ahead := byLabel["ahead-1/v1"]
			if ahead.status != effective || !ahead.hasCut || !ahead.cutAt.Equal(aheadAt) {
				t.Fatalf("目录 ahead-1/v1 = %+v, want 截止点没到之前仍已生效", ahead)
			}
			gone := byLabel["retire-1/v1"]
			if gone.status != retired || gone.successor != "v2" || !gone.retiredAt.Equal(cutRowRegisteredAt) || gone.hasCut {
				t.Fatalf("目录 retire-1/v1 = %+v, want 已退役、让位给 v2", gone)
			}
			for _, echo := range []closureCatalogueEcho{cut, ahead, gone} {
				if !echo.hasEnd || !echo.endsAt.Equal(cutRowEnd) {
					t.Fatalf("目录 %s 的原区间终点被收尾覆盖：%+v", echo.label, echo)
				}
			}
			for status, want := range map[string]string{expired: "cut-1/v1", retired: "retire-1/v1"} {
				filtered, err := book.list(ctx, catalogue, cutOld.Tenant(), rawPageQuery(t, book.pages, "status="+status))
				if got := joinedBy(filtered, func(echo closureCatalogueEcho) string { return echo.label }); err != nil || got != want {
					t.Fatalf("status=%s 筛出 %q（%v）, want %q", status, got, err, want)
				}
			}
			for _, label := range []string{"cut-1/v2", "retire-1/v2"} {
				if echo := byLabel[label]; echo.status != effective || echo.hasCut || echo.successor != "" {
					t.Fatalf("目录 %s = %+v, want 已生效、不带收尾", label, echo)
				}
			}
		})
	}
}
