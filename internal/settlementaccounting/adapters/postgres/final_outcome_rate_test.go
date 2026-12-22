package postgres_test

import (
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// Covers: PBC-08 行为面——换终局依据与登计收比例的写口，在无事务上下文必须被拒绝。
func TestTheFinalOutcomeWritesRefuseToRunOutsideATransaction(t *testing.T) {
	conditions, err := adapter.NewChargeConfirmationConditions(catalogueDB(t))
	if err != nil {
		t.Fatal(err)
	}
	tenant := registerTenant(t)
	item := mustAccountRef(t, domain.NewFeeItemReference, "SYN-FEE-FREIGHT")
	if err := conditions.ReplaceFinalOutcomeBasis(t.Context(), tenant, mustAccountRef(t, domain.NewCustomerChargeID, "SYN-CHARGE-1"),
		item, nil, time.Now()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("换依据 err = %v", err)
	}
	rate, err := domain.NewFinalOutcomeChargeRate(item, mustAccountRef(t, domain.UndeliveredFinalBasis, "PARCEL_LOST"), 0, "SYN-CLAUSE")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := conditions.SaveFinalOutcomeChargeRate(t.Context(), tenant, rate, time.Now()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("登比例 err = %v", err)
	}
}
