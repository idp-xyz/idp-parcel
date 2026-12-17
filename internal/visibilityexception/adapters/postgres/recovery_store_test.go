package postgres_test

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	adapter "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// 本文件对真实 PostgreSQL 证追偿库：一项走过的每一步原样往返、先前各笔不改写、同一件包裹同一家同一种损失同时只有一项、对方的定论与答复
// 同一笔事务进 Outbox。

// openedMatter 立一项刚开始追的，正式索赔的期限在十四天后。caseID 空即没有关联案件。
func openedMatter(t *testing.T, id, parcel, counterparty, kind, caseID string) *domain.RecoveryMatter {
	t.Helper()
	spec := domain.RecoveryMatterSpec{
		ID:           claimValue(t, domain.NewRecoveryMatterID, id),
		Parcel:       claimValue(t, domain.NewTrackedParcelReference, parcel),
		Kind:         claimValue(t, domain.NewClaimKindReference, kind),
		Counterparty: claimValue(t, domain.NewCounterpartyReference, counterparty),
		Agreement:    claimValue(t, domain.NewLiabilityBasisReference, "SYN-AGREEMENT-1/v2"),
		LegalEntity:  claimValue(t, domain.NewLegalEntityReference, "entity-1"),
		OpenedBy:     "SYN-OPERATOR-1",
		OpenedAt:     claimBaseAt,
	}
	if caseID != "" {
		spec.Case = claimValue(t, domain.NewCaseID, caseID)
	}
	matter, err := domain.OpenRecoveryMatter(spec)
	if err != nil {
		t.Fatalf("立追偿：%v", err)
	}
	recoveryStep(t, matter.SetDeadline(domain.RecoveryDeadline{
		Kind: domain.FormalAssertion, At: claimBaseAt.Add(14 * 24 * time.Hour), MetBy: domain.RecoveryCountsWhenDelivered,
		Source: domain.RecoveryDeadlineFromAgreement, Basis: "SYN-AGREEMENT-1/v2", Start: domain.RecoveryStartsFromService,
		StartedAt: claimBaseAt, Days: 14, RecordedBy: "SYN-OPERATOR-1", RecordedAt: claimBaseAt,
	}))
	return matter
}

func recoveryStep(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatalf("办追偿的一步：%v", err)
	}
}

// recoveryFarAlong 把一项一路办到对方部分认可、收到一部分：每一种记录至少一笔，可缺的几格有的填有的空。
func recoveryFarAlong(t *testing.T, matter *domain.RecoveryMatter) {
	t.Helper()
	at := func(hours int) time.Time { return claimBaseAt.Add(time.Duration(hours) * time.Hour) }
	recoveryStep(t, matter.SetDeadline(domain.RecoveryDeadline{
		Kind: domain.FormalAssertion, At: at(24 * 30), Source: domain.RecoveryDeadlineExtended, Basis: "对方回函 SYN-REPLY-1",
		RecordedBy: "SYN-OPERATOR-1", RecordedAt: at(1),
	}))
	for _, action := range []domain.RecoveryAction{
		{Kind: domain.PreliminaryNotice, Milestone: domain.RecoverySubmissionFailed, Channel: "邮件", Content: "丢件通知", OccurredAt: at(1)},
		{Kind: domain.PreliminaryNotice, Milestone: domain.RecoverySubmitted, Channel: "邮件", Reference: "SYN-MAIL-2", Content: "丢件通知", OccurredAt: at(2)},
		{Kind: domain.FormalAssertion, Milestone: domain.RecoverySubmitted, Channel: "对方门户", Reference: "SYN-CASE-77", Content: "索赔函与发票", OccurredAt: at(3)},
		{Kind: domain.FormalAssertion, Attempt: 1, Milestone: domain.RecoveryDelivered, OccurredAt: at(4)},
	} {
		action.RecordedBy, action.RecordedAt = "SYN-OPERATOR-1", at(5)
		recoveryStep(t, matter.RecordAction(action))
	}
	recoveryStep(t, matter.RecordResponse(domain.RecoveryResponse{
		Answer: domain.RecoveryMoreInformation, Reference: "SYN-REPLY-2", Note: "要发票原件", ReplyBy: at(48),
		RespondedAt: at(6), RecordedBy: "SYN-OPERATOR-2", RecordedAt: at(7),
	}))
	recoveryStep(t, matter.LearnAmount(domain.RecoveryAmount{Sequence: 2, Currency: "USD", TotalMinor: 5000, DecidedAt: at(8)}))
	recoveryStep(t, matter.RecordResponse(domain.RecoveryResponse{
		Answer: domain.RecoveryPartiallyAccepted, Reference: "SYN-REPLY-3", AcceptedMinor: 3000,
		RespondedAt: at(9), RecordedBy: "SYN-OPERATOR-2", RecordedAt: at(10),
	}))
	recoveryStep(t, matter.LearnCollection(domain.RecoveryCollection{AmountMinor: 1000, AsOf: at(11)}))
}

func (fixture *claimRecoveryFixture) openRecovery(t *testing.T, tenant string, matter *domain.RecoveryMatter) ports.RecoverySaveOutcome {
	t.Helper()
	var outcome ports.RecoverySaveOutcome
	fixture.inTx(t, t.Context(), func(ctx context.Context) error {
		var err error
		outcome, err = fixture.recoveries.Open(ctx, claimValue(t, domain.NewTenantID, tenant), matter)
		return err
	})
	return outcome
}

func TestARecoveryComesBackExactlyAsItWasRecorded(t *testing.T) {
	fixture := newClaimRecoveryFixture(t)
	ctx, tenant := t.Context(), claimValue(t, domain.NewTenantID, "tenant-a")
	matter := openedMatter(t, "recovery-1", "parcel-1", "supplier-1", "LOSS", "case-1")
	if outcome := fixture.openRecovery(t, "tenant-a", matter); outcome != ports.RecoverySaved {
		t.Fatalf("立项 = %d", outcome)
	}
	recoveryFarAlong(t, matter)
	fixture.inTx(t, ctx, func(txCtx context.Context) error { return fixture.recoveries.Save(txCtx, tenant, matter) })

	reread, found, err := fixture.recoveries.Find(ctx, tenant, matter.ID())
	if err != nil || !found {
		t.Fatalf("读回：%v %v", found, err)
	}
	if !reflect.DeepEqual(reread, matter) {
		t.Fatalf("读回来的不是同一项：\n got %+v\nwant %+v", reread, matter)
	}

	// 先前各笔不改写：册上那一笔被人另外动过，再保存一次也不盖回去。
	if _, err := fixture.pool.Exec(ctx, `UPDATE visibility_exception.recovery_action SET reference = 'SYN-KEPT' WHERE number = 2`); err != nil {
		t.Fatal(err)
	}
	fixture.inTx(t, ctx, func(txCtx context.Context) error { return fixture.recoveries.Save(txCtx, tenant, matter) })
	if reread, _, err = fixture.recoveries.Find(ctx, tenant, matter.ID()); err != nil || reread.Actions()[1].Reference != "SYN-KEPT" {
		t.Fatalf("保存改写了先前的一笔：%v", err)
	}

	if _, found, err := fixture.recoveries.Find(ctx, claimValue(t, domain.NewTenantID, "tenant-b"), matter.ID()); err != nil || found {
		t.Fatalf("另一个租户读到了：%v %v", found, err)
	}
	if listed, err := fixture.recoveries.ListOfParcel(ctx, tenant, matter.Parcel()); err != nil || len(listed) != 1 || listed[0].ID() != matter.ID() {
		t.Fatalf("包裹名下的追偿 = %v %v", listed, err)
	}
}

// 同一件包裹、同一家、同一种损失同时只追一项：撞上时事务照样可用，别的家、别的损失不受影响；结束之后可以另立。
func TestOnlyOneOpenRecoveryPerSupplierAndLoss(t *testing.T) {
	fixture := newClaimRecoveryFixture(t)
	ctx, tenant := t.Context(), claimValue(t, domain.NewTenantID, "tenant-a")
	first := openedMatter(t, "recovery-1", "parcel-1", "supplier-1", "LOSS", "")
	fixture.openRecovery(t, "tenant-a", first)

	fixture.inTx(t, ctx, func(txCtx context.Context) error {
		outcome, err := fixture.recoveries.Open(txCtx, tenant, openedMatter(t, "recovery-2", "parcel-1", "supplier-1", "LOSS", ""))
		if err != nil || outcome != ports.RecoveryAlreadyOpen {
			t.Fatalf("同一项再立 = %d %v", outcome, err)
		}
		_, found, err := fixture.recoveries.Lock(txCtx, tenant, first.ID())
		if err != nil || !found {
			t.Fatalf("撞上之后事务用不了了：%v %v", found, err)
		}
		return nil
	})
	for id, matter := range map[string]*domain.RecoveryMatter{
		"别的一家":   openedMatter(t, "recovery-3", "parcel-1", "supplier-2", "LOSS", ""),
		"别的损失":   openedMatter(t, "recovery-4", "parcel-1", "supplier-1", "DAMAGE", ""),
		"别的一件包裹": openedMatter(t, "recovery-5", "parcel-2", "supplier-1", "LOSS", ""),
	} {
		if outcome := fixture.openRecovery(t, "tenant-a", matter); outcome != ports.RecoverySaved {
			t.Errorf("%s = %d", id, outcome)
		}
	}

	recoveryStep(t, first.Close(domain.RecoveryClosure{Reason: "立错了", ClosedBy: "SYN-OPERATOR-1", ClosedAt: claimBaseAt.Add(time.Hour)}))
	fixture.inTx(t, ctx, func(txCtx context.Context) error { return fixture.recoveries.Save(txCtx, tenant, first) })
	if outcome := fixture.openRecovery(t, "tenant-a", openedMatter(t, "recovery-6", "parcel-1", "supplier-1", "LOSS", "")); outcome != ports.RecoverySaved {
		t.Fatalf("结束之后另立 = %d", outcome)
	}
	if listed, err := fixture.recoveries.ListOfParcel(ctx, tenant, first.Parcel()); err != nil || len(listed) != 4 {
		t.Fatalf("包裹名下 = %d %v", len(listed), err)
	}
}

// 没立过的一项存不进去；没有事项的动作库也不收。
func TestARecoveryStepNeedsItsMatter(t *testing.T) {
	fixture := newClaimRecoveryFixture(t)
	if err := fixture.transactor.WithinTransaction(t.Context(), func(ctx context.Context) error {
		return fixture.recoveries.Save(ctx, claimValue(t, domain.NewTenantID, "tenant-a"), openedMatter(t, "recovery-9", "parcel-1", "supplier-1", "LOSS", ""))
	}); err == nil {
		t.Fatal("没立过的一项也存下了")
	}
	if _, err := fixture.pool.Exec(t.Context(),
		`INSERT INTO visibility_exception.recovery_action
			(tenant_id, matter_id, number, kind, attempt, milestone, channel, content, occurred_at, recorded_by, recorded_at)
		 VALUES ('tenant-a', 'recovery-ghost', 1, 'PRELIMINARY_NOTICE', 1, 'SUBMITTED', '邮件', '通知', now(), 'o', now())`); err == nil {
		t.Fatal("没有事项的动作被库接受了")
	}
}

// 对方的定论交给结算：同一次答复重放是同一封，后一次定论是另一封；同一项的各封排在一个分区里。还没有定论不交。
func TestAVerdictIsHandedToSettlementOnce(t *testing.T) {
	fixture := newClaimRecoveryFixture(t)
	db, err := bentopg.NewDB(fixture.pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		t.Fatal(err)
	}
	handoff, err := adapter.NewOutboxRecoveryResponseHandoff(db, store)
	if err != nil {
		t.Fatal(err)
	}
	tenant := claimValue(t, domain.NewTenantID, "tenant-a")
	matter := openedMatter(t, "recovery-1", "parcel-1", "supplier-1", "LOSS", "")
	if err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
		return handoff.HandOffRecoveryResponse(ctx, tenant, matter)
	}); err == nil {
		t.Fatal("没有定论也交出去了")
	}
	recoveryFarAlong(t, matter)
	for range 2 {
		recoveryStep(t, db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
			return handoff.HandOffRecoveryResponse(ctx, tenant, matter)
		}))
	}
	recoveryStep(t, matter.RecordResponse(domain.RecoveryResponse{
		Answer: domain.RecoveryAccepted, Reference: "SYN-REPLY-4", RespondedAt: claimBaseAt.Add(20 * time.Hour),
		RecordedBy: "SYN-OPERATOR-2", RecordedAt: claimBaseAt.Add(21 * time.Hour),
	}))
	if err := handoff.HandOffRecoveryResponse(t.Context(), tenant, matter); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("没有事务也交出去了：%v", err)
	}
	recoveryStep(t, db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
		return handoff.HandOffRecoveryResponse(ctx, tenant, matter)
	}))

	rows, err := fixture.pool.Query(t.Context(), `SELECT partition_key, payload FROM bento.outbox ORDER BY occurred_at`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var bodies []map[string]any
	for rows.Next() {
		var partition string
		var payload []byte
		if err := rows.Scan(&partition, &payload); err != nil {
			t.Fatal(err)
		}
		if partition != "tenant-a/recovery-1" {
			t.Errorf("分区 = %s", partition)
		}
		body := map[string]any{}
		if err := json.Unmarshal(payload, &body); err != nil {
			t.Fatal(err)
		}
		bodies = append(bodies, body)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if len(bodies) != 2 {
		t.Fatalf("交出 %d 封，want 2", len(bodies))
	}
	want := map[string]any{
		"tenantId": "tenant-a", "matter": "recovery-1", "parcel": "parcel-1", "counterparty": "supplier-1", "legalEntity": "entity-1",
		"response": 2.0, "answer": "PARTIALLY_ACCEPTED", "reference": "SYN-REPLY-3", "currency": "USD", "acceptedMinor": 3000.0,
		"amountSequence": 2.0, "respondedAt": claimBaseAt.Add(9 * time.Hour).Format(time.RFC3339Nano),
	}
	if !reflect.DeepEqual(bodies[0], want) {
		t.Errorf("第一封 = %v\nwant %v", bodies[0], want)
	}
	if bodies[1]["answer"] != "ACCEPTED" || bodies[1]["acceptedMinor"] != 5000.0 || bodies[1]["response"] != 3.0 {
		t.Errorf("第二封 = %v", bodies[1])
	}
}
