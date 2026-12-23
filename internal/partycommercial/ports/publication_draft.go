package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 待批准发布载体与审批职责规则的端口（ADR-0126 Decision 三）。单立一个文件而不进 ports.go：
// 载体不是商业版本，任何解析读不到它，与 PublicationRegistry 那一族的只增登记不同源——它是本上下文
// 唯一一处就地更新的行（`待批准`期间的修订替换行、批准与发布推进状态），理由写在 ADR-0126 Decision 三：
// 权威记录是发布后的 commercial_version，那一册照旧只插不改。

// PublicationDraftSubmitOutcome 是录入落点的封闭代数（ADR-0031 的纪律：重放与修订都不是 error）。
type PublicationDraftSubmitOutcome uint8

const (
	PublicationDraftSubmitOutcomeInvalid PublicationDraftSubmitOutcome = iota
	// PublicationDraftSaved：新的一行。
	PublicationDraftSaved
	// PublicationDraftReplayed：同版本同内容再录，行一字不动——不论载体此刻在哪一格。
	PublicationDraftReplayed
	// PublicationDraftRevised：`待批准`期间换了内容，行被替换（正文、摘要、录入者与时刻随之更新）。
	PublicationDraftRevised
	// PublicationDraftContentFixed：载体已`已批准`或`已发布`，内容固定；换内容要另起版本号。
	PublicationDraftContentFixed
	PublicationDraftUnchangedAfterReturn
)

func (outcome PublicationDraftSubmitOutcome) String() string {
	switch outcome {
	case PublicationDraftSaved:
		return "SAVED"
	case PublicationDraftReplayed:
		return "REPLAYED"
	case PublicationDraftRevised:
		return "REVISED"
	case PublicationDraftUnchangedAfterReturn:
		return "UNCHANGED_AFTER_RETURN"
	case PublicationDraftContentFixed:
		return "CONTENT_FIXED"
	default:
		return ""
	}
}

// PublicationDraftAdvanceOutcome 是状态推进（批准 / 发布）落点的封闭代数。推进带条件：库上那一行必须仍是
// 推进所基于的那份（前一格状态、同一摘要），否则答`已被替换`而不是盖过去——两个操作者对同一载体先后动手时，
// 后到的那个要重读再来。
type PublicationDraftAdvanceOutcome uint8

const (
	PublicationDraftAdvanceOutcomeInvalid PublicationDraftAdvanceOutcome = iota
	PublicationDraftAdvanced
	PublicationDraftAdvanceNotFound
	PublicationDraftAdvanceSuperseded
)

func (outcome PublicationDraftAdvanceOutcome) String() string {
	switch outcome {
	case PublicationDraftAdvanced:
		return "ADVANCED"
	case PublicationDraftAdvanceNotFound:
		return "NOT_FOUND"
	case PublicationDraftAdvanceSuperseded:
		return "SUPERSEDED"
	default:
		return ""
	}
}

// PublicationDraftRegistry 是载体的存取面：录入（一版一行）、按版本身份点读、推进状态。
//
// 读回的载体经 domain.RehydratePublicationDraft 重建，快照折回再算一遍与列上摘要比；写口按框架合同无事务
// 即拒（RequireExecutor），录入 / 批准 / 发布三口各自一笔事务，发布那一笔与受控发布用例同事务。
//
// LoadDraft 遇到本构建折不回正文的行，交回的错误链里带 *domain.UnreadablePublicationDraft（也认
// domain.ErrPublicationDraftNotReadable）：那一行存在、只是读不回，用例据它的状态与摘要答业务格，不当技术失败。读不回只收
// 两类成因（列上的规范化版本不认得，或文档带着构造门收紧后拒绝的内容）；行本身坏了（domain.ErrInvalidRehydratedPublicationDraft，
// 含文档自身立不住）是普通错误。SubmitDraft 撞键后的读回遇到读不回的行：已不在`待批准`的答`内容已固定`（读不回的行不可能
// 与这次录入是同一次录入）；仍在`待批准`的行不会让修订落空（修订条件含快照文档），那只可能是行又被别的写者动过，按错误交回。
type PublicationDraftRegistry interface {
	SubmitDraft(ctx context.Context, draft domain.PublicationDraft) (PublicationDraftSubmitOutcome, error)
	LoadDraft(
		ctx context.Context,
		tenant domain.TenantID,
		kind domain.CommercialObjectKind,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (domain.PublicationDraft, bool, error)
	// AdvanceDraft 把一份已在领域推进过状态的载体写回：`已批准`写回时库上必须是`待批准`，`已发布`写回时
	// 库上必须是`已批准`，且摘要相同。
	AdvanceDraft(ctx context.Context, draft domain.PublicationDraft) (PublicationDraftAdvanceOutcome, error)
}

// ApprovalDutyRuleSaveOutcome 是审批职责规则登记落点的封闭代数，判据同各正文册（ADR-0031）。
type ApprovalDutyRuleSaveOutcome uint8

const (
	ApprovalDutyRuleSaveOutcomeInvalid ApprovalDutyRuleSaveOutcome = iota
	ApprovalDutyRuleSaved
	ApprovalDutyRuleAlreadyRegistered
	ApprovalDutyRuleContentConflict
)

func (outcome ApprovalDutyRuleSaveOutcome) String() string {
	switch outcome {
	case ApprovalDutyRuleSaved:
		return "SAVED"
	case ApprovalDutyRuleAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case ApprovalDutyRuleContentConflict:
		return "CONTENT_CONFLICT"
	default:
		return ""
	}
}

// ApprovalDutyRuleView 按租户读审批职责规则（PAR-COM-18）。found=false 就是未登记——批准门据此答`未配置`、
// 不放行（ADR-0126 Decision 三；分界句同 ADR-0052：读一个空登记册并如实答未配置不是默认实现）。
type ApprovalDutyRuleView interface {
	LoadApprovalDutyRule(ctx context.Context, tenant domain.TenantID, at time.Time) (domain.ApprovalDutyRule, bool, error)
}

// ApprovalDutyRuleRegistry 在读口之上加登记写口。规则是租户治理参数（实例半边）：登记入口是 parcel-commercial 的受控
// 命令行 register-approval-duty-rule（ADR-0362），治理 HTTP 写面仍按 ADR-0085 决定四那一族另裁。一租户一条、
// 撞键不覆盖：同内容是重放，异内容是冲突——改规则今天没有入口。
type ApprovalDutyRuleRegistry interface {
	ApprovalDutyRuleView
	SaveApprovalDutyRule(ctx context.Context, rule domain.ApprovalDutyRule) (ApprovalDutyRuleSaveOutcome, error)
}

// PublicationDraftRead 是待批准发布载体的读回面（ADR-0314 决定一）：管理台的待批准列表与批准者翻看一份载体用它。
// 单立一个接口而不并进 PublicationDraftRegistry 的方法表，判据同各册目录读口与写口分立的那条：读面不持有写口，
// 只声明自己用到的方法；生产装配交入的仍是同一只载体册适配器。
//
// 载体读回来都经重建门（domain.RehydratePublicationDraft）：快照折回正文再算一遍与列上摘要比。本构建折不回正文的行不让
// 整页答不出，也不被悄悄跳过——列表里它作为 OpenPublicationDraft 的读不回一格带着库上剩下的事实在场，批准者看得见这一份在、
// 为何动不了；行本身坏了（重建门因行数据而拒）让整次答案未形成，不交一份缺了行的列表。只列还没发布的（`待批准`与`已批准`）：
// 发布后载体只是历史痕迹，权威记录是那一册里的商业版本，目录读口已经交出。
//
// LoadDraft 对读不回的行的答法同 PublicationDraftRegistry。
type PublicationDraftRead interface {
	LoadDraft(
		ctx context.Context,
		tenant domain.TenantID,
		kind domain.CommercialObjectKind,
		objectID domain.CommercialObjectID,
		version domain.CommercialVersionLabel,
	) (domain.PublicationDraft, bool, error)
	// ListOpenDrafts 收端点按 OpenPublicationDraftPages 解出的查询对象，答租户名下还没发布的载体的一页（ADR-0144），缺省按
	// 录入时刻由新到旧；Limit 非正拒，没有就交空页。读不回的行同样占页里的位置、计入总数。
	ListOpenDrafts(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[OpenPublicationDraft], error)
}

// OpenPublicationDraft 是未发布列表里的一行，恰有一格在场：折得回的是整份载体，本构建折不回正文的只剩库上的事实。
// 取值走 ReadableOpenDraft / UnreadableOpenDraft，读取走 Draft / Unreadable，两个读取口互斥。
type OpenPublicationDraft struct {
	readable   domain.PublicationDraft
	unreadable *domain.UnreadablePublicationDraft
}

func ReadableOpenDraft(draft domain.PublicationDraft) OpenPublicationDraft {
	return OpenPublicationDraft{readable: draft}
}

func UnreadableOpenDraft(unreadable *domain.UnreadablePublicationDraft) OpenPublicationDraft {
	return OpenPublicationDraft{unreadable: unreadable}
}

// Draft 交回折得回的载体；这一行读不回时第二个返回值为假。
func (open OpenPublicationDraft) Draft() (domain.PublicationDraft, bool) {
	return open.readable, open.unreadable == nil
}

// Unreadable 交回读不回的行的事实；这一行折得回时第二个返回值为假。
func (open OpenPublicationDraft) Unreadable() (*domain.UnreadablePublicationDraft, bool) {
	return open.unreadable, open.unreadable != nil
}

// PublicationDraftReturns 把一份待批准的稿退回给提交人，写明原因；编号与版本留着，改过重交才可再批。稿在这之间变过就答假。
type PublicationDraftReturns interface {
	ReturnDraft(ctx context.Context, draft domain.PublicationDraft, actor, reason string, at time.Time) (bool, error)
}
