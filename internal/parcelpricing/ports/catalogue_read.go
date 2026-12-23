package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 本文件是主数据登记目录查阅的伴生列表读端口(ADR-0077,票 master-data-wiring/02):
// 管理台 price-card-catalog 与 reference-series 两页的供数面。两口都不拓宽既有登记
// 写口(PriceCardCatalog / ReferenceSeriesRegister)——扩写侧接口会拆全部写侧测试
// 替身,伴生读端口另立(267cb44 提交信记过这条风险)。
//
// 上列的是**检索列面**的照实转写:两张登记册的权威内容都在领域折装的快照里,读回
// 要经领域整图重验——那是评价装载的纪律;目录上列不重建领域对象、不形成判断,列面
// 与登记字段对齐,不发明列,快照不透出。
//
// 租户在方法签名上(ADR-0077 Decision 五);Limit 必须为正,每页多大由接入面按渠道
// 契约裁决,读口只拒绝无意义的取值;空登记册如实交回空列表(Decision 四:空册本身
// 就是内容,续办是登记责任方去登记口登记,不折成未配置)。
//
// 翻页、排序与筛选照 ADR-0144（票 catalogue-read-pagination-rollout/04）：查询对象由端点按 PriceCardPages、
// ReferenceSeriesPages 与 ReferenceSeriesCoveragePages 解出，读口答「本页行 + 下一游标 + 总数」。

// PriceCardCatalogueRow 是价卡目录上列的一行:一份已登记价卡版本的检索列面。
// 方向与计算目的成对照列(CONTEXT:首发一一对应);源文件名与 SHA-256 是证据索引
// (真实价卡文件外置于受限证据库,ADR-0008),照登转写。
//
// HasEffectiveTo 为假即无上界适用期。用显式布尔而不是零值判断:零时刻是一个合法的
// 绝对时刻,拿它兼作「没有终点」会让补历史的区间读不出来。
//
// 收尾三格(ADR-0234)另列,不覆盖发布时的适用期那两格:SelectionEndsAt 是册上最新一条截止
// 的终点(HasSelectionEnd 为假即没截止过),RetiredAt 是退役时刻(HasRetirement 为假即没退役),
// SuccessorVersion 是此刻管着这一版的那次收尾指名的后继——退役了取退役的,否则取最新一条截止的。
type PriceCardCatalogueRow struct {
	PlanID               string
	PlanVersion          string
	Direction            string
	Purpose              string
	Scope                string
	RateTableID          string
	RateTableVersion     string
	EffectiveFrom        time.Time
	EffectiveTo          time.Time
	HasEffectiveTo       bool
	Canonicalization     string
	ContentDigest        string
	SourceFileName       string
	SourceFileSHA256     string
	AuthorizationID      string
	AuthorizationVersion string
	PublicationApprover  string
	RegisteredAt         time.Time
	SelectionEndsAt      time.Time
	HasSelectionEnd      bool
	RetiredAt            time.Time
	HasRetirement        bool
	SuccessorVersion     string
	// ServiceProducts 是卡声明的适用服务产品（ADR-0382 决定一），按标识升序；空即不声明。
	ServiceProducts []string
}

// PriceCardCatalogueRead 是价卡目录的伴生列表读端口。
type PriceCardCatalogueRead interface {
	ListPriceCards(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[PriceCardCatalogueRow], error)
}

// ReferenceSeriesCatalogueRow 是计价参考序列登记册上列的一行:一版序列的检索列面。
// 逐期取值在快照内,不上列——登记一期取值是一次来源事实断言,期次的消费口是按计价
// 基准时点的 ResolveAt,目录只答「登了哪些版本、什么来源、什么证据等级」。
//
// EvidenceGrade 照列转写(VERIFIABLE/ASSERTED):任何一期缺可复核凭证整版只有断言
// 强度,那是登记册汇总好的事实,目录不重算。HasQuoteBasis 为假即无口径声明(燃油
// 无需口径;汇率必有,库上 CHECK 钉住)。IsCorrection 为真时 PriorVersion 与
// CorrectionBasis 成对在场(更正两件成对,库上 CHECK 钉住),如实转写不补。
//
// 上面那句「逐期取值在快照内,不上列」自票 pricing-reference-series-operations/08 起收窄:
// 期次与登记时声明的引用 digest 也上列,但**不是从列面来的**——它们只在快照里,读面经
// 领域重建门(RehydrateReferenceSeriesRegistration,含摘要自校)读回后照实转写,与
// LoadVersion 同一道门。要它们是因为「更正此版本」要预填该版全部期次,而不给就得让人重敲
// 一遍,那正好制造更正要防的那类错误。
//
// ReferenceDigest 是登记时声明的版本引用 digest(快照 reference.digest),与 ContentDigest
// (PRS 内容摘要)是两回事:前者是登记责任方铸进引用里的身份成分,后者是登记册按 PRS 形状
// 算出的内容指纹。更正版本的 PriorVersion 要回指册上的引用,取的是前者。
//
// 复核事实照复核册计数:本版复核条数、其中通过条数、最近一次复核的时刻与结论。HasReview
// 为假时两个计数为零、时刻与结论无意义——无复核是零条不是缺字段。**这里刻意没有「在用」**:
// 在用是相对评价形成时刻派生的结论(domain.SelectInForceSeriesVersion),目录页没有那个时刻;
// 它归覆盖读口,那里有正当的时刻源(票 04 的 owner 裁决)。
type ReferenceSeriesCatalogueRow struct {
	SeriesID          string
	SeriesVersion     string
	Kind              string
	SourceIdentifier  string
	Registrant        string
	QuoteBasisID      string
	QuoteBasisVersion string
	HasQuoteBasis     bool
	EffectiveFrom     time.Time
	EffectiveTo       time.Time
	HasEffectiveTo    bool
	EvidenceGrade     string
	PriorVersion      string
	CorrectionBasis   string
	IsCorrection      bool
	Canonicalization  string
	ContentDigest     string
	ReferenceDigest   string
	RegisteredAt      time.Time

	ReviewCount         int
	ApprovedReviewCount int
	LastReviewedAt      time.Time
	LastReviewDecision  string
	// LastReviewer 与 LastReviewBasis 是最近一次复核的人和理由：退回的要照理由更正，登记人得看得到。
	LastReviewer    string
	LastReviewBasis string
	HasReview       bool

	Periods []ReferenceSeriesPeriodRow

	// Currency 只在按期公布的金额上有,取自快照。
	Currency string
	// LaterVersion 是同一条序列在这一版之后登的最新一版,LaterApprovedVersion 是其中复核通过过的最新一版;空即没有。
	// 两格只说登记先后与复核记录,不说哪一版在用(理由同上)。页面据它不再请人复核或更正一版已经被后来的版本替掉的数值。
	LaterVersion         string
	LaterApprovedVersion string
}

// ReferenceSeriesPeriodRow 是一期取值的转写:区间 [起, 止),HasEndsAt 为假即无上界(只许在
// 末期,领域构造门钉住);Value 是取值的规范十进制文本;HasEvidence 为假即该期只有断言强度。
// 用显式布尔而不是零值判断,理由同 PriceCardCatalogueRow 的 HasEffectiveTo。
type ReferenceSeriesPeriodRow struct {
	StartsAt    time.Time
	EndsAt      time.Time
	HasEndsAt   bool
	Value       string
	EvidenceRef string
	HasEvidence bool
}

// ReferenceSeriesCatalogueRead 是计价参考序列登记册的伴生列表读端口。
type ReferenceSeriesCatalogueRead interface {
	ListReferenceSeries(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ReferenceSeriesCatalogueRow], error)
}

// ReferenceSeriesCoverageRow 是一条序列的覆盖地平线摘要:它答的是「这条序列还盖得住
// 多久、谁欠一个动作」,而 ReferenceSeriesCatalogueRow 答的是「登了哪些版本」。聚合
// 粒度因此不同——那个一版一行,这个一条序列一行。
//
// 键是(序列标识 + 种类)而不只是标识:在用解析的入口本来就按(种类、标识)问
// (ReferenceSeriesInForceResolver),而版本表没有任何约束把一条标识钉死在一个种类上。
// 同一标识下出现两个种类时按种类各出一行,是照实转写;折成一行就得挑一个种类,那是
// 读面替人裁一件库面没裁的事。
//
// 在用版本不是列面上的取值,是按 at 从复核记录派生的结论(0004 的头注:「在用」不是
// 版本表上的状态列)。本行只搬运领域挑出来的那一版,选择规则仍在
// domain.SelectInForceSeriesVersion 一处——读口不另写一套排序裁决,否则「哪一版在用」
// 会有两处定义而它们各自变旧。
//
// HasInForceVersion 为假有两种来路,续办动作相反,所以由两个计数分开说而不折成一格:
// UnreviewedVersionCount 是等人复核的版本数,ReturnedVersionCount 是等登记方更正的版本数。
// 两个数都只算**还要有人动手**的版本:一条复核都没有、但比在用那一版登记得早的,不再等谁复核
// (此时再通过它,旧数值会顶掉在用的);退回之后又登过新版本的,更正已经在路上,也不再算。
// WaitingReviewSince 是等复核的几版里最早登记的那一刻。
//
// **刻意没有「距 now 还剩多少天」这一格。** 末期无上界时那个数既不是 0 也不是无穷,
// 是「没有终点」,折成时长就把这个区别丢了;而算差值要挑时区与舍入口径,那属于呈现面。
// HasInForceEffectiveTo 为假即在用那一版没有上界(库上 effective_to IS NULL)。
//
// 数值够不够用由 domain.AssessSeriesValue 判,本行只搬运:Standing 是判读,CurrentPeriod、PreviousPeriod 与
// UpcomingPeriod 是在用版本里管着此刻的那一期与它前后各一期,NextDueAt 是下一期该从哪一刻起,LapsedAt 是从哪一刻起
// 不够用。Currency 只在按期公布的金额上有。Schedule 为 nil 即没登过公布周期。
//
// NeedsRegistration 是「该有人来登」的唯一判法,首页待办、向导与本页都照它:没有数值可用、漏登、或退回后还没更正,
// 而且没有哪一版正等着复核——有版本在等复核时,欠的是复核不是登记。NeedsRegistrationSince 说得出从哪一刻起欠着才有。
type ReferenceSeriesCoverageRow struct {
	SeriesID               string
	Kind                   string
	RegisteredVersionCount int
	InForceVersion         string
	HasInForceVersion      bool
	InForceEffectiveFrom   time.Time
	InForceEffectiveTo     time.Time
	HasInForceEffectiveTo  bool
	LastReviewedAt         time.Time
	LastReviewDecision     string
	HasReview              bool
	UnreviewedVersionCount int
	ReturnedVersionCount   int
	WaitingReviewSince     *time.Time

	Schedule *SeriesPublicationScheduleRow
	Standing string
	Currency string

	CurrentPeriod  *ReferenceSeriesPeriodRow
	PreviousPeriod *ReferenceSeriesPeriodRow
	UpcomingPeriod *ReferenceSeriesPeriodRow

	NextDueAt              *time.Time
	LapsedAt               *time.Time
	NeedsRegistration      bool
	NeedsRegistrationSince *time.Time
}

// SeriesPublicationScheduleRow 是一条序列公布周期的最新一版。
type SeriesPublicationScheduleRow struct {
	Cadence   string
	GraceDays int
	TimeZone  string
}

// ReferenceSeriesCoverageRead 是覆盖地平线的伴生读端口(票
// pricing-reference-series-operations/05 第 1 项)。
//
// at 在签名上而不取自适配器内的时钟:在用版本是「该时刻之前复核通过的最新版本」,
// 时刻由调用方给才使同一次查询可重放——读口自己取 now 会让两次同参数的查询答不同的
// 话,而这一口正要被拿去当证据看。
type ReferenceSeriesCoverageRead interface {
	ListReferenceSeriesCoverage(
		ctx context.Context,
		tenant domain.TenantID,
		at time.Time,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ReferenceSeriesCoverageRow], error)
}
