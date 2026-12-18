package postgres_test

import (
	"errors"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	"go.idp.xyz/idp-parcel/internal/platform/ruleversion"
	adapter "go.idp.xyz/idp-parcel/internal/platform/ruleversion/postgres"
)

func TestSaveRequiresTransaction(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	book := adapter.NewBook(db, "syn", "syn_rule", "syn_grant", nil)
	if err := book.Save(t.Context(), "SYN", ruleversion.Row{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatal(err)
	}
}
