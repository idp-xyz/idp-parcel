package domain

import (
	"errors"
	"time"
)

// ErrInvalidSegmentAutoClosureRule 是自动关段规则被拒的理由：租户、版次或登记人空白，或时长不在范围内。
var ErrInvalidSegmentAutoClosureRule = errors.New("transport fulfillment: invalid segment auto closure rule")

// SegmentAutoClosureQuietHoursMax 是「货离段满多久」收到的上限，一年。再长就等于不自动关，该登成停用。
const SegmentAutoClosureQuietHoursMax = 8760

// SegmentAutoClosureRule 是一个租户的自动关段规则的一版：段上的货全部离段、又有多久没有新的进段与离段登记，就不再接受新对象。
//
// 关段的后半句「不再接受新对象」是一个决定，状态推不出来（CONTEXT 生命周期「参与」一节）。规则不改这一条：它是租户预先作出的
// 那个决定，系统只照着执行，所以每一版都有登记人，按它关的段记下是哪一版。等多久是租户取值——取决于这个租户的交接与签收多久补录
// 得完——产品不给默认；没登记过就仍由运营逐段关。
//
// 只收整小时：规则由派发进程按拍执行，比小时更细的约定没有人会去核。
type SegmentAutoClosureRule struct {
	tenantID     TenantID
	version      int
	quietHours   int
	registeredBy RegistrantReference
	recordedAt   time.Time
}

// NewSegmentAutoClosureRule 立一版。quietHours 为 0 即这一版是停用：此后又由运营逐段关。
func NewSegmentAutoClosureRule(
	tenant TenantID,
	version int,
	quietHours int,
	registeredBy RegistrantReference,
	recordedAt time.Time,
) (SegmentAutoClosureRule, error) {
	if !tenant.valid() || version < 1 || quietHours < 0 || quietHours > SegmentAutoClosureQuietHoursMax ||
		!registeredBy.valid() || AtRegistryPrecision(recordedAt).IsZero() {
		return SegmentAutoClosureRule{}, ErrInvalidSegmentAutoClosureRule
	}
	return SegmentAutoClosureRule{
		tenantID: tenant, version: version, quietHours: quietHours, registeredBy: registeredBy, recordedAt: recordedAt.UTC(),
	}, nil
}

func (rule SegmentAutoClosureRule) TenantID() TenantID                { return rule.tenantID }
func (rule SegmentAutoClosureRule) Version() int                      { return rule.version }
func (rule SegmentAutoClosureRule) RegisteredBy() RegistrantReference { return rule.registeredBy }
func (rule SegmentAutoClosureRule) RecordedAt() time.Time             { return rule.recordedAt }

// Enabled 报告这一版开没开自动关段；QuietHours 只在开着时不为 0。
func (rule SegmentAutoClosureRule) Enabled() bool   { return rule.quietHours > 0 }
func (rule SegmentAutoClosureRule) QuietHours() int { return rule.quietHours }

// QuietSince 答此刻 now 之下，最后一次动静不晚于哪一刻的段该关。
func (rule SegmentAutoClosureRule) QuietSince(now time.Time) time.Time {
	return now.Add(-time.Duration(rule.quietHours) * time.Hour)
}
