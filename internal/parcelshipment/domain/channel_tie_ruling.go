package domain

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

// 本文件是「渠道并列裁决」：一次择优在最低价上并列、选不出唯一一条时，由授权的人点名并列中的一条。
//
// 裁决挂在一条结论为并列的择优决定上，不改那条决定——决定照实记的是「比出来并列」，裁决另成一条「谁、凭什么、点了哪
// 一条」。点名的必须是那条决定上并列的候选之一：点一个落选或出局的候选，等于绕开比较让人直接指定渠道。

var (
	// ErrInvalidChannelTieRuling 说裁决的内容立不起来：缺依据、缺裁决的人或时刻。
	ErrInvalidChannelTieRuling = errors.New("parcel shipment: invalid channel tie ruling")
	// ErrChannelTieRulingWithoutTie 说所指的那条决定的结论不是并列，没有可裁的东西。
	ErrChannelTieRulingWithoutTie = errors.New("parcel shipment: the channel selection decision is not tied")
	// ErrChannelTieRulingCandidateNotTied 说点名的候选不在那条决定并列的几家之中。
	ErrChannelTieRulingCandidateNotTied = errors.New("parcel shipment: the ruled candidate is not among the tied candidates")
)

// ChannelTieRuling 是一条裁决记录。
type ChannelTieRuling struct {
	tenant    TenantID
	decision  ChannelSelectionDecisionID
	candidate ChannelCandidateID
	basis     string
	ruledBy   string
	ruledAt   time.Time
}

// RuleChannelTie 对着一条择优决定形成裁决。
func RuleChannelTie(decision ChannelSelectionDecision, candidate ChannelCandidateID, basis, ruledBy string, at time.Time) (ChannelTieRuling, error) {
	none := ChannelTieRuling{}
	if !decision.valid() || !candidate.valid() {
		return none, fmt.Errorf("%w: the decision and the candidate are required", ErrInvalidChannelTieRuling)
	}
	basis, ruledBy = strings.TrimSpace(basis), strings.TrimSpace(ruledBy)
	if basis == "" || ruledBy == "" || at.IsZero() {
		return none, fmt.Errorf("%w: the basis, who ruled and when are required", ErrInvalidChannelTieRuling)
	}
	if decision.Conclusion() != ChannelSelectionConcludedTied {
		return none, ErrChannelTieRulingWithoutTie
	}
	for _, result := range decision.results {
		if result.candidate == candidate && result.outcome == ChannelCandidateTied {
			return ChannelTieRuling{
				tenant: decision.tenant, decision: decision.id, candidate: candidate, basis: basis, ruledBy: ruledBy, ruledAt: at.UTC(),
			}, nil
		}
	}
	return none, ErrChannelTieRulingCandidateNotTied
}

func (ruling ChannelTieRuling) Tenant() TenantID                     { return ruling.tenant }
func (ruling ChannelTieRuling) Decision() ChannelSelectionDecisionID { return ruling.decision }
func (ruling ChannelTieRuling) Candidate() ChannelCandidateID        { return ruling.candidate }
func (ruling ChannelTieRuling) Basis() string                        { return ruling.basis }
func (ruling ChannelTieRuling) RuledBy() string                      { return ruling.ruledBy }
func (ruling ChannelTieRuling) RuledAt() time.Time                   { return ruling.ruledAt }

// RehydrateChannelTieRuling 从登记册读回一条裁决。只核各格在场：点名的是不是并列的候选之一，是形成时对着决定核过的，
// 读回不带着决定再核一遍。
func RehydrateChannelTieRuling(tenant TenantID, decision ChannelSelectionDecisionID, candidate ChannelCandidateID, basis, ruledBy string, ruledAt time.Time) (ChannelTieRuling, error) {
	if !tenant.valid() || !decision.valid() || !candidate.valid() || strings.TrimSpace(basis) == "" || strings.TrimSpace(ruledBy) == "" || ruledAt.IsZero() {
		return ChannelTieRuling{}, fmt.Errorf("%w: a stored ruling misses a field", ErrInvalidChannelTieRuling)
	}
	return ChannelTieRuling{tenant: tenant, decision: decision, candidate: candidate, basis: basis, ruledBy: ruledBy, ruledAt: ruledAt.UTC()}, nil
}
