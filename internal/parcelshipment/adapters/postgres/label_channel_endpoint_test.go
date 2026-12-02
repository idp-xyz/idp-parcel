package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

func labelChannelEndpointFixture(t *testing.T) (*adapter.LabelChannelEndpoints, bentoapp.Transactor) {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registry, err := adapter.NewLabelChannelEndpoints(db)
	if err != nil {
		t.Fatal(err)
	}
	return registry, db.Transactor()
}

func labelChannelEndpointOf(t *testing.T, tenant, account, address string, settings map[string]string) domain.LabelChannelEndpoint {
	t.Helper()
	owner := mustBuild(t, domain.NewTenantID, tenant)
	endpoint, err := domain.NewLabelChannelEndpoint(domain.LabelChannelEndpointSpec{
		Tenant:         owner,
		ChannelAccount: mustBuild(t, domain.NewChannelAccountReference, account),
		Kind:           mustBuild(t, domain.NewLabelChannelKind, "usps"),
		Endpoint:       address,
		CredentialVar:  domain.LabelChannelCredentialPrefix + outbound.CredentialTenantSegment(owner.String()) + "__SYN_USPS",
		Timeout:        8 * time.Second,
		Settings:       settings,
	})
	if err != nil {
		t.Fatalf("渠道端点：%v", err)
	}
	return endpoint
}

// Covers: 渠道端点只在事务里登记。
func TestLabelChannelEndpointsRefuseToRegisterOutsideATransaction(t *testing.T) {
	registry, _ := labelChannelEndpointFixture(t)
	_, err := registry.Register(t.Context(), labelChannelEndpointOf(t, "tenant-a", "account-1", "https://apis.syn.example", nil), time.Now(), "OPERATOR/SYN-OPERATOR-01")
	if !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登记应返回 ErrTransactionRequired，实得：%v", err)
	}
}

// Covers: 登记只增修订——同一账号再登一条是修订 2，旧的留着；读口取最新一条并原样读回各格（含固定取值、登记人与时刻）；
// 没登过的账号与别的租户答 found=false；列表每个账号只列最新一条、按账号排序。
func TestLabelChannelEndpointsKeepEveryRevisionAndReadTheLatest(t *testing.T) {
	registry, transactor := labelChannelEndpointFixture(t)
	ctx := t.Context()
	tenant := mustBuild(t, domain.NewTenantID, "tenant-a")
	account := mustBuild(t, domain.NewChannelAccountReference, "account-1")
	registeredAt := time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC)

	var revisions []int64
	if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		for _, registration := range []struct {
			endpoint domain.LabelChannelEndpoint
			at       time.Time
		}{
			{labelChannelEndpointOf(t, "tenant-a", "account-1", "https://apis-tem.syn.example", map[string]string{"mailClass": "PRIORITY_MAIL"}), registeredAt},
			{labelChannelEndpointOf(t, "tenant-a", "account-1", "https://apis.syn.example", map[string]string{"mailClass": "USPS_GROUND_ADVANTAGE", "CRID": "SYN-CRID"}), registeredAt.Add(time.Hour)},
			{labelChannelEndpointOf(t, "tenant-a", "account-0", "http://127.0.0.1:8089", nil), registeredAt.Add(2 * time.Hour)},
		} {
			revision, err := registry.Register(txCtx, registration.endpoint, registration.at, "OPERATOR/SYN-OPERATOR-01")
			if err != nil {
				return err
			}
			revisions = append(revisions, revision)
		}
		return nil
	}); err != nil {
		t.Fatalf("登记：%v", err)
	}
	if len(revisions) != 3 || revisions[0] != 1 || revisions[1] != 2 || revisions[2] != 1 {
		t.Fatalf("revisions = %v, want [1 2 1]", revisions)
	}

	current, found, err := registry.FindCurrent(ctx, tenant, account)
	if err != nil || !found {
		t.Fatalf("取最新修订：found=%v err=%v", found, err)
	}
	endpoint := current.Endpoint
	if current.Revision != 2 || endpoint.Endpoint() != "https://apis.syn.example" || endpoint.Kind().String() != "USPS" ||
		endpoint.CredentialVar() != "IDP_PARCEL_LABEL_TENANT_A__SYN_USPS" || endpoint.Timeout() != 8*time.Second ||
		len(endpoint.Settings()) != 2 || endpoint.Settings()["CRID"] != "SYN-CRID" ||
		!current.RegisteredAt.Equal(registeredAt.Add(time.Hour)) || current.RegisteredBy != "OPERATOR/SYN-OPERATOR-01" {
		t.Fatalf("最新修订 = %+v", current)
	}

	if _, found, err := registry.FindCurrent(ctx, tenant, mustBuild(t, domain.NewChannelAccountReference, "account-9")); err != nil || found {
		t.Fatalf("没登过的账号：found=%v err=%v", found, err)
	}
	if _, found, err := registry.FindCurrent(ctx, mustBuild(t, domain.NewTenantID, "tenant-b"), account); err != nil || found {
		t.Fatalf("别的租户读到了端点：found=%v err=%v", found, err)
	}

	listed, err := registry.ListCurrent(ctx, tenant)
	if err != nil || len(listed) != 2 || listed[0].Endpoint.ChannelAccount().String() != "account-0" || listed[0].Revision != 1 ||
		listed[1].Endpoint.ChannelAccount().String() != "account-1" || listed[1].Revision != 2 {
		t.Fatalf("列表 = %+v err=%v", listed, err)
	}
}
