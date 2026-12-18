// Package ruleversion 提供版本化双人规则的存储契约。表、附加权限及生效条件由使用方指定。
package ruleversion

import (
	"context"
	"slices"
	"time"
)

type Event struct {
	Action    string    `json:"action"`
	At        time.Time `json:"at"`
	Actor     string    `json:"actor"`
	Reason    string    `json:"reason"`
	RequestID string    `json:"requestId"`
	Digest    string    `json:"digest"`
}

type Row struct {
	Version      int       `json:"version"`
	State        string    `json:"state"`
	Distinct     bool      `json:"distinct"`
	Required     string    `json:"required,omitempty"`
	RegisteredAt time.Time `json:"registeredAt"`
	RegisteredBy string    `json:"registeredBy,omitempty"`
	EffectiveAt  time.Time `json:"effectiveAt"`
	Events       []Event   `json:"events"`
}

type Book interface {
	Dedicated(context.Context, string) (bool, error)
	History(context.Context, string) ([]Row, error)
	Prepare(string, []Row, Request) (Commit, string)
}

type Request struct {
	Event
	Version     int
	Distinct    *bool
	RequireRead bool
	EffectiveAt *time.Time
}
type Commit func(context.Context) error
type Decide func(tenant string, history []Row, request Request) (Row, string)

func currentApproval(history []Row, now time.Time) Row {
	for _, v := range slices.Backward(history) {
		if v.State == "APPROVED" && !v.EffectiveAt.After(now) {
			return v
		}
	}
	return Row{}
}

// Next 统一处理复核和预约。基础权限及适用的附加条件由业务册给出。
func Next(history []Row, c Request, readGrant string) (Row, string) {
	actor, now := c.Actor, c.At
	none := Row{}
	var last Row
	if len(history) > 0 {
		last = history[len(history)-1]
	}
	if last.Version != c.Version {
		return none, "CONTENT_CONFLICT"
	}
	event := c.Event
	scheduled := last.State == "APPROVED" && last.EffectiveAt.After(now)
	if c.Action == "SUBMIT" {
		if last.State == "PENDING" || scheduled {
			return none, "OUTSTANDING_CHANGE"
		}
		v := Row{Version: last.Version + 1, Distinct: *c.Distinct, State: "APPROVED", RegisteredBy: actor, RegisteredAt: now, EffectiveAt: now, Events: []Event{event}}
		if c.EffectiveAt != nil {
			at := c.EffectiveAt.UTC().Truncate(time.Microsecond)
			if !at.After(now) || at.Year() > 9999 {
				return none, "INVALID_EFFECTIVE_TIME"
			}
			v.EffectiveAt = at
		}
		if c.RequireRead {
			v.Required = readGrant
		}
		old := currentApproval(history, now)
		if old.Version > 0 {
			removedRequirement := old.Required != "" && old.Required != v.Required
			if len(old.Events) > 0 && old.Distinct == v.Distinct && old.Required == v.Required {
				return none, "NO_CHANGE"
			}
			if (old.Distinct && !v.Distinct) || removedRequirement {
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

// Allows 对新版要求独立权限。旧版保留受控命令原有的空授予语义，独立审批人不能据此取得旧版资格。
func Allows(dedicated, holdsApproval, holdsWrite bool) bool {
	if dedicated {
		return holdsApproval
	}
	return !holdsApproval || holdsWrite
}
