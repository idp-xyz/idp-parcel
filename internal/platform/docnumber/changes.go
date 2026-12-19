package docnumber

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

// Change 供交互登记使用。旧版显式时刻的导入命令没有变更单。
type Change struct {
	Immediate, Withdraw, ConfirmOverlap bool
	Reason, Revision, Review            string
}

type Withdrawal struct {
	At         time.Time
	By, Reason string
}

var (
	ErrReviewChanged  = errors.New("document numbering: reload and review changes")
	ErrChangeInvalid  = errors.New("document numbering: incomplete change")
	ErrScheduleClosed = errors.New("document numbering: schedule no longer pending")
)

const VersionWithdrawn RegistrationOutcome = "VERSION_WITHDRAWN"

func fingerprint(value any) string {
	data, err := json.Marshal(value)
	if err != nil {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256(data))
}

// 版本只增不改；到达生效时刻，即使没人登记新版本，旧页面也须重读后再确认。
func revisionOf(rules []RuleVersion, zones []TimeZoneVersion, now time.Time) string {
	active := 0
	for _, r := range rules {
		if r.Withdrawal == nil && !r.EffectiveFrom.After(now) {
			active++
		}
	}
	for _, z := range zones {
		if z.Withdrawal == nil && !z.EffectiveFrom.After(now) {
			active++
		}
	}
	return fingerprint([]any{rules, zones, active})
}
func previewReview(request PreviewRequest, p Preview) string {
	request.At = request.At.UTC()
	request.StartSequence = normalizedStart(request.StartSequence)
	request.CheckAlgorithm = normalizedCheck(request.CheckAlgorithm)
	// 秒、毫秒和随机部件会变。核对目标当地日期与重叠的规则身份，不把动态样例当作规则。
	overlaps := make([]Overlap, len(p.Overlaps))
	copy(overlaps, p.Overlaps)
	for i := range overlaps {
		overlaps[i].Example = ""
	}
	return fingerprint([]any{request, p.TimeZone, p.At.Format("2006-01-02"), p.ResetPeriod, overlaps})
}

func (c Change) Managed() bool { return c != (Change{}) }

// ReviewChange 在持有本公司变更锁时调用。立即生效取服务端时刻，定时生效保留用户指定的时刻。
func (reader *Reader) ReviewChange(ctx context.Context, tenant string, c Change, at time.Time) (time.Time, error) {
	if !c.Managed() {
		return at, nil
	}
	if c.Immediate != at.IsZero() || (c.Withdraw && c.Immediate) || strings.TrimSpace(c.Reason) == "" || utf8.RuneCountInString(c.Reason) > 200 || strings.ContainsRune(c.Reason, 0) || c.Revision == "" {
		return time.Time{}, ErrChangeInvalid
	}
	rules, err := reader.book.RuleVersions(ctx, tenant)
	if err != nil {
		return time.Time{}, err
	}
	zones, err := reader.book.TimeZoneVersions(ctx, tenant)
	if err != nil {
		return time.Time{}, err
	}
	now := storedInstant(reader.clock.Now())
	if revisionOf(rules, zones, now) != c.Revision {
		return time.Time{}, ErrReviewChanged
	}
	if c.Immediate {
		return now, nil
	}
	if !storedInstant(at).After(now) {
		return time.Time{}, ErrScheduleClosed
	}
	return storedInstant(at), nil
}

func (reader *Reader) VerifyRule(ctx context.Context, command RegisterRuleCommand) error {
	c := command.Change
	if !c.Managed() && !command.Online {
		return nil
	}
	preview, err := reader.Preview(ctx, PreviewRequest{
		Tenant: command.Tenant, Type: command.Type, Template: command.Template, StartSequence: command.StartSequence,
		CheckAlgorithm: command.CheckAlgorithm, At: command.EffectiveFrom,
	})
	if err != nil {
		return err
	}
	if preview.Outcome == PreviewRejected {
		return fmt.Errorf("%w: %w", ErrRegistrationRejected, preview.Rejection)
	}
	if preview.Outcome != PreviewRendered || preview.Review == "" || (c.Managed() && preview.Review != c.Review) || (len(preview.Overlaps) > 0 && !c.ConfirmOverlap) {
		return ErrReviewChanged
	}
	return nil
}

const UsagePageSize = 20

type UsageQuery struct {
	Type                   TypeCode
	Period, Series, Issuer string
	Offset                 int
}

type seriesFinder interface {
	FindSeries(context.Context, string, UsageQuery) ([]SeriesUsage, error)
}

func (reader *Reader) FindSeries(ctx context.Context, tenant string, q UsageQuery) ([]SeriesUsage, error) {
	if _, ok := reader.catalogue.Declaration(q.Type); !ok || strings.TrimSpace(tenant) == "" || q.Offset < 0 || len(q.Issuer) > 512 || len(q.Series) > 512 || len(q.Period) > 30 || strings.ContainsRune(q.Period+q.Series+q.Issuer, 0) {
		return nil, ErrChangeInvalid
	}
	store, ok := reader.series.(seriesFinder)
	if !ok {
		return nil, errors.New("document numbering: no series search")
	}
	return store.FindSeries(ctx, tenant, q)
}
