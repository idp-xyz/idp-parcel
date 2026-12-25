package ports

import (
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// 本文件是本上下文各列表读口的查询声明（ADR-0144 决定三、四、七；票 catalogue-read-pagination-rollout/03）：可排维与筛选维按
// 答复体的 JSON 字段名点名，查询对象由端点按它解出，各维落到哪一列在 postgres 读面里。
//
// 缺省序保迁移前的次序（该票 spec「缺省序保今天的次序」）；同刻的行按标识与排序维同向收尾（spec「行标识取登记表主键去掉租户
// 那几段」），所以迁移前按标识正序收尾的各册如今同刻倒序收尾。可排维在缺省维之外只放出管理台表格今天已能排的列；筛选维只放出
// 各册的状态或封闭词表，q 覆盖册上列出的标识与名称（spec「可排维、筛选维从小放」）。按 registry 或 kind 分派的端点，选择器的
// 每个取值各是一册、各有册名，选择器键登为 Selectors，不兼作筛选维（决定四）。

// TrackingProjectionPages 是运营追踪投影查阅列表那一支（GET /tracking-projections；不带 version，也不是只点名一件 parcel）的声明；
// 按一件包裹或按版本取单件的两支不经它。
//
// 本册一个包裹一行（它的当前版），按包裹计量。缺省序是推导时刻倒序、同刻按包裹倒序，与迁移前同一口径。推导时刻随重推导前移：
// 倒序翻页时，途中被重推导的包裹挪到已翻过的那头，本轮可能不再见到它；正序翻页时它挪到游标之后，可能在后面的页再出现一次。
// lastMovedAt 按货最近一次有动静的业务时刻排，正序就是最久没动静的在前；standing 是旅程此刻在哪一格（domain.ProjectionStanding），
// 两样都从投影条目派生。parcel 放出作筛选维，运单列表据它一次问清一页运单的各件走到哪一步。q 覆盖包裹与版本，与 parcel 同时给时
// 两边认到哪边都算：照号认到的包裹与按字面搜到的一起列出来。
var TrackingProjectionPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "tracking-projections",
	Sorts: []cataloguepage.SortDimension{
		{Name: "derivedAt", Kind: cataloguepage.Instant},
		{Name: "lastMovedAt", Kind: cataloguepage.Instant},
		{Name: "parcel", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "derivedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "parcel"},
		{Name: "standing", Vocabulary: cataloguepage.Words[domain.ProjectionStanding]()},
	},
})

// ExceptionCasePages 是异常案件查阅（GET /exception-case-records）的声明。
//
// 缺省序是建立时刻倒序，与迁移前同一口径。管理台案件表还能按单据号排，但单据号可空（未取得号的案件该格为空），当不了键集游标的
// 排序列（spec「可排维与行标识的列必须非空」），不放出。phase 放出作筛选维（决定四：有状态的册至少放出状态一维），词表取自领域 CasePhase。q 覆盖案件标识、
// 单据号、根包裹与责任团队；检索词先认成包裹标识的，再按 parcel 点名一起问。parcel 收案件上的任何一件货：根包裹，和别的货并进来的信号所在的包裹。
// phase 给分面计数：谁该接单、谁在办，数字就在胶囊上。
// main 点名并进某一件案件的那些；case 点名一件，打开单张时用；kind 是这件案件为之而立的那条信号的种类，没记是哪条信号立的案件不
// 落在任何一种上。
var ExceptionCasePages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "exception-case-records",
	Sorts: []cataloguepage.SortDimension{
		{Name: "establishedAt", Kind: cataloguepage.Instant},
		{Name: "rootParcel", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "establishedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "phase", Vocabulary: cataloguepage.Words[domain.CasePhase](), Facet: true},
		{Name: "parcel"},
		{Name: "case"},
		{Name: "main"},
		{Name: "kind"},
	},
})

// SignalEpisodePages 是分诊查阅信号发作期一册（GET /exception-triage-records?registry=signal-episode）的声明。
//
// 缺省序是开始时刻倒序，与迁移前同一口径；同刻收尾从库内序号换成发作期标识，标识取登记表主键（只有发作期标识这一段，不含租户）。lastHitAt 随每次命中
// 前移：按它倒序翻页时，途中再被命中的发作期挪到已翻过的那头，本轮可能不再见到它；正序翻页时它挪到游标之后，可能在后面的页
// 再出现一次。outcome 是行上已记下的分诊结论
// （triage.outcome），词表取自领域 TriageOutcome，尚未分诊的发作期不落在任何一个词上；它只按已有结论收窄，不是分诊决定参数。
// step 是这条信号此刻停在哪一步（词表取自领域 SignalStep），notice 是对它的客户走到哪一步（词表取自领域
// CustomerNoticeStage），两维都由行上已有的事实推出、都给分面计数：要复核的与要告诉客户的各成一队。ongoing 是影响还在不在。
// parcel、kind、case、episode 按标识点名；customer 点名要告诉的货主客户账户，还没看过要不要告诉的不落在任何一个账户上。q 覆盖发作期
// 标识、包裹、信号种类，与要告诉的账户、通知标识、通知渠道；检索词先认成包裹标识的，再按 parcel 点名一起问。
var SignalEpisodePages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "exception-triage-records/signal-episode",
	Sorts: []cataloguepage.SortDimension{
		{Name: "startedAt", Kind: cataloguepage.Instant},
		{Name: "lastHitAt", Kind: cataloguepage.Instant},
		{Name: "parcel", Kind: cataloguepage.Text},
	},
	DefaultSort: cataloguepage.Sort{Field: "startedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "outcome", Vocabulary: cataloguepage.Words[domain.TriageOutcome]()},
		{Name: "step", Vocabulary: cataloguepage.Words[domain.SignalStep](), Facet: true},
		{Name: "notice", Vocabulary: cataloguepage.Words[domain.CustomerNoticeStage](), Facet: true},
		{Name: "ongoing", Vocabulary: cataloguepage.BooleanVocabulary()},
		{Name: "parcel"},
		{Name: "kind"},
		{Name: "case"},
		{Name: "episode"},
		{Name: "customer"},
	},
	Selectors: []string{"registry"},
})

// DispositionRequestPages 是分诊查阅处置请求一册（GET /exception-triage-records?registry=disposition-request）的声明。
//
// 缺省序是发出时刻倒序，与迁移前同一口径。judgment 是源上下文答复的走向，词表取自领域 SourceJudgment，尚无答复的请求不落在
// 任何一个词上；被替代的请求照列，也按它自己的答复参与筛选。q 覆盖请求标识、案件标识、案件单据号与请求的动作。
var DispositionRequestPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "exception-triage-records/disposition-request",
	Sorts: []cataloguepage.SortDimension{
		{Name: "sentAt", Kind: cataloguepage.Instant},
	},
	DefaultSort: cataloguepage.Sort{Field: "sentAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "judgment", Vocabulary: cataloguepage.Words[domain.SourceJudgment]()},
	},
	Selectors: []string{"registry"},
})

// CustomerNotificationPages 是理赔追偿查阅客户通知一册（GET /claims-recovery-records?registry=customer-notification）的声明。
//
// 缺省序是决定时刻倒序，与迁移前同一口径。通知的进度是行上逐节点登记的序列，答复不把它折成「最新状态」单值，本册也就没有可筛的
// 状态一维。q 覆盖通知标识、客户、发作期与渠道。
var CustomerNotificationPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "claims-recovery-records/customer-notification",
	Sorts: []cataloguepage.SortDimension{
		{Name: "decidedAt", Kind: cataloguepage.Instant},
	},
	DefaultSort: cataloguepage.Sort{Field: "decidedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Selectors:   []string{"registry"},
})

// ClaimItemPages 是理赔追偿查阅索赔项一册（GET /claims-recovery-records?registry=claim-item）的声明。
//
// 缺省序是提交时刻倒序，与迁移前同一口径；标识是批次与索赔项两段。stage 是走到哪一步（词表取自领域 ClaimStage），办理的人按它找自己
// 该办的，所以给分面计数。索赔项的状态分在两判上：资格审核 screen（词表取自领域
// EligibilityScreen）与责任结论 conclusion（词表取自领域 LiabilityConclusion），各放出一维，两维之间为与；尚未审核或尚无结论的
// 项不落在那一维的任何词上。q 覆盖批次、索赔项、单据号、客户、目标与索赔类型；parcel 是索赔的那件包裹，与 q 取或：人搜的运单号先认成
// 包裹，两样命中哪样都算。customer 是客户账户，kind 是索赔类型。
var ClaimItemPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "claims-recovery-records/claim-item",
	Sorts: []cataloguepage.SortDimension{
		{Name: "submittedAt", Kind: cataloguepage.Instant},
	},
	DefaultSort: cataloguepage.Sort{Field: "submittedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text, cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "stage", Vocabulary: cataloguepage.Words[domain.ClaimStage](), Facet: true},
		{Name: "screen", Vocabulary: cataloguepage.Words[domain.EligibilityScreen]()},
		{Name: "conclusion", Vocabulary: cataloguepage.Words[domain.LiabilityConclusion]()},
		{Name: "parcel"},
		{Name: "customer"},
		{Name: "kind"},
	},
	Selectors: []string{"registry"},
})

// RecoveryMatterPages 是理赔追偿查阅追偿事项一册（GET /claims-recovery-records?registry=recovery-matter）的声明。
//
// 缺省序是立项时刻倒序；stageSince 是停在这一步的起点，待办按它取等得最久的；dueAt 是还没赶上的期限里最早的那一刻，没有期限的排在最后。
// stage 是走到哪一步（词表取自领域 RecoveryStage），写侧随每次保存落下。q 覆盖事项标识、包裹、相对方、案件单据号与索赔单据号；parcel 与
// q 取或，counterparty 是相对方，kind 是损失类型。
var RecoveryMatterPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "claims-recovery-records/recovery-matter",
	Sorts: []cataloguepage.SortDimension{
		{Name: "openedAt", Kind: cataloguepage.Instant},
		{Name: "stageSince", Kind: cataloguepage.Instant},
		{Name: "dueAt", Kind: cataloguepage.Instant},
	},
	DefaultSort: cataloguepage.Sort{Field: "openedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters: []cataloguepage.FilterDimension{
		{Name: "stage", Vocabulary: cataloguepage.Words[domain.RecoveryStage](), Facet: true},
		{Name: "parcel"},
		{Name: "counterparty"},
		{Name: "kind"},
	},
	Selectors: []string{"registry"},
})

// 目录查阅（GET /visibility-catalogues?kind=）各册。版本册的缺省序是生效起点倒序，与迁移前同一口径，标识是版本；版本行的当前与
// 已闭只由生效区间分辨，没有状态一格，不放筛选维，q 覆盖版本与批准人。声明册各按自己的键正序，键即标识，q 覆盖键与版本或渠道。

// MilestoneMappingCataloguePages 是里程碑映射版本册（kind=MILESTONE_MAPPING）的声明。
var MilestoneMappingCataloguePages = versionCataloguePages("visibility-catalogues/MILESTONE_MAPPING")

// TriageRuleCataloguePages 是分诊规则版本册（kind=TRIAGE_RULE）的声明。
var TriageRuleCataloguePages = versionCataloguePages("visibility-catalogues/TRIAGE_RULE")

// DisclosurePolicyCataloguePages 是披露策略版本册（kind=DISCLOSURE_POLICY）的声明。
var DisclosurePolicyCataloguePages = versionCataloguePages("visibility-catalogues/DISCLOSURE_POLICY")

// ExceptionDisclosureRuleCataloguePages 是异常披露规则版本册（kind=EXCEPTION_DISCLOSURE_RULE）的声明。
var ExceptionDisclosureRuleCataloguePages = versionCataloguePages("visibility-catalogues/EXCEPTION_DISCLOSURE_RULE")

// NotificationPolicyCataloguePages 是通知策略册（kind=NOTIFICATION_POLICY）的声明：一条披露策略引用一行，按策略引用正序。
var NotificationPolicyCataloguePages = keyedCataloguePages("visibility-catalogues/NOTIFICATION_POLICY", "policy")

// ClaimEligibilityCataloguePages 是索赔资格目录（kind=CLAIM_ELIGIBILITY）的声明：一个合同责任范围一行，按合同正序。
var ClaimEligibilityCataloguePages = keyedCataloguePages("visibility-catalogues/CLAIM_ELIGIBILITY", "contract")

// ClaimAuthorizationCataloguePages 是索赔代提授权目录（kind=CLAIM_AUTHORIZATION）的声明：一个货主客户账户一行，按客户正序。
var ClaimAuthorizationCataloguePages = keyedCataloguePages("visibility-catalogues/CLAIM_AUTHORIZATION", "customer")

// ConflictSignalRuleCataloguePages 是冲突信号规则册（kind=CONFLICT_SIGNAL_RULE）的声明。
//
// 缺省序按信号种类正序，不取决定三建议的登记时刻倒序：迁移前就按它排（spec「缺省序保今天的次序」），且这本册一个租户至多一行，
// 主键去掉租户段后不剩一段可作标识，就拿行上的信号种类当标识——一租户一行之下它在租户内唯一，任何次序排出来都是同一页。
var ConflictSignalRuleCataloguePages = keyedCataloguePages("visibility-catalogues/CONFLICT_SIGNAL_RULE", "signalKind")

// DepartureGateSignalRuleCataloguePages 是出发门禁阻断信号规则册（kind=DEPARTURE_GATE_SIGNAL_RULE）的声明，判据同冲突信号规则册。
var DepartureGateSignalRuleCataloguePages = keyedCataloguePages("visibility-catalogues/DEPARTURE_GATE_SIGNAL_RULE", "signalKind")

func versionCataloguePages(name string) *cataloguepage.Catalogue {
	return cataloguepage.MustCatalogue(cataloguepage.Spec{
		Name: name,
		Sorts: []cataloguepage.SortDimension{
			{Name: "effectiveFrom", Kind: cataloguepage.Instant},
		},
		DefaultSort: cataloguepage.Sort{Field: "effectiveFrom", Descending: true},
		Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
		Selectors:   []string{"kind"},
	})
}

func keyedCataloguePages(name, key string) *cataloguepage.Catalogue {
	return cataloguepage.MustCatalogue(cataloguepage.Spec{
		Name:        name,
		Sorts:       []cataloguepage.SortDimension{{Name: key, Kind: cataloguepage.Text}},
		DefaultSort: cataloguepage.Sort{Field: key},
		Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
		Selectors:   []string{"kind"},
	})
}

// ETAPredictionPages 是 ETA 预测查阅（GET /eta-prediction-records）的声明。
//
// 一条预测线（包裹、里程碑、来源）一行，上列它的当前版。缺省序是预测时刻倒序：新近形成的在前。预测时刻随新版本前移——倒序翻页时
// 途中出了新版的那条线挪到已翻过的那头，本轮可能不再见到它。行标识是版本标识（租户内唯一）。parcel 放出作
// 筛选维：物流动态据它一次问清一页包裹各自几时到。q 覆盖包裹、里程碑、来源与版本，与 parcel 同时给时两边认到哪边都算。
var ETAPredictionPages = cataloguepage.MustCatalogue(cataloguepage.Spec{
	Name: "eta-prediction-records",
	Sorts: []cataloguepage.SortDimension{
		{Name: "predictedAt", Kind: cataloguepage.Instant},
	},
	DefaultSort: cataloguepage.Sort{Field: "predictedAt", Descending: true},
	Identity:    []cataloguepage.ValueKind{cataloguepage.Text},
	Filters:     []cataloguepage.FilterDimension{{Name: "parcel"}},
})
