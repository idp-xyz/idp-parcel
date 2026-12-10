package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 本文件是治理登记册五册的伴生列表读端口（票 admin-skeleton-closure-batch/02 的三册，
// 接管册依 ADR-0155；键形依 ADR-0083）：管理台 stage-admission 页的供数面。
// 阶段评审册连同它固定的候选版本组一并上列：评审评的就是那一组，页上不看组的内容
// 就说不出这次 Go/No-Go 是对着哪份参数与规则下的。
//
// 签名按登记册实有维度成形，**不收租户参数**（ADR-0083 Decision 二）：治理是产品级
// 机制，八张表零 tenant_id 是设计不是漏了；对没有这一维的册子收下租户参数只有两种
// 下场——被静默忽略（签名撒谎）或拿去过滤一个不存在的列。查阅读端口另立，不并入
// 也不改造写侧的 AuthorityIntervalStore.ListCurrent——那是冲突预检口，「重叠必须在
// 准入前被抓住」是它的语义，两种消费不共口。
//
// 上列是检索列面的照实转写：恢复决定的在途盘点（jsonb）是决定的携带内容，照
// 登记册纪律另有装载口（ResumptionStore.FindBySuspension），本口不从 jsonb 里抠
// 字段冒充列。行内容全部是脱敏引用——建表纪律（真实客户、线路与阈值在参数登记册）
// 与登记 CLI 纪律（票 12）共同保证，读口不承担第二道脱敏。
//
// limit 非正拒；空册如实答空页走 2xx 成格（ADR-0077 Decision 四原文适用，
// ADR-0083 Decision 二收尾句）。查询对象由端点按 AuthorityIntervalRegistryPages 等
// 五册的声明解出（ADR-0144 决定六），读口按它取页。

// AuthorityIntervalRegistryRow 是生产权威区间册上列的一行。身份是（对象范围×能力×
// 事实类型×权威方）四维加生效区间；to 缺席即开放区间——缺席是真话，不为区间齐整
// 补一个编造的「无限远」。库面代理键（interval_id）不透出：它是追加序，不是身份。
type AuthorityIntervalRegistryRow struct {
	ObjectScope string
	Capability  string
	FactKind    string
	Authority   string
	FromAt      time.Time
	ToAt        time.Time
	HasToAt     bool
	InsertedAt  time.Time
}

// SuspensionRegistryRow 是暂停决定册上列的一行。暂停的是指定范围的新委托纳入，
// 不取消、不迁移、不回退在途——语义边界是结构性的，列面照登记原文转写。
//
// Resumed 是这条暂停名下有没有恢复决定，读法见 SuspensionRegistryPages 的 resumed 一维：它与那一维出自读面同一个表达式，
// 不说范围此刻还拦不拦新准入。
type SuspensionRegistryRow struct {
	SuspensionID  string
	TriggerSource string
	Basis         string
	Evidence      string
	Scope         string
	ExecutedBy    string
	OccurredAt    time.Time
	EffectiveAt   time.Time
	InTransitNote string
	Resumed       bool
}

// ResumptionRegistryRow 是恢复决定册上列的一行。一个暂停至多一次恢复（主键即被
// 恢复的暂停标识）；盘点内容在 jsonb 内不上列，盘点时刻照登透出。
type ResumptionRegistryRow struct {
	SuspensionID     string
	ReleaseEvidence  string
	ConsistencyCheck string
	InventoryTakenAt time.Time
	DecidedBy        string
	DecidedAt        time.Time
	EffectiveAt      time.Time
}

// TakeoverRegistryRow 是对象级接管册上列的一行。身份是区间四维加生效区间；盘点
// jsonb 不上列——与恢复决定同纪律，装载仍走 TakeoverStore.FindByInterval。
type TakeoverRegistryRow struct {
	ObjectScope      string
	Capability       string
	FactKind         string
	Authority        string
	FromAt           time.Time
	ToAt             time.Time
	HasToAt          bool
	StopEvidence     string
	AcceptedFacts    string
	PendingExternals string
	ActualControl    string
	Responsibilities string
	NextAction       string
	InventoryTakenAt time.Time
	EffectiveAt      time.Time
}

// StageReviewRegistryRow 是阶段评审册上列的一行。身份是（评审目标×候选版本组），与写侧
// 幂等键同形。范围版本、参数快照与规则版本引用取自评审固定的那一组：评审的范围就是组的
// 范围（登记口只收一份，见 cmd/parcel-governance-register 的 stageReviewInput），列面不出
// 两份去对。Disposition 只随 No-Go 在场，Go 时 HasDisposition 为假——不为齐整补一个空处理
// 方式。保留偏差是 Go 的决定内容本身（六件齐全才可保留），照登全部透出，不像盘点那样另走装载口。
type StageReviewRegistryRow struct {
	Objective      string
	CandidateSetID string
	Stage          string
	Scope          string
	Parameters     string
	Rules          string
	EvidencePack   string
	Verdict        string
	Disposition    string
	HasDisposition bool
	Deviations     []StageReviewDeviationRow
	DecidedBy      string
	DecidedAt      time.Time
	EffectiveAt    time.Time
}

// StageReviewDeviationRow 是随 Go 保留的一件偏差，六件照登。
type StageReviewDeviationRow struct {
	Scope         string
	Control       string
	Owner         string
	CloseBy       time.Time
	ResidualRisk  string
	AcceptanceRef string
}

// GovernanceRegistryRead 是治理登记册五册的伴生列表读端口。
type GovernanceRegistryRead interface {
	ListAuthorityIntervals(ctx context.Context, limit int, query cataloguepage.Query,
	) (cataloguepage.Result[AuthorityIntervalRegistryRow], error)
	ListSuspensions(ctx context.Context, limit int, query cataloguepage.Query,
	) (cataloguepage.Result[SuspensionRegistryRow], error)
	ListResumptions(ctx context.Context, limit int, query cataloguepage.Query,
	) (cataloguepage.Result[ResumptionRegistryRow], error)
	ListTakeovers(ctx context.Context, limit int, query cataloguepage.Query,
	) (cataloguepage.Result[TakeoverRegistryRow], error)
	ListStageReviews(ctx context.Context, limit int, query cataloguepage.Query,
	) (cataloguepage.Result[StageReviewRegistryRow], error)
}
