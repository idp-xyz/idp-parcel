package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// 自动关段的存取口：规则册，与按规则找该关的段、把它关上。

// SegmentAutoClosureRuleRegistry 读最近一版、接着往下落一版。Append 撞版次答 false 不报错（ADR-0031）：另一个人先落了这一版，
// 编排读回再答。写口要环境事务。
type SegmentAutoClosureRuleRegistry interface {
	CurrentRule(ctx context.Context, tenant domain.TenantID) (domain.SegmentAutoClosureRule, bool, error)
	Append(ctx context.Context, rule domain.SegmentAutoClosureRule) (bool, error)
}

// SegmentAutoClosureRuleView 交回各租户此刻开着的规则，停用与没登记过的不在其中。派发进程不分租户地跑，每一拍从这里得到该替谁关。
type SegmentAutoClosureRuleView interface {
	EnabledRules(ctx context.Context) ([]domain.SegmentAutoClosureRule, error)
}

// QuietSegments 是按规则关段的那几口。
//
// 「安静」是一个谓词：段没关，至少一件货真的走过并离了段，此刻没有在场的参与，而且从 quietSince 起既没有货进段离段、也没有人补登
// 进段离段。货全部被改判失效的段不在其中——没有货走过它，说不出从哪一刻起算，仍由运营关。
type QuietSegments interface {
	// ListQuietSegments 列此刻安静的段，至多 limit 段；只读，不加锁。
	ListQuietSegments(ctx context.Context, tenant domain.TenantID, quietSince time.Time, limit int) ([]domain.FulfillmentSegmentReference, error)
	// LockQuietSegment 锁住这一段再判一次安静：列册到关段之间可能有货进了段。正在进段而未提交的那一笔会先等它提交。
	LockQuietSegment(ctx context.Context, key FulfillmentSegmentKey, quietSince time.Time) (bool, error)
	// CloseSegmentByRule 填关闭标志、时刻与所按的规则版次，只作用于尚未关闭的段。
	CloseSegmentByRule(ctx context.Context, key FulfillmentSegmentKey, closedAt time.Time, ruleVersion int) (SegmentCloseOutcome, error)
}

// SegmentAutoClosureRulePages 是自动关段规则册（registry=segment-auto-closure-rule）的声明：一版一行，最近一版在前，第一行就是
// 此刻生效的那一版。
var SegmentAutoClosureRulePages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "transport-fulfillment-records/segment-auto-closure-rule",
	Sorts: []cataloguepage.SortDimension{
		{Name: "version", Kind: cataloguepage.Integer},
	},
	DefaultSort: cataloguepage.Sort{Field: "version", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Integer},
	Selectors:   []string{RecordsRegistrySelector},
})
