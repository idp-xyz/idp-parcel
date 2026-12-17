package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

var (
	claimAmountFormedAt = time.Date(2026, 8, 12, 14, 0, 0, 0, time.UTC)
	acknowledgedAtTS    = time.Date(2026, 8, 13, 14, 0, 0, 0, time.UTC)
)

func TestAReceivableAndAcknowledgementRoundTrip(t *testing.T) {
	receivables, acknowledgements, transactor, _ := newRecoveryStores(t)
	ctx := t.Context()

	receivable := formedReceivableRecord(t, "tenant-a", "receivable-1")
	var savedReceivable ports.ReceivableSaveOutcome
	saWithin(t, transactor, ctx, func(txCtx context.Context) error {
		var err error
		savedReceivable, err = receivables.Save(txCtx, receivable)
		return err
	})
	if savedReceivable != ports.ReceivableSaved {
		t.Fatalf("save receivable outcome = %d", savedReceivable)
	}

	foundReceivable, exists, err := receivables.FindByKey(ctx, receivable.Key)
	if err != nil || !exists {
		t.Fatalf("应追偿读回失败：err=%v exists=%v", err, exists)
	}
	if foundReceivable.Receivable.RuleVersion().String() != "amount-rule/v1" {
		t.Fatal("应追偿规则版本往返变形")
	}

	acknowledgement := formedAcknowledgementRecord(t, "tenant-a", "acknowledgement-1", foundReceivable.Receivable)
	var savedAcknowledgement ports.AcknowledgementSaveOutcome
	saWithin(t, transactor, ctx, func(txCtx context.Context) error {
		var err error
		savedAcknowledgement, err = acknowledgements.Save(txCtx, acknowledgement)
		return err
	})
	if savedAcknowledgement != ports.AcknowledgementSaved {
		t.Fatalf("save acknowledgement outcome = %d", savedAcknowledgement)
	}

	foundAck, exists, err := acknowledgements.FindByKey(ctx, acknowledgement.Key)
	if err != nil || !exists {
		t.Fatalf("认可读回失败：err=%v exists=%v", err, exists)
	}
	if foundAck.Acknowledgement.Standing() != domain.ResponsePartiallyAccepted ||
		foundAck.Acknowledgement.UnacknowledgedMinor() != 4000 {
		t.Fatal("认可往返变形")
	}

	second := acknowledgement
	second.ContentDigest = "digest-other"
	var outcome ports.AcknowledgementSaveOutcome
	var ackWinner ports.AcknowledgementRecord
	var ackWinnerFound bool
	saWithin(t, transactor, ctx, func(txCtx context.Context) error {
		var err error
		if outcome, err = acknowledgements.Save(txCtx, second); err != nil {
			return err
		}
		ackWinner, ackWinnerFound, err = acknowledgements.FindByKey(txCtx, acknowledgement.Key)
		return err
	})
	if !ackWinnerFound || ackWinner.ContentDigest != "digest-acknowledgement-1" {
		t.Fatalf("同事务读回赢家失败：found=%v digest=%q", ackWinnerFound, ackWinner.ContentDigest)
	}
	if outcome != ports.AcknowledgementAlreadyRecorded {
		t.Fatalf("第二份写入结果 = %d", outcome)
	}
}

func TestRecoveryScopesAreInvisibleToEachOther(t *testing.T) {
	receivables, acknowledgements, transactor, _ := newRecoveryStores(t)
	ctx := t.Context()

	receivable := formedReceivableRecord(t, "tenant-a", "receivable-iso")
	saWithin(t, transactor, ctx, func(txCtx context.Context) error {
		if _, err := receivables.Save(txCtx, receivable); err != nil {
			return err
		}
		return nil
	})
	acknowledgement := formedAcknowledgementRecord(t, "tenant-a", "acknowledgement-iso", receivable.Receivable)
	saWithin(t, transactor, ctx, func(txCtx context.Context) error {
		_, err := acknowledgements.Save(txCtx, acknowledgement)
		return err
	})

	other := saTenant(t, "tenant-b")
	if _, present, err := receivables.FindByKey(ctx, ports.ReceivableKey{TenantID: other, Receivable: receivable.Key.Receivable}); err != nil || present {
		t.Errorf("他租户读到了本租户的应追偿：present=%v err=%v", present, err)
	}
	if _, present, err := acknowledgements.FindByKey(ctx, ports.AcknowledgementKey{TenantID: other, Acknowledgement: acknowledgement.Key.Acknowledgement}); err != nil || present {
		t.Errorf("他租户读到了本租户的认可：present=%v err=%v", present, err)
	}
}

func TestRecoveryWritesRefuseToRunOutsideATransaction(t *testing.T) {
	receivables, acknowledgements, _, _ := newRecoveryStores(t)
	ctx := t.Context()

	if _, err := receivables.Save(ctx, formedReceivableRecord(t, "tenant-a", "receivable-ntx")); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务保存应追偿应返回 ErrTransactionRequired，实得：%v", err)
	}
	receivable := formedReceivableRecord(t, "tenant-a", "receivable-ntx").Receivable
	if _, err := acknowledgements.Save(ctx, formedAcknowledgementRecord(t, "tenant-a", "acknowledgement-ntx", receivable)); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务保存认可应返回 ErrTransactionRequired，实得：%v", err)
	}
}

func TestRecoveryCheckConstraintsRejectImpossibleRows(t *testing.T) {
	_, _, _, pool := newRecoveryStores(t)
	ctx := t.Context()

	if _, err := pool.Exec(ctx,
		`INSERT INTO settlement_accounting.recovery_receivable
			(tenant_id, receivable_id, matter_ref, responsibility_ref, counterparty_ref,
			 rule_version, legal_entity, currency, amount_minor, formed_at,
			 content_digest, recorded_at)
		 VALUES ('tenant-a', 'r-bad-1', 'matter-1', 'resp-1', 'partner-1',
		         'rule-1', 'legal-1', 'USD', 0, now(), 'd', now())`); err == nil {
		t.Fatal("一行「应追偿金额为零」溜进了应追偿库")
	}

	if _, err := pool.Exec(ctx,
		`INSERT INTO settlement_accounting.recovery_acknowledgement
			(tenant_id, acknowledgement_id, receivable_id, response_ref, standing,
			 currency, acknowledged_minor, receivable_minor, acknowledged_at,
			 content_digest, recorded_at)
		 VALUES ('tenant-a', 'a-bad-1', 'receivable-1', 'response-1', 'ACCEPTED',
		         'USD', 6000, 10000, now(), 'd', now())`); err == nil {
		t.Fatal("一行「全部接受却不等额」溜进了认可库")
	}

	if _, err := pool.Exec(ctx,
		`INSERT INTO settlement_accounting.recovery_acknowledgement
			(tenant_id, acknowledgement_id, receivable_id, response_ref, standing,
			 currency, acknowledged_minor, receivable_minor, acknowledged_at,
			 content_digest, recorded_at)
		 VALUES ('tenant-a', 'a-bad-2', 'receivable-1', 'response-1', 'PARTIALLY_ACCEPTED',
		         'USD', 10000, 10000, now(), 'd', now())`); err == nil {
		t.Fatal("一行「部分接受占满全额」溜进了认可库")
	}
}

func newRecoveryStores(t *testing.T) (
	*adapter.RecoveryReceivables,
	*adapter.RecoveryAcknowledgements,
	bentoapp.Transactor,
	*pgxpool.Pool,
) {
	t.Helper()

	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	receivables, err := adapter.NewRecoveryReceivables(db)
	if err != nil {
		t.Fatalf("构造应追偿库：%v", err)
	}
	acknowledgements, err := adapter.NewRecoveryAcknowledgements(db)
	if err != nil {
		t.Fatalf("构造认可库：%v", err)
	}
	return receivables, acknowledgements, db.Transactor(), pool
}

func formedReceivableRecord(t *testing.T, tenant, id string) ports.ReceivableRecord {
	t.Helper()
	receivable, err := domain.FormRecoveryReceivable(domain.RecoveryReceivableSpec{
		ID:             saValue(t, domain.NewRecoveryReceivableID, id),
		Matter:         saValue(t, domain.NewRecoveryMatterReference, "recovery-matter-1"),
		Responsibility: saValue(t, domain.NewResponsibilityConclusionReference, "responsibility/v1"),
		Counterparty:   saValue(t, domain.NewRecoveryCounterpartyReference, "partner-1"),
		RuleVersion:    saValue(t, domain.NewAmountRuleVersionReference, "amount-rule/v1"),
		LegalEntity:    saValue(t, domain.NewLegalEntityReference, "legal-1"),
		Currency:       saValue(t, domain.NewCurrencyCode, "USD"),
		AmountMinor:    10000,
		FormedAt:       claimAmountFormedAt,
	})
	if err != nil {
		t.Fatalf("构造应追偿：%v", err)
	}
	return ports.ReceivableRecord{
		Key:           ports.ReceivableKey{TenantID: saTenant(t, tenant), Receivable: receivable.ID()},
		ContentDigest: "digest-" + id,
		Receivable:    receivable,
		RecordedAt:    claimAmountFormedAt,
	}
}

func formedAcknowledgementRecord(t *testing.T, tenant, id string, receivable domain.RecoveryReceivable) ports.AcknowledgementRecord {
	t.Helper()
	acknowledgement, err := domain.AcknowledgeRecovery(
		receivable,
		saValue(t, domain.NewAcknowledgementID, id),
		saValue(t, domain.NewCounterpartyResponseReference, "response/v1"),
		domain.ResponsePartiallyAccepted,
		6000,
		acknowledgedAtTS,
	)
	if err != nil {
		t.Fatalf("构造认可：%v", err)
	}
	return ports.AcknowledgementRecord{
		Key:             ports.AcknowledgementKey{TenantID: saTenant(t, tenant), Acknowledgement: acknowledgement.ID()},
		ContentDigest:   "digest-" + id,
		Acknowledgement: acknowledgement,
		RecordedAt:      acknowledgedAtTS,
	}
}
