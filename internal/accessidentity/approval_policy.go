package accessidentity

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/ruleversion"
)

const (
	CommercialApproval = "commercial"
	PriceCardApproval  = "priceCardApproval"
	ReferenceReview    = "referenceReview"
)

var approvalKinds = []string{CommercialApproval, PriceCardApproval, ReferenceReview}

type ApprovalChange struct {
	RequestID   string       `json:"requestId"`
	Action      string       `json:"action"`
	Reason      string       `json:"reason"`
	EffectiveAt *time.Time   `json:"effectiveAt,omitempty"`
	Items       []PolicyItem `json:"items"`
}
type PolicyItem struct {
	Kind        string `json:"kind"`
	Version     int    `json:"version"`
	Distinct    *bool  `json:"distinct,omitempty"`
	RequireRead bool   `json:"requireRead,omitempty"`
}
type ApprovalAccess struct {
	Actor string         `json:"actor"`
	Name  string         `json:"name,omitempty"`
	Face  CapabilityFace `json:"face"`
	Start time.Time      `json:"start"`
	End   *time.Time     `json:"end,omitempty"`
}

type ApprovalRoster interface {
	ApprovalAccess(context.Context, string) ([]ApprovalAccess, error)
	LockApprovalChanges(context.Context, string) (time.Time, error)
}

type ApprovalPolicies struct {
	Roster ApprovalRoster
	Books  map[string]ruleversion.Book
}

func (c ApprovalChange) Valid() bool {
	if c.RequestID == "" || len(c.RequestID) > 128 || strings.TrimSpace(c.RequestID) != c.RequestID || strings.TrimSpace(c.Reason) == "" || len([]rune(c.Reason)) > 500 || len(c.Items) == 0 || len(c.Items) > len(approvalKinds) {
		return false
	}
	if c.Action != "SUBMIT" && (len(c.Items) != 1 || c.EffectiveAt != nil || !slices.Contains([]string{"APPROVE", "REJECT", "CANCEL"}, c.Action)) {
		return false
	}
	seen := map[string]bool{}
	for _, i := range c.Items {
		if !slices.Contains(approvalKinds, i.Kind) || seen[i.Kind] || i.Version < 0 || (c.Action == "SUBMIT") != (i.Distinct != nil) || (c.Action != "SUBMIT" && (i.RequireRead || i.Version == 0)) {
			return false
		}
		seen[i.Kind] = true
	}
	return true
}

func (p ApprovalPolicies) History(ctx context.Context, tenant string) (map[string][]ruleversion.Row, error) {
	rows := make(map[string][]ruleversion.Row, len(approvalKinds))
	for _, kind := range approvalKinds {
		versions, err := p.Books[kind].History(ctx, tenant)
		if err != nil {
			return nil, err
		}
		rows[kind] = versions
	}
	return rows, nil
}

func currentApproval(history []ruleversion.Row, now time.Time) ruleversion.Row {
	for _, v := range slices.Backward(history) {
		if v.State == "APPROVED" && !v.EffectiveAt.After(now) {
			return v
		}
	}
	return ruleversion.Row{}
}

func nextApproval(history []ruleversion.Row, c ApprovalChange, item PolicyItem, actor string, now time.Time) (ruleversion.Row, string) {
	none := ruleversion.Row{}
	var last ruleversion.Row
	if len(history) > 0 {
		last = history[len(history)-1]
	}
	if last.Version != item.Version {
		return none, "CONTENT_CONFLICT"
	}
	event := ruleversion.Event{Action: c.Action, Actor: actor, Reason: strings.TrimSpace(c.Reason), At: now, RequestID: c.RequestID}
	scheduled := last.State == "APPROVED" && last.EffectiveAt.After(now)
	if c.Action == "SUBMIT" {
		if last.State == "PENDING" || scheduled {
			return none, "OUTSTANDING_CHANGE"
		}
		v := ruleversion.Row{Version: last.Version + 1, Distinct: *item.Distinct, State: "APPROVED", RegisteredBy: actor, RegisteredAt: now, EffectiveAt: now, Events: []ruleversion.Event{event}}
		if c.EffectiveAt != nil {
			at := c.EffectiveAt.UTC().Truncate(time.Microsecond)
			if !at.After(now) || at.Year() > 9999 {
				return none, "INVALID_EFFECTIVE_TIME"
			}
			v.EffectiveAt = at
		}
		if item.RequireRead {
			v.Required = string(CapabilityMasterDataAndOperationsRead)
		}
		old := currentApproval(history, now)
		if old.Version > 0 {
			hadRead := old.Required == string(CapabilityMasterDataAndOperationsRead)
			if len(old.Events) > 0 && old.Distinct == v.Distinct && old.Required == v.Required {
				return none, "NO_CHANGE"
			}
			if (old.Distinct && !v.Distinct) || (hadRead && !item.RequireRead) {
				v.State = "PENDING"
			}
		}
		return v, ""
	}
	if last.State != "PENDING" && !(scheduled && c.Action == "CANCEL") {
		return none, "CONTENT_CONFLICT"
	}
	if c.Action != "CANCEL" && actor == last.RegisteredBy {
		return none, "SELF_REVIEW"
	}
	switch c.Action {
	case "APPROVE":
		last.State = "APPROVED"
		// 复核超过预约时刻时从复核通过起执行，不追溯生效。
		if last.EffectiveAt.Before(now) {
			last.EffectiveAt = now
		}
	case "REJECT":
		last.State = "REJECTED"
	case "CANCEL":
		last.State = "CANCELLED"
	default:
		return none, "CONTENT_CONFLICT"
	}
	last.Events = append(slices.Clone(last.Events), event)
	return last, ""
}

// 一家公司的一次修改只在一个事务中处理。先核完所有版本及原请求，再写任一册。
// 复核、撤回和重试与发起一样受租户锁保护，旧请求即使在后续版本生效后重放也不再执行。
func (p ApprovalPolicies) Change(ctx context.Context, tenant string, subject OperatorSubject, c ApprovalChange) (string, error) {
	if !c.Valid() || subject.Subject() == "" || tenant == "" {
		return "INVALID_CHANGE", nil
	}
	now, err := p.Roster.LockApprovalChanges(ctx, tenant)
	if err != nil {
		return "", err
	}
	rows, err := p.History(ctx, tenant)
	if err != nil {
		return "", err
	}
	actor := subject.Issuer() + "#" + subject.Subject()
	data, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(data))
	for _, history := range rows {
		for _, v := range history {
			for _, event := range v.Events {
				if event.RequestID == c.RequestID {
					if event.Actor == actor && event.Digest == digest {
						return "ALREADY_REGISTERED", nil
					}
					return "CONTENT_CONFLICT", nil
				}
			}
		}
	}
	edits := make([]ruleversion.Row, len(c.Items))
	for i, item := range c.Items {
		v, problem := nextApproval(rows[item.Kind], c, item, actor, now)
		if problem != "" {
			return problem, nil
		}
		v.Events[len(v.Events)-1].Digest = digest
		edits[i] = v
	}
	for i, item := range c.Items {
		if err := p.Books[item.Kind].Save(ctx, tenant, edits[i]); err != nil {
			return "", err
		}
	}
	return "RECORDED", nil
}

func (p ApprovalPolicies) DedicatedApprovals(ctx context.Context, tenant string) (map[CapabilityFace]bool, error) {
	result := map[CapabilityFace]bool{}
	for kind, face := range map[string]CapabilityFace{CommercialApproval: CapabilityCommercialApproval, PriceCardApproval: CapabilityPriceCardApproval, ReferenceReview: CapabilityReferenceReview} {
		dedicated, err := p.Books[kind].Dedicated(ctx, tenant)
		if err != nil {
			return nil, err
		}
		result[face] = dedicated
	}
	return result, nil
}
