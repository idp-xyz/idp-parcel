package domain_test

import (
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

func decisionForParcel(t *testing.T, parcel string, costs ...domain.ChannelCandidateCost) domain.ChannelSelectionDecision {
	t.Helper()
	spec := selectionDecisionSpec(t, costs...)
	if parcel != "" {
		spec.Parcel = mustValue(t, domain.NewDeclaredParcelID, parcel)
	}
	decision, err := domain.FormChannelSelectionDecision(spec)
	if err != nil {
		t.Fatalf("形成决定：%v", err)
	}
	return decision
}

// Covers: dox/contexts/parcel-shipment.md「渠道并列裁决」并列的去向——此后建成了覆盖这件包裹的面单交易即已建立，压过
// 又比过一次；只是又比过一次即被更新的一条取代；两样都没有才等人裁；没记包裹的判不出，仍算在等人裁的清单上；结论不是
// 并列的决定谈不上去向。
func TestATiedDecisionStandsByWhatHappenedAfterIt(t *testing.T) {
	t.Parallel()

	tied := decisionForParcel(t, "DPCL-1", pricedCost(t, "cand-a", "10.00"), pricedCost(t, "cand-b", "10.00"))
	if parcel, recorded := tied.Parcel(); !recorded || parcel.String() != "DPCL-1" {
		t.Fatalf("决定应记下包裹：%v/%v", parcel, recorded)
	}
	for _, row := range []struct {
		superseded, established bool
		want                    domain.ChannelTieStanding
		awaited                 bool
	}{
		{false, false, domain.ChannelTieAwaiting, true},
		{true, false, domain.ChannelTieSuperseded, false},
		{false, true, domain.ChannelTieEstablished, false},
		{true, true, domain.ChannelTieEstablished, false},
	} {
		got, err := domain.JudgeChannelTieStanding(tied, row.superseded, row.established)
		if err != nil || got != row.want || got.StillAwaited() != row.awaited || got.String() == "" {
			t.Fatalf("superseded=%v established=%v → %s（awaited=%v, err=%v），want %s",
				row.superseded, row.established, got, got.StillAwaited(), err, row.want)
		}
	}

	unrecorded := decisionForParcel(t, "", pricedCost(t, "cand-a", "10.00"), pricedCost(t, "cand-b", "10.00"))
	if _, recorded := unrecorded.Parcel(); recorded {
		t.Fatal("没给包裹的决定不该说自己记了")
	}
	for _, established := range []bool{false, true} {
		got, err := domain.JudgeChannelTieStanding(unrecorded, true, established)
		if err != nil || got != domain.ChannelTieUntraceable || !got.StillAwaited() {
			t.Fatalf("没记包裹的应判不出且仍算等人裁：%s %v", got, err)
		}
	}

	selected := decisionForParcel(t, "DPCL-1", pricedCost(t, "cand-a", "8.00"), pricedCost(t, "cand-b", "9.00"))
	if _, err := domain.JudgeChannelTieStanding(selected, false, false); !errors.Is(err, domain.ErrChannelTieStandingWithoutTie) {
		t.Fatalf("选出唯一者的决定谈不上去向：%v", err)
	}

	// 没选出的决定同一套去向：补齐之后重出面单建成了交易即已建立，又比过一次即被取代，两样都没有才还等人办。
	unselected := decisionForParcel(t, "DPCL-1",
		unpriceableCost(t, "cand-a", domain.ChannelCostPendingEvidence), unpriceableCost(t, "cand-b", domain.ChannelCostConflict))
	if unselected.Conclusion() != domain.ChannelSelectionConcludedNoneQualified {
		t.Fatalf("夹具应是没选出：%s", unselected.Conclusion())
	}
	for _, row := range []struct {
		superseded, established bool
		want                    domain.ChannelTieStanding
	}{
		{false, false, domain.ChannelTieAwaiting},
		{true, false, domain.ChannelTieSuperseded},
		{false, true, domain.ChannelTieEstablished},
	} {
		if got, err := domain.JudgeChannelTieStanding(unselected, row.superseded, row.established); err != nil || got != row.want {
			t.Fatalf("没选出 superseded=%v established=%v → %s %v，want %s", row.superseded, row.established, got, err, row.want)
		}
	}
}

// Covers: 读回的决定带着落库时记的包裹；旧行没有这一格，读回即没记。
func TestARehydratedDecisionKeepsItsParcel(t *testing.T) {
	t.Parallel()

	tied := decisionForParcel(t, "DPCL-1", pricedCost(t, "cand-a", "10.00"), pricedCost(t, "cand-b", "10.00"))
	spec := rehydrationSpecOf(t, tied)
	back, err := domain.RehydrateChannelSelectionDecision(spec)
	if err != nil {
		t.Fatalf("读回：%v", err)
	}
	if parcel, recorded := back.Parcel(); !recorded || parcel.String() != "DPCL-1" {
		t.Fatalf("读回的决定应带包裹：%v/%v", parcel, recorded)
	}
	spec.Parcel = domain.DeclaredParcelID{}
	old, err := domain.RehydrateChannelSelectionDecision(spec)
	if err != nil {
		t.Fatalf("读回没记包裹的旧行：%v", err)
	}
	if _, recorded := old.Parcel(); recorded {
		t.Fatal("旧行没有包裹，读回不该说记了")
	}
}
