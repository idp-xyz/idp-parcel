package postgres

import (
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
)

// NewCommissionWorkbenchListing 让外部测试包把一次列出的条数调小，好在几行数据上证列不全时的排序与总数。
func NewCommissionWorkbenchListing(t *testing.T, db *bentopg.DB, limit int) *CommissionWorkbench {
	t.Helper()
	workbench, err := NewCommissionWorkbench(db)
	if err != nil {
		t.Fatal(err)
	}
	workbench.limit = limit
	return workbench
}
