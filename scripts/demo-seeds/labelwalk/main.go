// 演示租户面单渠道择优的取数种子：账号使用授权与渠道择优取数登记。
// 全部名称与引用均为 SYN- 演示值（证据层级 S），不是生产默认。这两本册没有受控 CLI，这里经各自的登记编排与登记册写。
// 重复执行对同一库幂等：授权已在册就不再投；取数登记册上已有这个范围就不添修订。
package main

import (
	"context"
	"fmt"
	"os"
	"reflect"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	pcapp "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
)

const (
	tenantID = "SYN-TENANT-01"
	scopeID  = "SYN-SCOPE-01"
	operator = "SYN-PARTY-OPERATOR-01"
	// 账号由干线承运商持有、授给运营方用：演示租户的面单成本本来就按它的协议与成本卡算（demo-run 的面单渠道那一段）。
	accountHolder = "SYN-PARTY-CARRIER-TRUNK-01"

	groundChannel   = "SYN-CHANNEL-LABEL-GROUND-01"
	priorityChannel = "SYN-CHANNEL-LABEL-PRIORITY-01"
	groundGrant     = "SYN-CAUTH-LABEL-GROUND-01"
	priorityGrant   = "SYN-CAUTH-LABEL-PRIORITY-01"

	registeredBy = "SEED/scripts/demo-seeds/labelwalk"
)

var (
	effectiveFrom = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	publishedAt   = time.Date(2026, 1, 5, 0, 0, 0, 0, time.UTC)
)

func main() {
	dsn := os.Getenv("IDP_PARCEL_POSTGRES_DSN")
	if dsn == "" {
		fmt.Fprintln(os.Stderr, "IDP_PARCEL_POSTGRES_DSN 未设置——面单渠道择优种子不猜连接串")
		os.Exit(1)
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		fmt.Fprintf(os.Stderr, "连接数据库：%v\n", err)
		os.Exit(1)
	}
	defer pool.Close()
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		fmt.Fprintf(os.Stderr, "构造框架 DB：%v\n", err)
		os.Exit(1)
	}
	if err := registerAccountUse(ctx, db); err != nil {
		fmt.Fprintf(os.Stderr, "账号使用授权：%v\n", err)
		os.Exit(1)
	}
	if err := registerSourcing(ctx, db); err != nil {
		fmt.Fprintf(os.Stderr, "渠道择优取数登记：%v\n", err)
		os.Exit(1)
	}
	fmt.Println("== 面单渠道择优取数：两条账号使用授权与商业范围 SYN-SCOPE-01 的取数登记均已在册 ==")
}

// registerAccountUse 给两个渠道产品各登一条账号使用授权。优先那一条也登：它的取数由演示动线在运行时补登，授权先在。
func registerAccountUse(ctx context.Context, db *bentopg.DB) error {
	registry, err := pcpostgres.NewChannelAccountUseAuthorizations(db)
	if err != nil {
		return err
	}
	channelProducts, err := pcpostgres.NewChannelProducts(db)
	if err != nil {
		return err
	}
	handler := pcapp.NewRegisterChannelAccountUseHandler(registry, channelProducts)
	effective, err := pcdomain.NewEffectiveInterval(effectiveFrom, time.Time{})
	if err != nil {
		return err
	}
	for _, grant := range []struct{ id, account, channel string }{
		{groundGrant, "SYN-CHANNEL-ACCOUNT-LABEL-GROUND-01", groundChannel},
		{priorityGrant, "SYN-CHANNEL-ACCOUNT-LABEL-PRIORITY-01", priorityChannel},
	} {
		command := pcapp.RegisterChannelAccountUseCommand{
			Tenant: must(pcdomain.NewTenantID, tenantID), ID: must(pcdomain.NewChannelAccountUseAuthorizationID, grant.id), Revision: 1,
			Account: must(pcdomain.NewChannelAccountID, grant.account), Grantor: must(pcdomain.NewPartyID, accountHolder),
			Grantee: must(pcdomain.NewPartyID, operator), Channel: must(pcdomain.NewChannelProductReference, grant.channel),
			Scope: must(pcdomain.NewCommercialScopeReference, scopeID), Effective: effective,
			Technical: pcdomain.ChannelAccountTechnicallyAvailable, Business: pcdomain.ChannelAccountBusinessAuthorized, PublishedAt: publishedAt,
		}
		// 登记编排要修订连续：册上已有这一条时同修订再投答未受理。种子只登首个修订，已在册就不再投。
		if _, registered, err := registry.LoadLatest(ctx, command.Tenant, command.ID); err != nil {
			return fmt.Errorf("%s: %w", grant.id, err)
		} else if registered {
			continue
		}
		var result pcapp.ChannelAccountUseResult
		if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
			var registerErr error
			result, registerErr = handler.Register(txCtx, command)
			return registerErr
		}); err != nil {
			return fmt.Errorf("%s: %w", grant.id, err)
		}
		switch result.Outcome() {
		case pcapp.ChannelAccountUseRegistered, pcapp.ChannelAccountUseAlreadyRegistered:
		default:
			return fmt.Errorf("%s: 登记答 %s：%v", grant.id, result.Outcome(), result.Cause())
		}
	}
	return nil
}

// registerSourcing 登商业范围 SYN-SCOPE-01 的取数。只登平邮那一个候选：优先没有取数，参选时记成待判断。
func registerSourcing(ctx context.Context, db *bentopg.DB) error {
	registry, err := pspostgres.NewChannelSelectionSourcings(db)
	if err != nil {
		return err
	}
	tenant, scope := must(psdomain.NewTenantID, tenantID), must(psdomain.NewCommercialScopeReference, scopeID)
	sourcing, err := psdomain.NewChannelSelectionSourcing(psdomain.ChannelSelectionSourcingSpec{
		Tenant: tenant, Scope: scope, Constraint: psdomain.ChannelsUnconstrained, PricingScope: scopeID, Grantee: operator,
		Candidates: []psdomain.ChannelCandidateSourcing{{
			Candidate:     must(psdomain.NewChannelCandidateID, groundChannel),
			Authorization: groundGrant, Agreement: "SYN-SUPPLIER-TRUNK-CN-SG-01", AgreementVersion: "v3",
			BuyPlan: "SYN-PLAN-CN-SG-COST-01", BuyPlanVersion: "v1",
		}},
	})
	if err != nil {
		return err
	}
	current, found, err := registry.FindCurrent(ctx, tenant, scope)
	if err != nil {
		return err
	}
	// 册上已经有这个范围的登记就不动它：演示动线会在运行时添修订，重灌不该把它盖回去；内容相同更不必添。
	if found {
		if !reflect.DeepEqual(current.Sourcing, sourcing) {
			fmt.Printf("商业范围 %s 已有取数登记（修订 %d），与种子不同，保留册上那一份\n", scopeID, current.Revision)
		}
		return nil
	}
	return db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		_, registerErr := registry.Register(txCtx, sourcing, publishedAt, registeredBy)
		return registerErr
	})
}

func must[T any](construct func(string) (T, error), raw string) T {
	value, err := construct(raw)
	if err != nil {
		fmt.Fprintf(os.Stderr, "种子取值 %q 立不起来：%v\n", raw, err)
		os.Exit(1)
	}
	return value
}
