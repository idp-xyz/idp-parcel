package pcfixture_test

import (
	"errors"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres/pcfixture"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

func TestSupplyRequiresTransaction(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	if err := pcfixture.SupplyInTransaction(t.Context(), db, "", "", ""); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务不能登记供货关系：%v", err)
	}
}
