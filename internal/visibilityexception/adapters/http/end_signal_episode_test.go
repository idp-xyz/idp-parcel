package visibilityhttp_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	visibilityhttp "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/http"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// episodeBookStub 是端点测试里的发作期册：一期活跃的发作期，按标识找回、落结束。端点驱动真实编排，替身只在端口层。
type episodeBookStub struct {
	episode *domain.SignalEpisode
	endedBy string
}

func (stub *episodeBookStub) FindEpisode(
	_ context.Context, _ domain.TenantID, parcel domain.TrackedParcelReference, kind domain.ExceptionSignalKindReference, id domain.EpisodeID,
) (*domain.SignalEpisode, bool, error) {
	snapshot := stub.episode.Snapshot()
	if snapshot.ID != id || snapshot.Parcel != parcel || snapshot.Kind != kind {
		return nil, false, nil
	}
	copied, err := domain.RehydrateSignalEpisode(snapshot)
	return copied, err == nil, err
}

func (stub *episodeBookStub) SaveEnd(_ context.Context, _ domain.TenantID, episode *domain.SignalEpisode, endedBy string) (bool, error) {
	stub.episode, stub.endedBy = episode, endedBy
	return true, nil
}

// Covers: 结束信号发作期的运营决定口（UC-VE-005 的信号半边）——按它自己那一种决定认证；结束落了答 201 并交回解除依据与
// 结束时刻，结束人取认证出的操作者；再结束答 200 已结束、交回先落的依据；指名别的包裹答 200 不在册；没令牌 401；载荷多带
// 一格（自报结束人）或标识立不起来 400。
func TestTheSignalEpisodeEndFaceEndsUnderItsOwnDecisionKind(t *testing.T) {
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	openedAt := time.Date(2026, 11, 13, 1, 0, 0, 0, time.UTC)
	parcel, err := domain.NewTrackedParcelReference("SYN-PARCEL-1")
	must(err)
	kind, err := domain.NewExceptionSignalKindReference("DEPARTURE_GATE_BLOCKED")
	must(err)
	fact, err := domain.NewSourceFactReference("movement-fact/SYN-PARCEL-1/SYN-MOVE-1")
	must(err)
	cause, err := domain.SourceFactCausalCondition(domain.SourceTransportFulfillment, fact)
	must(err)
	rule, err := domain.NewSignalRuleVersionReference("SYN-RULE/v1")
	must(err)
	confidence, err := domain.NewConfidenceReference("SOURCE_CONFIRMED")
	must(err)
	version, err := domain.NewSourceFactVersion("v1")
	must(err)
	id, err := domain.NewEpisodeID("EPS-1")
	must(err)
	episode, err := domain.OpenEpisode(id, domain.SignalHit{
		Kind: kind, Parcel: parcel, Cause: cause, Rule: rule, Confidence: confidence,
		Basis: []domain.SignalFactBasis{{Source: domain.SourceTransportFulfillment, Fact: fact, Version: version}}, At: openedAt,
	})
	must(err)

	book := &episodeBookStub{episode: episode}
	handler, err := application.NewEndSignalEpisodeHandler(application.EndSignalEpisodeDeps{Episodes: book, Endings: book, Clock: caseClock{}})
	must(err)
	var asked []visibilityhttp.OperatorDecision
	intake, err := visibilityhttp.NewOperatorDecisionIntake(caseDecisionAuthenticator{asked: &asked})
	must(err)
	endpoint := visibilityhttp.NewEndSignalEpisodeEndpoint(intake, handler)

	type answer struct {
		Outcome      string `json:"outcome"`
		ReleaseBasis string `json:"releaseBasis"`
		EndedAt      string `json:"endedAt"`
	}
	serve := func(token, body string) (int, answer) {
		t.Helper()
		status, raw := serveRaw(t, endpoint, token, body)
		var decoded answer
		if err := json.Unmarshal(raw, &decoded); err != nil {
			t.Fatalf("响应不是 JSON：%v（%s）", err, raw)
		}
		return status, decoded
	}
	payload := func(parcel, basis string) string {
		raw, _ := json.Marshal(map[string]string{"parcel": parcel, "signalKind": "DEPARTURE_GATE_BLOCKED", "episodeId": "EPS-1", "releaseBasis": basis})
		return string(raw)
	}

	if status, _ := serve("", payload("SYN-PARCEL-1", "SYN-RELEASE/FULL-1")); status != http.StatusUnauthorized {
		t.Fatalf("没令牌 = %d, want 401", status)
	}
	if status, _ := serveRaw(t, endpoint, "token", `{"parcel":"SYN-PARCEL-1","signalKind":"DEPARTURE_GATE_BLOCKED","episodeId":"EPS-1","releaseBasis":"x","endedBy":"mallory"}`); status != http.StatusBadRequest {
		t.Fatalf("自报结束人 = %d, want 400", status)
	}
	if status, _ := serveRaw(t, endpoint, "token", payload(" ", "x")); status != http.StatusBadRequest {
		t.Fatalf("包裹立不起来 = %d, want 400", status)
	}
	if status, got := serve("token", payload("SYN-PARCEL-OTHER", "SYN-RELEASE/FULL-1")); status != http.StatusOK || got.Outcome != "NOT_FOUND" {
		t.Fatalf("指名别的包裹 = %d %+v, want 200 NOT_FOUND", status, got)
	}

	status, got := serve("token", payload("SYN-PARCEL-1", "SYN-RELEASE/FULL-1"))
	if status != http.StatusCreated || got.Outcome != "ENDED" || got.ReleaseBasis != "SYN-RELEASE/FULL-1" || got.EndedAt != "2026-11-13T02:00:00Z" {
		t.Fatalf("结束 = %d %+v, want 201 ENDED 带依据与服务端时刻", status, got)
	}
	if book.endedBy != "https://issuer#alice" {
		t.Fatalf("结束人 = %q, want 认证出的操作者", book.endedBy)
	}
	status, got = serve("token", payload("SYN-PARCEL-1", "SYN-RELEASE/ANOTHER"))
	if status != http.StatusOK || got.Outcome != "ALREADY_ENDED" || got.ReleaseBasis != "SYN-RELEASE/FULL-1" {
		t.Fatalf("再结束 = %d %+v, want 200 ALREADY_ENDED 带先落的依据", status, got)
	}
	for _, decision := range asked {
		if decision != visibilityhttp.OperatorDecisionSignalEpisodeEnd {
			t.Fatalf("按 %s 认证了结束发作期", decision)
		}
	}
}
