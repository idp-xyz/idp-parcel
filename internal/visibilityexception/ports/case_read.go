package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// 本文件是追踪异常**案件侧**三张查阅页的伴生列表读端口（ADR-0077，票
// admin-skeleton-closure-batch/06）：exception-triage、exception-cases、
// claims-recovery 三页的供数面。目录侧的列表读端口在 catalogue_read.go，已接线在服
// 务，本文件一个符号都不动它——案件与目录分野是那张导航裁决的机制半边（案件页空着
// 是三堵墙拦的，混进目录会让人以为墙降了）。
//
// 读口不与信号/建案/索赔/追偿写入方共接口——扩写侧接口会拆全部写侧测试替身，伴生
// 读端口另立（判据同 collectionremittance CodSubledgerCatalogueRow 那句）。上列的是
// **检索列面**的照实转写：发作期连同它的分诊结论（同键两表，0002 同笔提交）、处置
// 请求、异常案件、客户通知、索赔项与追偿事项各照登记行转写，不重建领域对象、不形成
// 判断。
//
// 三组接口按页分立：一页一读口，某页读不回不该把另两页也拖进故障面。租户在方法签名
// 上（ADR-0077 Decision 五）；Limit 必须为正，每页多大由接入面按渠道契约裁决；空登
// 记册如实交回空页、总数为零（Decision 四：空册本身就是内容——案件侧的写入方是信号→分诊→
// 建案的编排，事实在接入渠道墙后面，三页接完仍是空册是预期不是缺陷）。
//
// 翻页、排序与筛选照 ADR-0144（票 catalogue-read-pagination-rollout/03）：各读口收端点按该册声明（SignalEpisodePages 等）
// 解出的查询对象，答「本页行 + 下一游标 + 总数」。

// SignalEpisodeCatalogueRow 是信号发作期册上列的一行：发作期连同它的分诊结论。
//
// 结论三件（Outcome/Rule/TriagedAt）成对在场：0002 把发作期与结论钉成同笔提交，
// 缺席只该出现在坏历史上，读口照实透出不代补。Outcome 是分诊四结果的封闭词
// （ATTACH_TO_EXISTING / AUTO_ESTABLISH / MANUAL_REVIEW / NO_CASE）。Ended 两件
// 成对缺席表示发作期仍活跃——结束依据与结束时间同在场是 0002 的在场规则。
//
// 因果条件与事实依据照发作期行上登记的原样转写（VE 迁移 0029）：依据每条指回已接受事实的源上下文、引用与版本，可带源事实里
// 随带的判断标识；因果条件立起来之前落库的存量行，因果条件是 RECORDED_BEFORE_CAUSAL_CONDITION、依据为空——那是如实回填，
// 读口不代补。
type SignalEpisodeCatalogueRow struct {
	EpisodeID       string
	Parcel          string
	Kind            string
	CausalCondition string
	FactBasis       []SignalEpisodeFactBasisRow
	Rule            string
	Confidence      string
	Hits            int64
	StartedAt       time.Time
	LastHitAt       time.Time
	ReleaseBasis    string
	EndedAt         *time.Time
	// EndedBy 是结束这一期的操作者（「发行方#sub」）；没结束即空串。
	EndedBy      string
	PriorEpisode string
	Outcome      string
	OutcomeRule  string
	TriagedAt    *time.Time
	// Step 是此刻停在哪一步（domain.SignalStep 的词），由读侧推出。
	Step string
	// OnCase 只在这条信号归到了一件案件时在场。
	OnCase *SignalCaseRow
	Notice SignalNoticeRow
}

// SignalCaseRow 是一条信号归到的那件案件，以及怎么归的。分诊规则当场立的没有经办人与缘故。
type SignalCaseRow struct {
	CaseID         string
	DocumentNumber string
	Phase          string
	Linkage        string
	Grounds        string
	LinkedBy       string
	LinkedAt       time.Time
}

// SignalNoticeRow 是对这条信号的客户走到哪一步：当前那一份披露决定，与照它发出的通知。没判过时除 Stage 外都是空的；没生成过
// 通知时通知各格是空的，只有 Channel 与 Deadline 照那一版规则的通知策略先算出来：时限从决定形成那一刻起算，等到告诉的时候才说就
// 晚了。策略没登记时这两格也空着。
type SignalNoticeRow struct {
	Stage          string
	Customer       string
	Policy         string
	Content        string
	DecidedBy      string
	DecidedAt      *time.Time
	Authorized     bool
	NotificationID string
	Channel        string
	Obligation     string
	Deadline       *time.Time
	Milestones     []NotificationMilestoneNode
	ManualRecord   *ManualNotificationNote
}

// SignalEpisodeFactBasisRow 是发作期行上一条事实依据的转写。Judgement 缺席即那份源事实没有随带判断标识。
type SignalEpisodeFactBasisRow struct {
	Source    string
	Fact      string
	Version   string
	Judgement string
}

// DispositionRequestCatalogueRow 是处置请求册上列的一行：请求六要件、发送与接受
// 窗口、源上下文答复与取消结果照行转写。
//
// Judgment 两件成对缺席表示尚无答复（封闭四走向：ACCEPTED / PARTIALLY_ACCEPTED /
// REFUSED / SUPPLEMENT_REQUIRED）；Cancellation 只在已判断后可能在场（封闭四值）。
// SupersededBy 在场即这行已被替代——替代不是删除（0005），原请求与其判断原样在册，
// 版本链因此完整可见。实际执行结果不在本册：那是目标上下文按事实返回的东西，行内
// 没有它的字段。
//
// CaseDocumentNumber 是请求所属案件的单据号，按（租户，案件标识）从案件册上带过来：页面拿它指认案件，案件标识进技术
// 详情。案件没有单据号（上线前开立、时区未配置）或案件册上没有这件时是空串，不拿案件标识顶。
type DispositionRequestCatalogueRow struct {
	RequestID          string
	CaseID             string
	CaseDocumentNumber string
	TargetContext      string
	Action             string
	Scope              string
	Reason             string
	Evidence           string
	IntentVersion      int64
	SentAt             time.Time
	AcceptanceWindow   *time.Time
	Judgment           string
	JudgedAt           *time.Time
	Cancellation       string
	SupersededBy       string
}

// ExceptionCaseCatalogueRow 是异常案件册上列的一行：案件身份、根对象、影响范围、
// 责任团队、主状态三相（AWAITING_RESPONSE / IN_PROGRESS / CLOSED）与建立/首次响应/
// 关闭三时刻照行转写。
//
// Conclusion 只随已关闭在场（0008 的在场规则：没有结论的已关闭案件业务上不成立）；
// MergedInto 在场即受控归并（归并是关闭的一种，原编号不删除）。页面栏目里当前工作
// 条件、严重度、处置优先级与响应周期（首次响应之外的时限版本）在存储上没有登记格
// ——0008 刻意只落精简主生命周期，工作条件多一格就等于默许扩成互斥主状态；本行
// 不带那几键，也不代填（票 06 Comments 记明）。
//
// DocumentNumber 是案件的单据号（ADR-0355）；没有号时为空串，DocumentNumberAbsence 说为什么（domain.DocumentNumberAbsence 的
// 封闭两值：上线前开立、开立时单据编号时区未配置），有号时 DocumentNumberAbsence 为空串。
type ExceptionCaseCatalogueRow struct {
	CaseID                string
	DocumentNumber        string
	DocumentNumberAbsence string
	RootParcel            string
	ImpactScope           string
	ResponsibleTeam       string
	Phase                 string
	EstablishedAt         time.Time
	FirstResponse         *time.Time
	ClosedAt              *time.Time
	Conclusion            string
	MergedInto            string
	// MergedIntoNumber 是主案件的单据号；主案件没有号时为空串。
	MergedIntoNumber string
	FirstResponseBy  string
	ClosedBy         string
	// Founding 是这件案件为之而立的那条信号；没记是哪条信号立的案件缺席。
	Founding *CaseFoundingSignalRow
	// Notices 是案件上各条信号对客户走到的那几步，去重，次序不作数。
	Notices []string
	// 案件上挂着几样东西：信号（含为之而立的那一条）、证据、追偿事项、处置请求、并进来的案件。
	Signals         int64
	Evidence        int64
	Recoveries      int64
	DispositionAsks int64
	MergedCases     int64
}

// CaseFoundingSignalRow 是一件案件为之而立的信号，以及怎么立的。
type CaseFoundingSignalRow struct {
	EpisodeID  string
	Kind       string
	Confidence string
	StartedAt  time.Time
	EndedAt    *time.Time
	Linkage    string
	Grounds    string
	LinkedBy   string
}

// CaseEvidenceRow 是一件案件引用的一项证据：案件上管它叫什么、谁引的，证据项自己的来源、指纹与评价，以及为它备过的各份披露版本。
type CaseEvidenceRow struct {
	EvidenceID     string
	Label          string
	CitedBy        string
	CitedAt        time.Time
	Provider       string
	ContentDigest  string
	SubmittedAt    time.Time
	Appraisal      string
	AppraisalBasis string
	AppraisedBy    string
	AppraisedAt    *time.Time
	Disclosures    []EvidenceDisclosureRow
}

// EvidenceDisclosureRow 是为一项证据备好的一份披露版本：给谁看、脱敏后内容的指纹、何时备好的。
type EvidenceDisclosureRow struct {
	Scope          string
	RedactedDigest string
	PreparedAt     time.Time
}

// NotificationMilestoneNode 是通知过程的一个节点：封闭六值（GENERATED /
// SUBMITTED_TO_CHANNEL / CHANNEL_ACCEPTED / DELIVERED / FAILED / CUSTOMER_CONFIRMED，
// domain.NotificationMilestone），分别记录不覆盖。
type NotificationMilestoneNode struct {
	Milestone  string
	RecordedAt time.Time
}

// CustomerNotificationCatalogueRow 是客户异常通知册上列的一行：披露身份三维
// （客户+发作期+决定时刻）、披露依据、内容引用、要求时限、适用渠道与过程节点照行
// 转写。
//
// Content 是披露内容快照的**引用**不是快照正文——快照本体版本化在披露内容侧，列面
// 只指名。Milestones 整列照登记转写：渠道接受、送达与客户确认是数组里各自的节点，
// 读口不把它们折成一个「已通知」，哪个结果满足通知义务由客户合同与通知策略判断
// （CONTEXT 硬句），本行只带义务判据引用（Obligation）。
type CustomerNotificationCatalogueRow struct {
	NotificationID string
	Customer       string
	Episode        string
	DecidedAt      time.Time
	Policy         string
	Content        string
	Deadline       time.Time
	Channel        string
	Obligation     string
	Milestones     []NotificationMilestoneNode
	// ManualRecord 只在这份通知是人工告知后登记的时在场；缺席即经通知通道推送的（或尚未发出）。
	ManualRecord *ManualNotificationNote
}

// ManualNotificationNote 是人工告知的留痕：谁告知的、用什么方式、凭哪份原件、何时登记的。
type ManualNotificationNote struct {
	NotifiedBy string
	Method     string
	Original   string
	RecordedAt time.Time
}

// ClaimItemCatalogueRow 是客户索赔项册上列的一行：收到、通过资格审核、确认赔偿
// 责任是三个不同判断（CONTEXT 硬句），三判各自的格照行转写不压并。
//
// Screen 封闭三值（ELIGIBLE / INELIGIBLE / AWAITING_SUPPLEMENT，ADR-0051 的第三
// 态）；等待补充的四件（缺少材料、补充范围、通知依据、当前截止）只随该态在场。
// Conclusion 封闭四值，随行带结论时刻与复核截止；PriorConclusion 在场即复核换过版
// ——原结论保留在前版列（0004），不翻旧插新。DeadlineVersions 计补充期限的版本数
// （获批延期形成新版本，原期限保留在 claim_supplement_deadline）：期限历史逐版属
// 详情读口，列面只计数，把「从未设过期限」与「延过几次」分开。
//
// Applicant 是代提申请人引用（0018）：存量行缺席即空串，不代填客户自己。
//
// 页面「首次索赔期限」栏在存储上没有登记格（行上只有提交时刻与结论复核截止，首次
// 索赔期限是合同侧口径），本行不带那一键（票 06 Comments 记明）。**没有金额键**是
// 边界不是遗漏：赔付与追偿金额由 settlement-accounting 形成，本上下文只有索赔项本体。
//
// DocumentNumber 与 DocumentNumberAbsence 同 ExceptionCaseCatalogueRow。Batch 与 ItemID 是客户自己的批次号与项标识（外部
// 标识），单据号不取代它们。
type ClaimItemCatalogueRow struct {
	Batch                 string
	ItemID                string
	DocumentNumber        string
	DocumentNumberAbsence string
	Customer              string
	Applicant             string
	Contract              string
	Target                string
	Kind                  string
	SubmittedAt           time.Time
	Revision              int64
	Screen                string
	ScreenBasis           string
	MissingMaterials      string
	SupplementScope       string
	SupplementNotice      string
	SupplementDeadline    *time.Time
	DeadlineVersions      int64
	Conclusion            string
	ConcludedAt           *time.Time
	ReviewBy              *time.Time
	PriorConclusion       string
	Withdrawn             bool
	WithdrawnAt           *time.Time
	// Stage 是走到哪一步（domain.ClaimStage 的词），由读侧按三判与撤回推出。
	Stage             string
	ConclusionVersion int
	// CompensationCurrency 为空就是结算还没核定过赔付；CompensationMinor 是最近一次核定一共定给客户多少。
	CompensationCurrency string
	CompensationMinor    int64
}

// RecoveryMatterCatalogueRow 是追偿事项册上列的一行。Stage、NextDeadline 与 AcceptedMinor 由领域推出、写侧随每次保存落下，读侧照行转写。
//
// CaseDocumentNumber 与 ClaimDocumentNumber 是关联案件、关联索赔的单据号，没有就是空串。AmountCurrency 为空就是应追偿多少还没核定。
type RecoveryMatterCatalogueRow struct {
	MatterID            string
	Parcel              string
	Kind                string
	Counterparty        string
	Agreement           string
	Grounds             string
	LegalEntity         string
	CaseID              string
	CaseDocumentNumber  string
	ClaimBatch          string
	ClaimItem           string
	ClaimDocumentNumber string
	OpenedBy            string
	OpenedAt            time.Time
	Stage               string
	StageSince          time.Time
	NextDeadlineKind    string
	NextDeadline        *time.Time
	AmountCurrency      string
	AmountMinor         int64
	AcceptedMinor       *int64
	CollectedMinor      int64
}

// TriageReviewRead 是异常分诊与处置协调页（exception-triage）的伴生列表读端口。
type TriageReviewRead interface {
	ListSignalEpisodes(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[SignalEpisodeCatalogueRow], error)
	ListDispositionRequests(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[DispositionRequestCatalogueRow], error)
}

// CaseReviewRead 是异常案件页（exception-cases）的伴生列表读端口。
//
// 刻意没有可见性缺口的方法：visibility_gap 表在场，但案件页没有缺口栏——缺口是
// 「预期观察届满未得」的证明，行内没有延误/遗失判断，页面栏目也没给它位置；无栏
// 可供就不设读法，造一个没人消费的册子只会引人把缺口读成案件（票 06 Comments 记明）。
type CaseReviewRead interface {
	ListExceptionCases(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ExceptionCaseCatalogueRow], error)
	// ListCaseEvidence 交出一件案件引用的各项证据，先引的在前。案件不在册、或按它的包裹不在看得见的客户里，答 false。
	ListCaseEvidence(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		id domain.CaseID,
	) ([]CaseEvidenceRow, bool, error)
}

// ClaimsRecoveryReviewRead 是索赔与追偿页（claims-recovery）三个页签的伴生列表读
// 端口。
//
// 材料收讫册（claim_material_receipt）刻意没有方法：页签栏目里没有收讫列——收讫
// 减撤销的在手口径属资格审核的证据视图，不是本页列面（票 06 Comments 记明）。
type ClaimsRecoveryReviewRead interface {
	ListCustomerNotifications(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[CustomerNotificationCatalogueRow], error)
	ListClaimItems(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ClaimItemCatalogueRow], error)
	ListRecoveryMatters(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[RecoveryMatterCatalogueRow], error)
}
