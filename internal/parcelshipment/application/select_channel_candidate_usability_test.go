package application_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件证「此刻不能用的候选先出局，再由剩下的比价」：停用的渠道哪怕价最低也不参选，别的渠道照样选得出；出局的因由照记进决定。

type stubUsability struct {
	unusable map[domain.ChannelCandidateID]domain.ChannelCostUnavailability
	err      error
}

func (stub stubUsability) UnusableChannelCandidates(
	_ context.Context,
	_ ports.ChannelSelectionQuery,
	_ []domain.ChannelCandidateID,
) (map[domain.ChannelCandidateID]domain.ChannelCostUnavailability, error) {
	return stub.unusable, stub.err
}

// askedCosts 只给被问到的候选作答，并记下问了谁；没登价的答一个错误，好让「不该问却问了」露出来。
type askedCosts struct {
	costs map[domain.ChannelCandidateID]domain.ChannelCandidateCost
	asked *[][]domain.ChannelCandidateID
}

func (stub askedCosts) ChannelCandidateCosts(
	_ context.Context,
	_ ports.ChannelSelectionQuery,
	candidates []domain.ChannelCandidateID,
) ([]domain.ChannelCandidateCost, error) {
	*stub.asked = append(*stub.asked, candidates)
	costs := make([]domain.ChannelCandidateCost, 0, len(candidates))
	for _, candidate := range candidates {
		cost, found := stub.costs[candidate]
		if !found {
			return nil, errors.New("问了一个不该取成本的候选：" + candidate.String())
		}
		costs = append(costs, cost)
	}
	return costs, nil
}

func usabilityDeps(t *testing.T, unusable map[domain.ChannelCandidateID]domain.ChannelCostUnavailability, costs ...domain.ChannelCandidateCost) (application.SelectChannelCandidateDeps, *stubDecisionRegistry, *[][]domain.ChannelCandidateID) {
	t.Helper()
	deps, registry := recordingDeps(t)
	deps.Assembly = stubAssembly{candidates: []domain.ChannelCandidateID{
		selectionCandidate(t, "cand-a"), selectionCandidate(t, "cand-b"), selectionCandidate(t, "cand-c"),
	}}
	priced := map[domain.ChannelCandidateID]domain.ChannelCandidateCost{}
	for _, cost := range costs {
		priced[cost.Candidate()] = cost
	}
	asked := &[][]domain.ChannelCandidateID{}
	deps.Costs = askedCosts{costs: priced, asked: asked}
	deps.Usability = stubUsability{unusable: unusable}
	return deps, registry, asked
}

func TestAnUnusableCandidateLeavesTheComparisonToTheOthers(t *testing.T) {
	t.Parallel()

	// cand-a 停用、cand-c 授权撤销；只有 cand-b 有价，也只该问它。
	deps, registry, asked := usabilityDeps(t, map[domain.ChannelCandidateID]domain.ChannelCostUnavailability{
		selectionCandidate(t, "cand-a"): domain.ChannelNotOffered,
		selectionCandidate(t, "cand-c"): domain.ChannelAccountUseNotInForce,
	}, selectionPricedCost(t, "cand-b", "12.00"))

	result, err := application.NewSelectChannelCandidateHandler(deps).Select(context.Background(), selectionQuery(t))
	if err != nil {
		t.Fatalf("择优：%v", err)
	}
	selected, present := result.Selected()
	if result.Outcome() != application.ChannelSelectionSelected || !present || selected.Candidate() != selectionCandidate(t, "cand-b") {
		t.Fatalf("结果 = %s %+v，want 选中 cand-b", result.Outcome(), selected)
	}
	if len(*asked) != 1 || len((*asked)[0]) != 1 || (*asked)[0][0] != selectionCandidate(t, "cand-b") {
		t.Fatalf("取成本问了 %v，want 只问 cand-b", *asked)
	}
	if len(registry.appended) != 1 {
		t.Fatalf("决定记了 %d 条，want 1", len(registry.appended))
	}
	// 逐候选结果的次序与装配出的一致，不因先出局的排到一边。
	want := []struct {
		candidate string
		exclusion domain.ChannelCostUnavailability
	}{{"cand-a", domain.ChannelNotOffered}, {"cand-b", domain.ChannelCostUnavailabilityInvalid}, {"cand-c", domain.ChannelAccountUseNotInForce}}
	results := registry.appended[0].Results()
	if len(results) != len(want) {
		t.Fatalf("逐候选结果 %d 条，want %d", len(results), len(want))
	}
	for index, expected := range want {
		exclusion, _ := results[index].Exclusion()
		if results[index].Candidate().String() != expected.candidate || exclusion != expected.exclusion {
			t.Fatalf("第 %d 个 = %s %s，want %s %s", index, results[index].Candidate(), exclusion, expected.candidate, expected.exclusion)
		}
	}
}

func TestNoUsableCandidateConcludesWithoutAskingForCosts(t *testing.T) {
	t.Parallel()

	deps, registry, asked := usabilityDeps(t, map[domain.ChannelCandidateID]domain.ChannelCostUnavailability{
		selectionCandidate(t, "cand-a"): domain.ChannelNotOffered,
		selectionCandidate(t, "cand-b"): domain.ChannelNotOffered,
		selectionCandidate(t, "cand-c"): domain.ChannelAgreementNotInForce,
	})

	result, err := application.NewSelectChannelCandidateHandler(deps).Select(context.Background(), selectionQuery(t))
	if err != nil {
		t.Fatalf("择优：%v", err)
	}
	if result.Outcome() != application.ChannelSelectionNoQualifiedCandidate || len(registry.appended) != 1 {
		t.Fatalf("结果 = %s、决定 %d 条，want 无人参选且记一条", result.Outcome(), len(registry.appended))
	}
	if len(*asked) != 0 {
		t.Fatalf("一个能用的都没有，却去取了成本：%v", *asked)
	}
}

func TestASelectionStopsWhenUsabilityCannotBeRead(t *testing.T) {
	t.Parallel()

	deps, registry, asked := usabilityDeps(t, nil)
	unreadable := errors.New("登记册读不动")
	deps.Usability = stubUsability{err: unreadable}

	if _, err := application.NewSelectChannelCandidateHandler(deps).Select(context.Background(), selectionQuery(t)); !errors.Is(err, unreadable) {
		t.Fatalf("err = %v，want 原样上抛", err)
	}
	if len(registry.appended) != 0 || len(*asked) != 0 {
		t.Fatal("能不能用都没读到，却接着往下比了")
	}
}
