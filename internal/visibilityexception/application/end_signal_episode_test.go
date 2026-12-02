package application_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// endingBook 是结束发作期编排的两只缝合在一起的替身：按标识找回，与落结束。lose 为真时模拟另一个人抢先结束——这一笔
// 不落，册上换成他那一份。
type endingBook struct {
	episode *domain.SignalEpisode
	endedBy string
	findErr error
	saveErr error
	lose    *domain.SignalEpisode
}

func (book *endingBook) FindEpisode(
	_ context.Context, _ domain.TenantID, _ domain.TrackedParcelReference, _ domain.ExceptionSignalKindReference, id domain.EpisodeID,
) (*domain.SignalEpisode, bool, error) {
	if book.findErr != nil {
		return nil, false, book.findErr
	}
	if book.episode == nil || book.episode.ID() != id {
		return nil, false, nil
	}
	// 交回一份副本：编排在它上面作的结束不落库就不该出现在册上。
	copied, err := domain.RehydrateSignalEpisode(book.episode.Snapshot())
	return copied, err == nil, err
}

func (book *endingBook) SaveEnd(_ context.Context, _ domain.TenantID, episode *domain.SignalEpisode, endedBy string) (bool, error) {
	if book.saveErr != nil {
		return false, book.saveErr
	}
	if book.lose != nil {
		book.episode = book.lose
		return false, nil
	}
	book.episode, book.endedBy = episode, endedBy
	return true, nil
}

func openEpisodeForEnding(t *testing.T, at time.Time) *domain.SignalEpisode {
	t.Helper()
	opening := raiseCommand(t, at)
	episode, err := domain.OpenEpisode(mustValue(t, domain.NewEpisodeID, "episode-1"), domain.SignalHit{
		Kind: opening.Kind, Parcel: opening.Parcel, Cause: opening.Cause, Rule: opening.Rule,
		Confidence: opening.Confidence, Basis: opening.Basis, At: opening.HitAt,
	})
	if err != nil {
		t.Fatalf("开发作期：%v", err)
	}
	return episode
}

// Covers: 结束信号发作期（UC-VE-005 的信号半边）——凭解除依据结束一期活跃的发作期，结束时刻取服务端时钟、结束人取
// 认证出的操作者；已结束的再结束答已结束并交回先落的那一份，不改依据；指名的那一期不在册答不在册；没给依据、或时钟早于
// 最后一次命中不受理；册读写不动答未形成答案；另一个人抢先结束时交回他落下的那一份。
func TestEndingASignalEpisode(t *testing.T) {
	openedAt := time.Date(2026, 12, 1, 7, 21, 14, 0, time.UTC)
	endedAt := openedAt.Add(3 * time.Minute)
	opening := raiseCommand(t, openedAt)
	command := application.EndSignalEpisodeCommand{
		TenantID: opening.TenantID, Parcel: opening.Parcel, Kind: opening.Kind,
		Episode:      mustValue(t, domain.NewEpisodeID, "episode-1"),
		ReleaseBasis: "  SYN-RELEASE/FULL-1  ",
		Operator:     "https://issuer#alice",
	}
	handle := func(book *endingBook, at time.Time, command application.EndSignalEpisodeCommand) application.EndSignalEpisodeResult {
		t.Helper()
		handler, err := application.NewEndSignalEpisodeHandler(application.EndSignalEpisodeDeps{
			Episodes: book, Endings: book, Clock: fixedClock{at: at},
		})
		if err != nil {
			t.Fatalf("装配：%v", err)
		}
		result, err := handler.Handle(t.Context(), command)
		if err != nil {
			t.Fatalf("编排报错：%v", err)
		}
		return result
	}

	book := &endingBook{episode: openEpisodeForEnding(t, openedAt)}
	ended := handle(book, endedAt, command)
	basis, at, present := ended.Ending()
	if ended.Outcome() != application.SignalEpisodeEnded || !present || basis != "SYN-RELEASE/FULL-1" || !at.Equal(endedAt) {
		t.Fatalf("结束 = %s 依据 %q 时刻 %s, want ENDED、去掉首尾空白的依据、服务端时钟", ended.Outcome(), basis, at)
	}
	if book.episode.Active() || book.endedBy != "https://issuer#alice" {
		t.Fatalf("册上没落成结束或结束人不对：active=%v endedBy=%q", book.episode.Active(), book.endedBy)
	}

	again := command
	again.ReleaseBasis = "SYN-RELEASE/ANOTHER"
	repeated := handle(book, endedAt.Add(time.Hour), again)
	if basis, at, _ := repeated.Ending(); repeated.Outcome() != application.SignalEpisodeAlreadyEnded || basis != "SYN-RELEASE/FULL-1" || !at.Equal(endedAt) {
		t.Fatalf("再结束 = %s 依据 %q, want ALREADY_ENDED 并交回先落的那一份", repeated.Outcome(), basis)
	}

	other := command
	other.Episode = mustValue(t, domain.NewEpisodeID, "episode-9")
	if got := handle(&endingBook{episode: openEpisodeForEnding(t, openedAt)}, endedAt, other); got.Outcome() != application.SignalEpisodeNotFound {
		t.Fatalf("指名不在册的一期 = %s, want NOT_FOUND", got.Outcome())
	}

	blank := command
	blank.ReleaseBasis = "   "
	if got := handle(&endingBook{episode: openEpisodeForEnding(t, openedAt)}, endedAt, blank); got.Outcome() != application.SignalEpisodeEndNotAccepted {
		t.Fatalf("没给依据 = %s, want NOT_ACCEPTED", got.Outcome())
	}
	if got := handle(&endingBook{episode: openEpisodeForEnding(t, openedAt)}, openedAt.Add(-time.Second), command); got.Outcome() != application.SignalEpisodeEndNotAccepted {
		t.Fatalf("时钟早于最后一次命中 = %s, want NOT_ACCEPTED", got.Outcome())
	}

	for name, broken := range map[string]*endingBook{
		"找回读不动":  {episode: openEpisodeForEnding(t, openedAt), findErr: errors.New("down")},
		"落结束写不动": {episode: openEpisodeForEnding(t, openedAt), saveErr: errors.New("down")},
	} {
		if got := handle(broken, endedAt, command); got.Outcome() != application.SignalEpisodeEndUndecided {
			t.Fatalf("%s = %s, want UNDECIDED", name, got.Outcome())
		}
	}

	winner := openEpisodeForEnding(t, openedAt)
	if err := winner.End("SYN-RELEASE/WINNER", endedAt.Add(-time.Second)); err != nil {
		t.Fatalf("先结束的那一份：%v", err)
	}
	raced := handle(&endingBook{episode: openEpisodeForEnding(t, openedAt), lose: winner}, endedAt, command)
	if basis, _, _ := raced.Ending(); raced.Outcome() != application.SignalEpisodeAlreadyEnded || basis != "SYN-RELEASE/WINNER" {
		t.Fatalf("被抢先 = %s 依据 %q, want ALREADY_ENDED 并交回先落的依据", raced.Outcome(), basis)
	}
}
