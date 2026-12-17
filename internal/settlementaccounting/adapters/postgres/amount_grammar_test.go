package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

func TestAmountGrammarsRefuseToRunOutsideATransaction(t *testing.T) {
	grammars := newAmountGrammars(t)
	registration := amountGrammarRegistration(t, domain.AmountGrammarRecoveryContract, "contract-clause-6", 5_000, 8_000, 1_000)

	if _, err := grammars.SaveAmountGrammar(t.Context(), registerTenant(t), registration, time.Now()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外 Save 应答 ErrTransactionRequired，实得：%v", err)
	}
}

func TestEmptyAmountGrammarsStayUnconfigured(t *testing.T) {
	grammars := newAmountGrammars(t)

	_, found, err := grammars.LoadAmountGrammar(t.Context(), registerTenant(t), domain.AmountGrammarRecoveryContract, "contract-clause-6")
	if err != nil || found {
		t.Fatalf("空册 found=%v err=%v", found, err)
	}
}

func TestAnAmountGrammarRegistersReplaysAndConflicts(t *testing.T) {
	db := catalogueDB(t)
	grammars := mustAmountGrammars(t, db)
	tenant := registerTenant(t)
	at := time.Date(2026, 9, 30, 12, 0, 0, 0, time.UTC)
	first := amountGrammarRegistration(t, domain.AmountGrammarRecoveryContract, "contract-clause-6", 5_000, 8_000, 1_000)

	err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
		effect, err := grammars.SaveAmountGrammar(ctx, tenant, first, at)
		if err != nil || effect != ports.CatalogueRegistered {
			return errOrEffect(err, effect, ports.CatalogueRegistered)
		}
		effect, err = grammars.SaveAmountGrammar(ctx, tenant, first, at)
		if err != nil || effect != ports.CatalogueReplay {
			return errOrEffect(err, effect, ports.CatalogueReplay)
		}
		other := amountGrammarRegistration(t, domain.AmountGrammarRecoveryContract, "contract-clause-6", 9_000, 8_000, 1_000)
		effect, err = grammars.SaveAmountGrammar(ctx, tenant, other, at)
		if err != nil || effect != ports.CatalogueConflict {
			return errOrEffect(err, effect, ports.CatalogueConflict)
		}
		clause := amountGrammarRegistration(t, domain.AmountGrammarRecoveryContract, "contract-clause-7", 4_000, 10_000, 0)
		effect, err = grammars.SaveAmountGrammar(ctx, tenant, clause, at)
		if err != nil || effect != ports.CatalogueRegistered {
			return errOrEffect(err, effect, ports.CatalogueRegistered)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	loaded, found, err := grammars.LoadAmountGrammar(t.Context(), tenant, domain.AmountGrammarRecoveryContract, "contract-clause-6")
	if err != nil || !found || loaded.LimitMinor() != 5_000 || loaded.RatioBasisPoints() != 8_000 || loaded.DeductibleMinor() != 1_000 {
		t.Fatalf("contract grammar found=%v err=%v limit=%d", found, err, loaded.LimitMinor())
	}
	other, found, err := grammars.LoadAmountGrammar(t.Context(), tenant, domain.AmountGrammarRecoveryContract, "contract-clause-7")
	if err != nil || !found || other.LimitMinor() != 4_000 {
		t.Fatalf("另一条款读到了别的取值 found=%v err=%v limit=%d", found, err, other.LimitMinor())
	}
}

func newAmountGrammars(t *testing.T) *adapter.AmountGrammars {
	t.Helper()
	return mustAmountGrammars(t, catalogueDB(t))
}

func mustAmountGrammars(t *testing.T, db *bentopg.DB) *adapter.AmountGrammars {
	t.Helper()
	grammars, err := adapter.NewAmountGrammars(db)
	if err != nil {
		t.Fatal(err)
	}
	return grammars
}

func amountGrammarRegistration(
	t *testing.T,
	subject domain.AmountGrammarSubject,
	ref string,
	limit, ratio, deductible int64,
) domain.AmountGrammarRegistration {
	t.Helper()
	grammar, err := domain.NewAmountGrammar(limit, ratio, deductible)
	if err != nil {
		t.Fatalf("grammar: %v", err)
	}
	registration, err := domain.NewAmountGrammarRegistration(subject, ref, grammar)
	if err != nil {
		t.Fatalf("registration: %v", err)
	}
	return registration
}
