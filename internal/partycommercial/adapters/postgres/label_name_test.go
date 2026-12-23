package postgres_test

import (
	"context"
	"errors"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 本文件对真实 PostgreSQL 16 证范围叫法与服务产品名称两册：同内容再写答已登记、换叫法不覆盖、
// 名称只挂在存在的服务产品版本上，以及两个写口无事务被拒。

func TestLabelNameWritesRefuseToRunOutsideATransaction(t *testing.T) {
	catalogue, _, _ := newCatalogue(t)
	ctx := t.Context()
	tenant := pcTenant(t, "tenant-1")
	if _, err := catalogue.SaveScopeName(ctx, tenant, "scope-1", "华南", "SYN"); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登范围叫法：%v", err)
	}
	if _, err := catalogue.SaveDisplayName(ctx, tenant, "product-1", "v1", "标快"); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登产品名称：%v", err)
	}
}

func TestLabelNamesSaveOnceAndKeepTheFirstWording(t *testing.T) {
	catalogue, repository, transactor := newCatalogue(t)
	ctx := t.Context()
	tenant := pcTenant(t, "tenant-1")
	mustSaveVersion(t, transactor, ctx, repository, productVersionInTenant(t, "tenant-1", "product-1", "v1", "digest-p1"))

	save := func(write func(context.Context) (ports.LabelSaveOutcome, error)) ports.LabelSaveOutcome {
		t.Helper()
		var outcome ports.LabelSaveOutcome
		if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			var err error
			outcome, err = write(txCtx)
			return err
		}); err != nil {
			t.Fatalf("登名称：%v", err)
		}
		return outcome
	}

	scope := func(name string) ports.LabelSaveOutcome {
		return save(func(txCtx context.Context) (ports.LabelSaveOutcome, error) {
			return catalogue.SaveScopeName(txCtx, tenant, "scope-1", name, "SYN")
		})
	}
	if got := scope("华南"); got != ports.LabelSaved {
		t.Fatalf("首登范围叫法 = %s", got)
	}
	if got := scope("华南"); got != ports.LabelAlreadyRegistered {
		t.Fatalf("同内容再登 = %s", got)
	}
	if got := scope("华东"); got != ports.LabelContentConflict {
		t.Fatalf("换叫法 = %s", got)
	}
	names, err := catalogue.ListScopeNames(ctx, tenant)
	if err != nil || len(names) != 1 || names[0].Name != "华南" {
		t.Fatalf("读回范围叫法 = %+v, %v", names, err)
	}

	display := func(objectID, name string) ports.LabelSaveOutcome {
		return save(func(txCtx context.Context) (ports.LabelSaveOutcome, error) {
			return catalogue.SaveDisplayName(txCtx, tenant, objectID, "v1", name)
		})
	}
	if got := display("product-9", "标快"); got != ports.LabelNotFound {
		t.Fatalf("不存在的版本 = %s", got)
	}
	if got := display("product-1", "标快"); got != ports.LabelSaved {
		t.Fatalf("首登产品名称 = %s", got)
	}
	if got := display("product-1", "特快"); got != ports.LabelContentConflict {
		t.Fatalf("换名称 = %s", got)
	}
}

// Covers: 随发布登的名称与事后补登的写同一册——同名是重放、换名是冲突，两条路互相看得见；别的册的版本、空名称不写。
func TestPublicationAndLaterRegistrationWriteTheSameProductName(t *testing.T) {
	catalogue, repository, transactor := newCatalogue(t)
	ctx := t.Context()
	tenant := pcTenant(t, "tenant-1")
	version := productVersionInTenant(t, "tenant-1", "product-1", "v1", "digest-p1")
	mustSaveVersion(t, transactor, ctx, repository, version)

	publish := func(name string) ports.DeclarationSaveOutcome {
		t.Helper()
		var outcome ports.DeclarationSaveOutcome
		if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			var err error
			outcome, err = repository.SaveServiceProductName(txCtx, version, pcValue(t, domain.NewServiceProductName, name))
			return err
		}); err != nil {
			t.Fatalf("随发布登名称：%v", err)
		}
		return outcome
	}
	if got := publish("标快"); got != ports.DeclarationSaved {
		t.Fatalf("首登 = %s", got)
	}
	if got := publish("标快"); got != ports.DeclarationAlreadyRegistered {
		t.Fatalf("同名再登 = %s", got)
	}
	if got := publish("特快"); got != ports.DeclarationContentConflict {
		t.Fatalf("换名 = %s", got)
	}
	for name, want := range map[string]ports.LabelSaveOutcome{"标快": ports.LabelAlreadyRegistered, "特快": ports.LabelContentConflict} {
		var outcome ports.LabelSaveOutcome
		if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			var err error
			outcome, err = catalogue.SaveDisplayName(txCtx, tenant, "product-1", "v1", name)
			return err
		}); err != nil || outcome != want {
			t.Fatalf("补登 %s = %s (%v), want %s", name, outcome, err, want)
		}
	}

	if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		_, err := repository.SaveServiceProductName(txCtx, version, domain.ServiceProductName{})
		return err
	}); !errors.Is(err, domain.ErrInvalidServiceProduct) {
		t.Fatalf("空名称：%v, want ErrInvalidServiceProduct", err)
	}
}
