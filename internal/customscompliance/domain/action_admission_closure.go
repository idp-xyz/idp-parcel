package domain

import (
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// ErrInvalidActionAdmissionClosure 说明一条了结缺了原因、了结人或时间，或原因过长、带不可见字符。
var ErrInvalidActionAdmissionClosure = errors.New("customs compliance: invalid action admission closure")

// MaxActionAdmissionClosureReason 是了结原因的字数上限。
const MaxActionAdmissionClosureReason = 500

// ActionAdmissionClosure 是人对一份没让动作过门的判断写下的了结：那次动作已经不需要再过门（货已送达、退回或作废）。它不是放行，
// 也不解除限制——受门禁动作能不能做，从来只由判断答；它只说「这一份不用再等人处理了」。
type ActionAdmissionClosure struct {
	reason   string
	closedBy string
	closedAt time.Time
}

func NewActionAdmissionClosure(reason, closedBy string, closedAt time.Time) (ActionAdmissionClosure, error) {
	reason, closedBy = strings.TrimSpace(reason), strings.TrimSpace(closedBy)
	if reason == "" || closedBy == "" || closedAt.IsZero() ||
		utf8.RuneCountInString(reason) > MaxActionAdmissionClosureReason || strings.IndexFunc(reason, unicode.IsControl) >= 0 {
		return ActionAdmissionClosure{}, ErrInvalidActionAdmissionClosure
	}
	return ActionAdmissionClosure{reason: reason, closedBy: closedBy, closedAt: closedAt.UTC()}, nil
}

func (closure ActionAdmissionClosure) Reason() string      { return closure.reason }
func (closure ActionAdmissionClosure) ClosedBy() string    { return closure.closedBy }
func (closure ActionAdmissionClosure) ClosedAt() time.Time { return closure.closedAt }
