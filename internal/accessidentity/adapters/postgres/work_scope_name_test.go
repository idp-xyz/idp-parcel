package postgres_test

import (
	"errors"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
)

// Covers: PBC-08——登作业范围的显示名只经框架事务，拿不到事务句柄时答 ErrTransactionRequired，册上不多出一行。
func TestWorkScopeNameWriteRefusesToRunOutsideATransaction(t *testing.T) {
	register := newOperatorRegister(t)
	scope, err := accessidentity.NewWorkScope(accessidentity.WorkScopeNode, "SYN-NODE-01")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := register.registry.SaveWorkScopeName(t.Context(), tenantOne, scope, "合成网点", "SYN-RECORDER"); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务登显示名：err = %v, want ErrTransactionRequired", err)
	}
	names, err := register.registry.ListWorkScopeNames(t.Context(), tenantOne)
	if err != nil || len(names) != 0 {
		t.Fatalf("被拒的显示名落了册：%v err=%v", names, err)
	}
}
