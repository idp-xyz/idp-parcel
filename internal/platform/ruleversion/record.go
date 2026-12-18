// Package ruleversion 提供版本化双人规则的存储契约。表、附加权限及生效条件由使用方指定。
package ruleversion

import (
	"context"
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
	Save(context.Context, string, Row) error
}
