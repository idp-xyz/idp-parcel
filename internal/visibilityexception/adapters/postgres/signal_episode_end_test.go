package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// Covers: 结束信号发作期落库（迁移 0042）——解除依据、结束时刻与结束人同一笔写下，读面照行转写；已结束的再落一次是零行、
// 先落的依据与结束人不被盖掉；另一个租户拿着同名发作期标识改不动这一行；没结束的发作期与空白的结束人不落。
func TestEndingASignalEpisodeIsWrittenOnceAndReadBack(t *testing.T) {
	fixture := newCaseReviewFixture(t)
	ctx := t.Context()
	tenant := reviewValue(t, domain.NewTenantID, "tenant-a")
	parcel := reviewValue(t, domain.NewTrackedParcelReference, "parcel-1")
	kind := reviewValue(t, domain.NewExceptionSignalKindReference, "STALLED")
	id := reviewValue(t, domain.NewEpisodeID, "ep-1")

	fixture.inTx(t, ctx, func(txCtx context.Context) error {
		return fixture.episodes.SaveRaised(txCtx,
			raisedRecord(t, openedEpisode(t, "ep-1", "parcel-1", "STALLED", factBaseAt), "tenant-a", "parcel-1", "STALLED", domain.ManualReviewRequired))
	})
	load := func() *domain.SignalEpisode {
		t.Helper()
		episode, found, err := fixture.episodes.FindEpisode(ctx, tenant, parcel, kind, id)
		if err != nil || !found {
			t.Fatalf("找回发作期：found=%v err=%v", found, err)
		}
		return episode
	}
	end := func(owner domain.TenantID, basis, by string, at time.Time) (bool, error) {
		t.Helper()
		episode := load()
		if err := episode.End(basis, at); err != nil {
			t.Fatalf("结束：%v", err)
		}
		var saved bool
		err := fixture.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			var saveErr error
			saved, saveErr = fixture.episodes.SaveEnd(txCtx, owner, episode, by)
			return saveErr
		})
		return saved, err
	}

	endedAt := factBaseAt.Add(time.Hour)
	if saved, err := end(reviewValue(t, domain.NewTenantID, "tenant-b"), "SYN-RELEASE/OTHER-TENANT", "https://issuer#mallory", endedAt); err != nil || saved {
		t.Fatalf("另一个租户结束了这一期：saved=%v err=%v", saved, err)
	}
	if _, err := end(tenant, "SYN-RELEASE/FULL-1", "   ", endedAt); err == nil {
		t.Fatal("空白的结束人落了库")
	}
	if saved, err := end(tenant, "SYN-RELEASE/FULL-1", "https://issuer#alice", endedAt); err != nil || !saved {
		t.Fatalf("结束没落成：saved=%v err=%v", saved, err)
	}

	// 已结束的那一行不再接受第二次结束：零行，先落的不变。这里绕开领域（它不让已结束的再结束）直接拿一份还活着的副本去落。
	stale := openedEpisode(t, "ep-1", "parcel-1", "STALLED", factBaseAt)
	if err := stale.End("SYN-RELEASE/LATER", endedAt.Add(time.Minute)); err != nil {
		t.Fatalf("结束副本：%v", err)
	}
	var saved bool
	fixture.inTx(t, ctx, func(txCtx context.Context) error {
		var err error
		saved, err = fixture.episodes.SaveEnd(txCtx, tenant, stale, "https://issuer#bob")
		return err
	})
	if saved {
		t.Fatal("已结束的发作期又被结束了一次")
	}
	fixture.inTx(t, ctx, func(txCtx context.Context) error {
		if _, err := fixture.episodes.SaveEnd(txCtx, tenant, openedEpisode(t, "ep-1", "parcel-1", "STALLED", factBaseAt), "https://issuer#bob"); err == nil {
			t.Error("没结束的发作期落了结束")
		}
		return nil
	})

	standing := load().Snapshot()
	if standing.ReleaseBasis != "SYN-RELEASE/FULL-1" || !standing.EndedAt.Equal(endedAt) {
		t.Fatalf("册上的结束 = %q %s, want 先落的那一份", standing.ReleaseBasis, standing.EndedAt)
	}
	rows, err := rowsOf(fixture.review.ListSignalEpisodes(ctx, tenant, customerscope.All(), 10, firstPage(t, ports.SignalEpisodePages)))
	if err != nil || len(rows) != 1 {
		t.Fatalf("上列发作期册：rows=%d err=%v", len(rows), err)
	}
	if rows[0].ReleaseBasis != "SYN-RELEASE/FULL-1" || rows[0].EndedAt == nil || !rows[0].EndedAt.Equal(endedAt) || rows[0].EndedBy != "https://issuer#alice" {
		t.Fatalf("读面的结束转写变形：%+v", rows[0])
	}
}

// Covers: PBC-08——结束发作期只经框架事务，拿不到事务句柄时答 ErrTransactionRequired，不改用连接池。
func TestEndingASignalEpisodeRefusesToRunOutsideATransaction(t *testing.T) {
	fixture := newCaseReviewFixture(t)
	episode := openedEpisode(t, "ep-1", "parcel-1", "STALLED", factBaseAt)
	if err := episode.End("SYN-RELEASE/FULL-1", factBaseAt.Add(time.Hour)); err != nil {
		t.Fatalf("结束：%v", err)
	}
	if _, err := fixture.episodes.SaveEnd(t.Context(), reviewValue(t, domain.NewTenantID, "tenant-a"), episode, "https://issuer#alice"); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务结束发作期：err = %v, want ErrTransactionRequired", err)
	}
}
