package postgres_test

import (
	"context"
	"errors"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// Covers: 范围叫法与服务产品名称的落库——头一次写答已登上，同内容再写答已登记，换叫法不覆盖、答内容冲突；名称只挂在册上
// 有的服务产品版本上，没有这一版答查无；别的租户看不见这本叫法册。
func TestLabelNamesAreSavedOnceAndNotOverwritten(t *testing.T) {
	catalogue, repository, transactor := newCatalogue(t)
	ctx := t.Context()
	tenant := pcTenant(t, "tenant-1")
	mustSaveVersion(t, transactor, ctx, repository, productVersionInTenant(t, "tenant-1", "product-1", "v1", "digest-p1"))

	save := func(write func(txCtx context.Context) (ports.LabelSaveOutcome, error)) ports.LabelSaveOutcome {
		t.Helper()
		var outcome ports.LabelSaveOutcome
		if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			saved, err := write(txCtx)
			outcome = saved
			return err
		}); err != nil {
			t.Fatalf("写叫法：%v", err)
		}
		return outcome
	}
	scope := func(name string) ports.LabelSaveOutcome {
		return save(func(txCtx context.Context) (ports.LabelSaveOutcome, error) {
			return catalogue.SaveScopeName(txCtx, tenant, "SYN-SCOPE-01", name)
		})
	}
	display := func(version, name string) ports.LabelSaveOutcome {
		return save(func(txCtx context.Context) (ports.LabelSaveOutcome, error) {
			return catalogue.SaveDisplayName(txCtx, tenant, "product-1", version, name)
		})
	}

	if got := []ports.LabelSaveOutcome{scope("合成范围"), scope("合成范围"), scope("合成范围（改名）")}; got[0] != ports.LabelSaved ||
		got[1] != ports.LabelAlreadyRegistered || got[2] != ports.LabelContentConflict {
		t.Fatalf("范围叫法三次 = %v, want 已登上、已登记、内容冲突", got)
	}
	if got := []ports.LabelSaveOutcome{display("v1", "合成产品"), display("v1", "合成产品"), display("v1", "合成产品（改名）"), display("v9", "合成产品")}; got[0] != ports.LabelSaved ||
		got[1] != ports.LabelAlreadyRegistered || got[2] != ports.LabelContentConflict || got[3] != ports.LabelNotFound {
		t.Fatalf("产品名称四次 = %v, want 已登上、已登记、内容冲突、查无", got)
	}

	names, err := catalogue.ListScopeNames(ctx, tenant)
	if err != nil || len(names) != 1 || names[0].Scope != "SYN-SCOPE-01" || names[0].Name != "合成范围" {
		t.Fatalf("读回叫法 = %+v err=%v, want 先登的那一个", names, err)
	}
	if other, err := catalogue.ListScopeNames(ctx, pcTenant(t, "tenant-2")); err != nil || len(other) != 0 {
		t.Fatalf("别的租户读到了叫法：%+v err=%v", other, err)
	}
}

// Covers: PBC-08——叫法两个写口只经框架事务，拿不到事务句柄时答 ErrTransactionRequired，不自己开一笔、也不改用连接池。
func TestLabelNameWritesRefuseToRunOutsideATransaction(t *testing.T) {
	catalogue, _, _ := newCatalogue(t)
	ctx := t.Context()
	tenant := pcTenant(t, "tenant-1")
	if _, err := catalogue.SaveScopeName(ctx, tenant, "SYN-SCOPE-01", "合成范围"); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登范围叫法：err = %v, want ErrTransactionRequired", err)
	}
	if _, err := catalogue.SaveDisplayName(ctx, tenant, "product-1", "v1", "合成产品"); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登产品名称：err = %v, want ErrTransactionRequired", err)
	}
	if names, err := catalogue.ListScopeNames(ctx, tenant); err != nil || len(names) != 0 {
		t.Fatalf("被拒的叫法落了册：%+v err=%v", names, err)
	}
}
