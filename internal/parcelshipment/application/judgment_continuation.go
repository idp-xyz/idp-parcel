package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// JudgmentPendingReason 指名本轮为何有一件事没有办完：多数取值说的是接受判断任务没能推进，
// `ControlReleasePending` 说的是一份接受已确定不成立的版本（决定已经成立，或已被新提交版本取代）
// 占下的资金没能确定放掉、重放可能放得掉。提供方确定不受理的释放不在这一格（ADR-0282 决定一、二）。两类共用一个封闭集合，是因为续办引用由「原因 + 范围」派生，原因分成
// 两套会让同一范围派生出两族互不相认的引用。
//
// 它是封闭集合而非自由文本，这样未决才能按依赖阶段分类统计——用例的可观测性一节明禁用自由
// 文本聚合原因维度。取值与产生它的那条路径同时出现。
//
// 依赖调不通也在这里取值，而不是上抛技术错误。用例把`依赖不可用`列为`尚未决定`的成因，
// 并要求该结果返回未决原因与安全续办引用，而一个 error 两样都给不出。指名是哪个依赖停了，
// 也比一句错误文本更能保住「权威答不出」与「本地坏了」的区别——后者正是上抛想护住的东西。
//
// 这不等于吞掉错误：破坏不变量的失败仍然上抛。分界与 settlement-accounting 一致——依赖
// 答不出是业务结果，取回的东西根本不属于这个请求则是编程错误。
type JudgmentPendingReason uint8

const (
	PendingReasonNone JudgmentPendingReason = iota
	CommercialBasisNotApplicable
	// CommercialBasisProductOutsideContract 是`不适用`里说得出缘故的一种：合同写明了可用产品，委托要的不在其中。
	CommercialBasisProductOutsideContract
	CommercialBasisUndetermined
	CommercialBasisUnavailable
	AdoptedCommercialBasisNotRecorded
	CommercialBasisSuperseded
	// 第三阶段取回那一步的两种拒绝。与第二阶段的 *AsOfBasisNotResolved 各自成格：运营要
	// 知道停的是哪一阶段，而续办引用由原因派生，共用会把两阶段的续办路径并成一条。
	CommercialRevalidationBasisNotResolved
	CommercialRevalidationInputNotAccepted
	ReachabilityAsOfNotDeclared
	ReachabilityAsOfBasisNotResolved
	ReachabilityAsOfNotConfigured
	ReachabilityAsOfUnavailable
	ReachabilityAsOfValueRejected
	ReachabilityAsOfInputNotAccepted
	ReachabilityAuthorityUnavailable
	ReachabilityJudgmentNotFormed
	ReachabilityRequestConflict
	ReachabilityRequestNotAccepted
	// 提交前重校可达性那一步（AT-PS-037）的五格，与商业第三阶段的分格同一套理由：`已换代`
	// 要重新请求判断（形成决定那一步就地重判，只在没接重判那一口时停在这一格），`未找回`同为重判但可观测性是关联丢失，`无法判定`与`答不出`
	// 等权威恢复，`入参未受理`要本方改引用——续办引用由原因派生，压格就会让不同的缺口共用
	// 一条引用。
	ReachabilityJudgmentSuperseded
	ReachabilityRevalidationJudgmentNotFound
	ReachabilityRevalidationUndetermined
	ReachabilityRevalidationUnavailable
	ReachabilityRevalidationInputNotAccepted
	FinancialControlAsOfNotDeclared
	FinancialControlAsOfBasisNotResolved
	FinancialControlAsOfNotConfigured
	FinancialControlAsOfUnavailable
	FinancialControlAsOfValueRejected
	FinancialControlAsOfInputNotAccepted
	FinancialControlUnavailable
	FinancialControlNotFormed
	FinancialControlRequestConflict
	FinancialControlRequestNotAccepted
	JudgmentNotRecorded
	ShipmentRequestUnavailable
	ManualReviewPolicyNotDeclared
	RecordedJudgmentsUnavailable
	DecisionIdentityUnavailable
	AcceptanceJudgmentIncomplete
	DecisionNotRecorded
	ControlReleasePending
	RejectionAuthorityUnavailable
	CustomerSupplementPending
	ManualReviewPending
	WithdrawalAuthorityUnavailable
	SourceDataAmendmentAuthorityUnavailable
	SourceDataRuleUnavailable
	SourceDataVersionIdentityUnavailable
	AmendedRequestNotSaved
	// 受控补充的两格：版本/任务身份签发不出（建单期工厂答不出，重试即可），与换代后的
	// 委托没落库（新版本要重放这次补充）。与修订那两格分开，续办引用按原因派生，共用会
	// 让两条路的续办互相认领。
	SubmissionIdentityUnavailable
	SupplementedRequestNotSaved
	SourceDataVersionNotHandedOff
	// AcceptanceDecisionNotHandedOff 说的是决定已越过提交边界、它的发布意图没能确定交出。
	// 与 ControlReleasePending 同类：不是判断没推进，是一件已定的事留下的随附事项——这里是已成立的
	// 决定，那里是接受已确定不成立的版本。
	AcceptanceDecisionNotHandedOff
	// StaleShipmentRequestRevision 说的是保存被并发写入抢先：这一份聚合读出来之后，有人
	// 先落了一步。它与`决定没落库`分开，因为两者的运维含义相反——一个可能是库坏了，一个是
	// 正常竞争，而续办引用由原因派生，压成一格会让两种缺口共用同一条引用。
	//
	// 各保存调用点共用它，不按调用点拆：引用由原因**与范围**共同派生，而各处的范围本就
	// 不同（资料修订那一处取的是修订请求自己的身份加资料范围）。拆开不会让引用更可分，只会
	// 让未决统计多几行说同一件事。
	StaleShipmentRequestRevision

	// 各授权端口自己的`授权规则未配置`（下面逐格具名；复核授权那一支的同名格在它自己的结果
	// 集合里，不进本枚举）。它与同一支上的 *AuthorityUnavailable 分开：后者是授权服务答不出、
	// 等它恢复，前者是这个范围此刻一条现行规则都没有、等租户把 `PAR-COM-14` 登记上。压成一格
	// 会对着一个没配置的租户参数无休止内部重试，而重试永远等不到一次登记——
	// `ReachabilityAsOfNotConfigured` 早为同一个参数写过这句话。
	//
	// 各格不共用：续办引用由原因**与范围**共同派生，而每一支催的是不同的授权规则（运营侧
	// 拒绝权、客户撤回权、资料修订权），共用会让运维拿一条引用查回来另一种缺口。
	RejectionAuthorityRulesNotConfigured
	WithdrawalAuthorityRulesNotConfigured
	SourceDataAmendmentAuthorityRulesNotConfigured

	// OperatorRegistrationWaitNotSaved 说的是`等待运营登记`那一停没能落库（ADR-0094 Decision 五）。
	//
	// 它与 *AsOfNotConfigured 分开，而且必须分开：那两格是消费门提交暂停的凭据，暂停没落库就交
	// 它们，等待态会随本轮回滚蒸发而投递已被记为完毕，队列上从此没有这份委托。改交本格，消费门
	// 照旧回滚重投，下一轮重新走到这里。它与 DecisionNotRecorded 同族不同格：那一格说的是决定，
	// 这一格说的是决定之前的等待态；续办引用由原因派生，共用会让两种缺口拿到同一条引用。
	OperatorRegistrationWaitNotSaved

	// CustomerSupplementWaitNotSaved 是同一道护栏在`等待受控补充`上的那一格（ADR-0094 Decision 五；ADR-0381
	// 决定四）：申报不全要停等客户补件，而带等待态与缺口的聚合没能落库。不与上一格共用：续办引用由原因派生，
	// 两种等待各有自己的队列与续办方，共用会让运维拿一条引用查回来另一种缺口。归内部重试，下一轮重新走到这里。
	CustomerSupplementWaitNotSaved

	// 资料修订问矩阵之前先判「资料修订阶段」（PS CONTEXT 词条；ADR-0118），那一步的两格。
	//
	// `判不出`是六格事实里有答`不知道`的：关务与装袋两只读面接的是提供方的真读面，提供方对这个包裹
	// 答不出的那一格如实答不知道（ADR-0118），重试改不了它，不是等某个权威恢复，也不是等租户登记；
	// `事实读不回`是某个口调不通，等它恢复。
	// 两格分开的理由与矩阵那两格（SourceDataRuleUnavailable 对 NotDeclared）一字不差：合成一格，
	// 续办方就不知道该重试还是该去接线。两格都只有本方推得动，落在下面 resumePath 的 default 上。
	SourceDataAmendmentStageUndetermined
	SourceDataAmendmentStageFactUnavailable

	// AuthorizedDispositionPending 说的是接受判断任务停在`等待授权处置`（ADR-0132 决定二）：接受前财务
	// 控制按共同通过条件不成立，而全部受限项在策略正文里登记的失败处置都是`进入授权处置`，去向待
	// 授权角色选。它与 ManualReviewPending / CustomerSupplementPending 同组——续办方在进程之外，消费门
	// 按本原因提交入账，编排交回它之前先把带等待态的聚合 Save 落库（ADR-0086 决定一那道护栏原样扩用）。
	AuthorizedDispositionPending

	// 形成控制判断那一步经本上下文自己的商业缝读受限项的失败处置（ADR-0132 决定三）的两格。
	//
	// `读口答不出`是那条缝调不通，等它恢复；`未形成`是正文那一侧没有可读的行、或范围下缺受限项那一种类
	// 的行——SA 刚按同一份正文执行完控制，这只可能是换版竞争或坏数据，恢复动作是重读，不折成任一去向
	// （也不折成 REJECT）。两格分开的理由同 SourceDataRuleUnavailable 对 NotDeclared：合成一格，续办方
	// 就不知道该等缝恢复还是该去查那一版正文。两格都只有本方推得动，落在下面 resumePath 的 default 上。
	ControlDispositionUnavailable
	ControlDispositionNotFormed

	// ReachabilityJudgmentFormedUnderAnotherResolution 说的是本版某成员的可达性判断是在别的
	// 解析下形成的，当前采用的解析下还没有该成员的一份。恢复动作是按新解析再推进一次判断。
	//
	// 它与 ReachabilityJudgmentSuperseded 分开：那一格是网络视图换代（AT-PS-037），这一格是
	// 解析换了、旧判断还在。续办引用按原因派生，压进同一格会让两种缺口共用一条引用。
	ReachabilityJudgmentFormedUnderAnotherResolution

	// FinancialControlNotConfigured 说的是接受前财务控制停在一个只有运营登记推得动的缺口上，而那次
	// 登记会发信封来重驱（端口的`未配置`格）。它与 FinancialControlNotFormed 只差恢复动作：后者等依赖
	// 自己回来，回滚重投是对的；这一格重投一万次也长不出一次登记，烧完预算之后委托停在`已提交`、
	// 再没有东西来推它（ADR-0094 Context 那一幕）。
	//
	// 哪一种未配置停在这里由提供方的原因引用分开（作用域、策略、授信各一个），引用随范围参与续办
	// 派生，所以同一原因下的几种缺口仍各拿一条续办引用。
	FinancialControlNotConfigured

	// 各授权端口自己的`授权适用冲突`（ADR-0261 决定三）：同一刻多于一条授予允许这次请求，或委派方不同的多条委派
	// 命中。权威允许了，只是答不出采用哪一版，所以既不是`未获授权`（不落确定的拒绝），也不能当已授权继续（那要
	// 保存一版谁也没选过的规则）。它与同一支上的 *AuthorityRulesNotConfigured 分开：那一格等租户登记规则，这一格
	// 等商业责任方收尾旧版或撤去重复的那一条——同为一次登记，催的却是另一件事；续办引用由原因派生，共用会让运维
	// 拿一条引用查回来另一种缺口。逐支不共用，理由同上面那一族。复核授权那一支的同名格在它自己的结果集合里。
	RejectionAuthorityApplicabilityConflict
	WithdrawalAuthorityApplicabilityConflict
	SourceDataAmendmentAuthorityApplicabilityConflict

	// ControlReleaseRefusalNotRecorded 说的是一笔释放提供方确定不受理、本该记进释放未受理册交人处理，册却没记下（没接上
	// 或写不进）。它与 ControlReleasePending 同类——都是接受已确定不成立的那一版留下的随附事项——而分格：那一格是
	// 放不掉、重放可能放得掉；这一格是拒收已成定局、重放只为把它记进册。续办引用由原因派生，共用会让运维拿一条引用
	// 查回来另一种缺口。出现在补偿引用里，以及接受链形成决定处读到已终结的委托、拒收记不下册而回滚那一轮的未决原因里
	// （ADR-0290 决定二）：接受链开头那一步遇到拒收不记册，响亮停下（ADR-0282 决定三）。
	ControlReleaseRefusalNotRecorded

	// ReachabilityNetworkNotConfigured 说的是可达性判断停在这个判断范围的网络定义还没登：网点目录是空的，或判断时点
	// 没有适用于这一服务目的的路线策略（端口的`未配置`格）。它与 ReachabilityJudgmentNotFormed 只差恢复动作：那一格等
	// 网络路由的依赖自己回来，回滚重投是对的；这一格重投一万次也长不出一条网络登记，烧完预算之后信封被弃置、委托
	// 停在`已提交`，再没有东西来推它，页面上也读不到停在哪。续办由网络路由登记网络定义时同事务交出的「网络定义已登记」
	// 信封驱动（NewNetworkDefinitionRegisteredConsumer）。
	ReachabilityNetworkNotConfigured

	// ReachabilityCustomsNotConfigured 说的是可达性判断停在租户自己的关务目录没登齐：跨境候选要用的口岸没登、没登所在国，
	// 或这个方向的申报路径还没登（端口的`关务未配置`格）。它与 ReachabilityNetworkNotConfigured 恢复动作同类而去登的册子
	// 不同，分格才说得清该登哪一本；与`等待受控补充`分开是因为客户补什么都解不开它。续办由关务合规登记口岸或申报路径时
	// 同事务交出的「关务目录已登记」信封驱动（NewCustomsCatalogueRegisteredConsumer）。
	ReachabilityCustomsNotConfigured

	// judgmentPendingReasonEnd 不是一个原因，是封闭集合的上界，**必须永远排在最后**。
	//
	// 它让「每个取值都有 String()」可以被遍历检查，而那条检查堵的是一条静默链：漏补
	// String() 的取值交回空串 → recordAttempt 里 NewProcessingAttemptReason 拿空串报
	// ErrBlankValue → 处理尝试悄悄不落库，打掉用例要的「任务同时留下判断与处理尝试」；
	// 同一个空串还会进 judgmentContinuation 的摘要，让所有漏登记的原因共用一条续办引用。
	// 全程没有任何东西变红。守它的是 TestEveryPendingReasonHasAStringAndAResumePath。
	judgmentPendingReasonEnd
)

// resumePath 由未决原因导出续办方，取值与 CONTEXT 接受判断任务的各等待态一一对应。
//
// 它是原因的全函数，而不是调用点上的常量：写成常量，新增一个原因就会静默继承上一个调用点的
// 路径，而路径错了等于催错人——依赖抖动去催客户补件，或者对着一件只有人能推进的复核无休止
// 地内部重试。
func (reason JudgmentPendingReason) resumePath() domain.ResumePath {
	switch reason {
	case CustomerSupplementPending:
		return domain.ResumeByCustomerSupplement
	case ManualReviewPending:
		return domain.ResumeByManualReview
	case AuthorizedDispositionPending:
		// 等的是授权处置角色选一次去向：重试推不动，客户补不出，复核角色也没有这份权——ports.go 为
		// 「只授复核权的规则不得被读成处置权」把端口分开，续办路径在这里同样分开。
		return domain.ResumeByAuthorizedDisposition
	case RejectionAuthorityRulesNotConfigured,
		WithdrawalAuthorityRulesNotConfigured,
		SourceDataAmendmentAuthorityRulesNotConfigured,
		ReachabilityAsOfNotConfigured,
		ReachabilityNetworkNotConfigured,
		ReachabilityCustomsNotConfigured,
		FinancialControlAsOfNotConfigured,
		FinancialControlNotConfigured,
		RejectionAuthorityApplicabilityConflict,
		WithdrawalAuthorityApplicabilityConflict,
		SourceDataAmendmentAuthorityApplicabilityConflict:
		// 这一族等的是运营企业做一次登记，不是等某个权威恢复（ADR-0094）。它们与同一支上的
		// *Unavailable 只差一个词而恢复动作相反：权威答不出会自愈，而一个从未登记过的范围
		// 重试一万次也长不出一条登记。这几个取值自己的注释写的就是这句话，所以它们不能落在
		// default 的内部重试上——判据在、细分在，导出到恢复动作时不能再把它压回去。
		//
		// 逐个列举不写成按名字前缀判：命名相近不构成同一个恢复动作，而这份名单正是那条判据
		// 的落地——新增一个原因时要回答的是它等谁，不是它叫什么。
		//
		// 授权适用冲突在这一族里：消解它的是商业责任方经截止或同起点退役收尾旧版（ADR-0233），那是一次
		// 登记册写入，重试推不动、客户与复核角色也补不出。
		return domain.ResumeByOperatorRegistration
	default:
		// 其余取值全是依赖答不出或声明未到，只有本方推得动。这一条不靠任何未确认规则：
		// 客户和复核角色都补不出一个查不回来的授权，或者一次没落库的保存。
		//
		// 第三阶段取回那两格是**有意**落在这里的，不是漏了：`依据未解析`的恢复动作是回第一
		// 阶段重解，而重解由本方发起；`输入未受理`是本方连身份或标识都立不起来，更只有本方
		// 改得动。客户补件与人工复核对这两者都无能为力。
		//
		// `聚合版本已过期`同样是有意落在这里。它的恢复动作是重读再重放，而每个保存调用点
		// 所在的编排**都以 FindBySourceIdentity 开头**，因此一次内部续办重入天然就重读了
		// 一遍；客户补不出一份被别人抢先写掉的版本，复核角色也补不出（ADR-0031）。
		return domain.ResumeByInternalRetry
	}
}

func (reason JudgmentPendingReason) String() string {
	switch reason {
	case CommercialBasisNotApplicable:
		return "COMMERCIAL_BASIS_NOT_APPLICABLE"
	case CommercialBasisProductOutsideContract:
		return "COMMERCIAL_BASIS_PRODUCT_OUTSIDE_CONTRACT"
	case CommercialBasisUndetermined:
		return "COMMERCIAL_BASIS_UNDETERMINED"
	case CommercialBasisUnavailable:
		return "COMMERCIAL_BASIS_UNAVAILABLE"
	case AdoptedCommercialBasisNotRecorded:
		return "ADOPTED_COMMERCIAL_BASIS_NOT_RECORDED"
	case CommercialBasisSuperseded:
		return "COMMERCIAL_BASIS_SUPERSEDED"
	case CommercialRevalidationBasisNotResolved:
		return "COMMERCIAL_REVALIDATION_BASIS_NOT_RESOLVED"
	case CommercialRevalidationInputNotAccepted:
		return "COMMERCIAL_REVALIDATION_INPUT_NOT_ACCEPTED"
	case ReachabilityAsOfNotDeclared:
		return "REACHABILITY_AS_OF_NOT_DECLARED"
	case ReachabilityAsOfBasisNotResolved:
		return "REACHABILITY_AS_OF_BASIS_NOT_RESOLVED"
	case ReachabilityAsOfNotConfigured:
		return "REACHABILITY_AS_OF_NOT_CONFIGURED"
	case ReachabilityAsOfUnavailable:
		return "REACHABILITY_AS_OF_UNAVAILABLE"
	case ReachabilityAsOfValueRejected:
		return "REACHABILITY_AS_OF_VALUE_REJECTED"
	case ReachabilityAsOfInputNotAccepted:
		return "REACHABILITY_AS_OF_INPUT_NOT_ACCEPTED"
	case ReachabilityAuthorityUnavailable:
		return "REACHABILITY_AUTHORITY_UNAVAILABLE"
	case ReachabilityJudgmentNotFormed:
		return "REACHABILITY_JUDGMENT_NOT_FORMED"
	case ReachabilityRequestConflict:
		return "REACHABILITY_REQUEST_CONFLICT"
	case ReachabilityRequestNotAccepted:
		return "REACHABILITY_REQUEST_NOT_ACCEPTED"
	case ReachabilityJudgmentSuperseded:
		return "REACHABILITY_JUDGMENT_SUPERSEDED"
	case ReachabilityJudgmentFormedUnderAnotherResolution:
		return "REACHABILITY_JUDGMENT_FORMED_UNDER_ANOTHER_RESOLUTION"
	case ReachabilityRevalidationJudgmentNotFound:
		return "REACHABILITY_REVALIDATION_JUDGMENT_NOT_FOUND"
	case ReachabilityRevalidationUndetermined:
		return "REACHABILITY_REVALIDATION_UNDETERMINED"
	case ReachabilityRevalidationUnavailable:
		return "REACHABILITY_REVALIDATION_UNAVAILABLE"
	case ReachabilityRevalidationInputNotAccepted:
		return "REACHABILITY_REVALIDATION_INPUT_NOT_ACCEPTED"
	case FinancialControlAsOfNotDeclared:
		return "FINANCIAL_CONTROL_AS_OF_NOT_DECLARED"
	case FinancialControlAsOfBasisNotResolved:
		return "FINANCIAL_CONTROL_AS_OF_BASIS_NOT_RESOLVED"
	case FinancialControlAsOfNotConfigured:
		return "FINANCIAL_CONTROL_AS_OF_NOT_CONFIGURED"
	case FinancialControlAsOfUnavailable:
		return "FINANCIAL_CONTROL_AS_OF_UNAVAILABLE"
	case FinancialControlAsOfValueRejected:
		return "FINANCIAL_CONTROL_AS_OF_VALUE_REJECTED"
	case FinancialControlAsOfInputNotAccepted:
		return "FINANCIAL_CONTROL_AS_OF_INPUT_NOT_ACCEPTED"
	case FinancialControlUnavailable:
		return "FINANCIAL_CONTROL_UNAVAILABLE"
	case FinancialControlNotFormed:
		return "FINANCIAL_CONTROL_NOT_FORMED"
	case FinancialControlNotConfigured:
		return "FINANCIAL_CONTROL_NOT_CONFIGURED"
	case FinancialControlRequestConflict:
		return "FINANCIAL_CONTROL_REQUEST_CONFLICT"
	case FinancialControlRequestNotAccepted:
		return "FINANCIAL_CONTROL_REQUEST_NOT_ACCEPTED"
	case JudgmentNotRecorded:
		return "JUDGMENT_NOT_RECORDED"
	case ShipmentRequestUnavailable:
		return "SHIPMENT_REQUEST_UNAVAILABLE"
	case ManualReviewPolicyNotDeclared:
		return "MANUAL_REVIEW_POLICY_NOT_DECLARED"
	case RecordedJudgmentsUnavailable:
		return "RECORDED_JUDGMENTS_UNAVAILABLE"
	case DecisionIdentityUnavailable:
		return "DECISION_IDENTITY_UNAVAILABLE"
	case AcceptanceJudgmentIncomplete:
		return "ACCEPTANCE_JUDGMENT_INCOMPLETE"
	case DecisionNotRecorded:
		return "DECISION_NOT_RECORDED"
	case ControlReleasePending:
		return "CONTROL_RELEASE_PENDING"
	case RejectionAuthorityUnavailable:
		return "REJECTION_AUTHORITY_UNAVAILABLE"
	case CustomerSupplementPending:
		return "CUSTOMER_SUPPLEMENT_PENDING"
	case ManualReviewPending:
		return "MANUAL_REVIEW_PENDING"
	case WithdrawalAuthorityUnavailable:
		return "WITHDRAWAL_AUTHORITY_UNAVAILABLE"
	case SourceDataAmendmentAuthorityUnavailable:
		return "SOURCE_DATA_AMENDMENT_AUTHORITY_UNAVAILABLE"
	case SourceDataRuleUnavailable:
		return "SOURCE_DATA_RULE_UNAVAILABLE"
	case SourceDataVersionIdentityUnavailable:
		return "SOURCE_DATA_VERSION_IDENTITY_UNAVAILABLE"
	case AmendedRequestNotSaved:
		return "AMENDED_REQUEST_NOT_SAVED"
	case SubmissionIdentityUnavailable:
		return "SUBMISSION_IDENTITY_UNAVAILABLE"
	case SupplementedRequestNotSaved:
		return "SUPPLEMENTED_REQUEST_NOT_SAVED"
	case SourceDataVersionNotHandedOff:
		return "SOURCE_DATA_VERSION_NOT_HANDED_OFF"
	case AcceptanceDecisionNotHandedOff:
		return "ACCEPTANCE_DECISION_NOT_HANDED_OFF"
	case StaleShipmentRequestRevision:
		return "STALE_SHIPMENT_REQUEST_REVISION"
	case RejectionAuthorityRulesNotConfigured:
		return "REJECTION_AUTHORITY_RULES_NOT_CONFIGURED"
	case WithdrawalAuthorityRulesNotConfigured:
		return "WITHDRAWAL_AUTHORITY_RULES_NOT_CONFIGURED"
	case SourceDataAmendmentAuthorityRulesNotConfigured:
		return "SOURCE_DATA_AMENDMENT_AUTHORITY_RULES_NOT_CONFIGURED"
	case OperatorRegistrationWaitNotSaved:
		return "OPERATOR_REGISTRATION_WAIT_NOT_SAVED"
	case CustomerSupplementWaitNotSaved:
		return "CUSTOMER_SUPPLEMENT_WAIT_NOT_SAVED"
	case SourceDataAmendmentStageUndetermined:
		return "SOURCE_DATA_AMENDMENT_STAGE_UNDETERMINED"
	case SourceDataAmendmentStageFactUnavailable:
		return "SOURCE_DATA_AMENDMENT_STAGE_FACT_UNAVAILABLE"
	case AuthorizedDispositionPending:
		return "AUTHORIZED_DISPOSITION_PENDING"
	case ControlDispositionUnavailable:
		return "CONTROL_DISPOSITION_UNAVAILABLE"
	case ControlDispositionNotFormed:
		return "CONTROL_DISPOSITION_NOT_FORMED"
	case RejectionAuthorityApplicabilityConflict:
		return "REJECTION_AUTHORITY_APPLICABILITY_CONFLICT"
	case WithdrawalAuthorityApplicabilityConflict:
		return "WITHDRAWAL_AUTHORITY_APPLICABILITY_CONFLICT"
	case SourceDataAmendmentAuthorityApplicabilityConflict:
		return "SOURCE_DATA_AMENDMENT_AUTHORITY_APPLICABILITY_CONFLICT"
	case ControlReleaseRefusalNotRecorded:
		return "CONTROL_RELEASE_REFUSAL_NOT_RECORDED"
	case ReachabilityNetworkNotConfigured:
		return "REACHABILITY_NETWORK_NOT_CONFIGURED"
	case ReachabilityCustomsNotConfigured:
		return "REACHABILITY_CUSTOMS_NOT_CONFIGURED"
	default:
		return ""
	}
}

// ErrUnexpectedAsOfOutcome 说明第二阶段端口交回了封闭集合以外的答复。它上抛而不形成未决：
// 依赖答不出是业务结果，答出一个不属于这个集合的东西则是端口坏了（见 JudgmentPendingReason
// 的分界）。
var ErrUnexpectedAsOfOutcome = errors.New("parcel shipment: unexpected judgment as-of outcome")

// ErrUnexpectedAssessmentOutcome 说明权威判断端口交回了封闭集合以外的答复。与
// ErrUnexpectedAsOfOutcome 同一分界：那不是「权威答不出」，是端口本身坏了。
var ErrUnexpectedAssessmentOutcome = errors.New("parcel shipment: unexpected authority assessment outcome")

// ErrUnexpectedRevalidationOutcome 同上，说的是提交前重校验那一支。
var ErrUnexpectedRevalidationOutcome = errors.New("parcel shipment: unexpected commercial revalidation outcome")

// ErrUnexpectedSaveOutcome 同上，说的是委托聚合的写入那一步。
var ErrUnexpectedSaveOutcome = errors.New("parcel shipment: unexpected shipment request save outcome")

// ErrUnexpectedAuthorizationOutcome 同上，说的是各授权端口（拒绝权、撤回权、资料修订权、复核授权，
// 以及日后同形的任何一支）。凡是把一个授权端口的答复逐取值分派、而端口交回了封闭集合以外的东西的
// 编排，都该上抛这一个哨兵而不是各造一个：它们共用同一个封闭集合，日后多一种答复，所有调用点会
// 一起报错，而不是各自静默归入某一格。不在这里数端口也不数调用点——那两个数都在别的文件里长，
// 写在这里只会变旧（AGENTS.md「计数与行号同构」）。
var ErrUnexpectedAuthorizationOutcome = errors.New("parcel shipment: unexpected authorization outcome")

// saveStallReason 把一次没能落库的写入结果译成本层的未决原因。
//
// 逐取值分派，不留兜底（ADR-0031）：端口日后新增一个写入结果时这里会报错而不是静默继承
// 某一格，而那一格决定的是运维该去查库还是该等下一轮重放。
//
// `已保存`落在 default 是有意的：它根本不该走到这里——调用方拿着它继续办事，把它译成一个
// 未决原因会让一次成功的保存看起来像停滞。
func saveStallReason(outcome ports.ShipmentRequestSaveOutcome) (JudgmentPendingReason, error) {
	switch outcome {
	case ports.ShipmentRequestRevisionConflict:
		return StaleShipmentRequestRevision, nil
	default:
		return PendingReasonNone, ErrUnexpectedSaveOutcome
	}
}

// commercialBasisPendingReason 把一次非唯一的商业解析分到它自己的未决原因上。
//
// `确定不适用`是权威说了这个范围没有适用依据，`解析未决`是权威根本没得出答案。两者压成一格
// 会让一次读取失败看起来像这个客户没有合同，而后者是能拿去拒单的结论。
//
// 更细的分别（`无适用依据`、`适用冲突`、`输入未受理`、`已失效`）由 party-commercial 的原因
// 引用带过来，本上下文不重新声明一套口径；引用参与续办派生，因此四者的续办引用仍然互不相同，
// 一次越权探测不会与一次权威读不到共用一条续办路径。
//
// 非法取值落在`解析未决`一侧。它不该出现——端口交回的适用性译不出时 CommercialBasisChecksFor
// 会先失败——而落错这个方向只会多停一轮，不会放行任何东西。
func commercialBasisPendingReason(resolution ports.CommercialBasisResolution) JudgmentPendingReason {
	if resolution.Applicability == domain.CommerciallyNotApplicable {
		if resolution.ProductOutsideContract {
			return CommercialBasisProductOutsideContract
		}
		return CommercialBasisNotApplicable
	}
	return CommercialBasisUndetermined
}

// asOfPendingReasons 是一类判断在第二阶段四种未成形上各自的未决原因。
//
// 两类判断各配一套而不共用：运营要知道停的是哪一项判断的时点，而续办引用由原因派生——共用
// 一套会让可达性与财务控制停在同一处时拿到同一个引用，两条各自的续办路径就此并成一条。
type asOfPendingReasons struct {
	basisNotResolved JudgmentPendingReason
	notConfigured    JudgmentPendingReason
	unavailable      JudgmentPendingReason
	valueRejected    JudgmentPendingReason
	inputNotAccepted JudgmentPendingReason
}

// forOutcome 逐取值分派，不留兜底。提供方日后新增一个未成形取值时这里会返回错误而不是静默
// 继承某一格——那一格决定的是催谁，催错人比停下来更难发现。
func (reasons asOfPendingReasons) forOutcome(outcome ports.JudgmentAsOfOutcome) (JudgmentPendingReason, error) {
	switch outcome {
	case ports.JudgmentAsOfBasisNotResolved:
		return reasons.basisNotResolved, nil
	case ports.JudgmentAsOfNotConfigured:
		return reasons.notConfigured, nil
	case ports.JudgmentAsOfPending:
		return reasons.unavailable, nil
	case ports.JudgmentAsOfValueRejected:
		return reasons.valueRejected, nil
	case ports.JudgmentAsOfInputNotAccepted:
		// 提供方在任何查询发生之前就短路拒绝了：身份或解析标识立不起来。这是本上下文自己
		// 的缺陷，不是权威答不出，因此它与`未决`分开——重试改不了一份立不起来的入参。
		//
		// 它不包括「指名了一份不属于自己的解析」：越权那一支按 ADR-0029 落`依据未解析`，
		// 与「查无此解析」同格。本落点的来源是短路支。
		return reasons.inputNotAccepted, nil
	default:
		return PendingReasonNone, ErrUnexpectedAsOfOutcome
	}
}

// commercialBasisScope 是各判断编排共有的那部分范围。可达性那一支还带声明包裹，但前半段
// 用不到它——商业依据与逐项时点都按提交版本取，不按成员取。
type commercialBasisScope struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
}

// basisStall 说明前半段停在哪里。零值表示没停；scope 是要额外参与续办派生的东西。
type basisStall struct {
	reason JudgmentPendingReason
	scope  []string
}

func (stall basisStall) stopped() bool {
	return stall.reason != PendingReasonNone
}

// adoptedBasis 是前半段的产物：本轮采用的商业依据，以及该类判断经权威回显的时点。
type adoptedBasis struct {
	snapshot domain.CommercialBasisSnapshot
	asOf     domain.JudgmentAsOf
}

// formAdoptedBasis 走完各判断编排共有的前半段：解析商业依据、记下所采用的那一次、取得本类
// 判断的时点声明，再由第二阶段形成经回显的时点。
//
// 各编排共用它而不是各留一份：这一段每一步的顺序都有理由——先记标识再形成时点，否则提交
// 决定前无从按原依据重解；值不在编排里形成，否则就是拿本地时钟顶替声明的语义。复制一份等于
// 把这些理由也复制一份，而下一次只会有一份被改。
//
// 它不碰权威判断本身：哪个取值算失败是各自的接受语言，留在各自的编排里。
func formAdoptedBasis(
	ctx context.Context,
	commercial ports.CommercialBasisResolver,
	recorder ports.AcceptanceJudgmentRecorder,
	scope commercialBasisScope,
	kind domain.JudgmentKind,
	asOfNotDeclared JudgmentPendingReason,
	reasons asOfPendingReasons,
) (adoptedBasis, basisStall, error) {
	resolution, err := commercial.ResolveCommercialBasis(ctx, ports.CommercialBasisQuery{
		Identity:          scope.Identity,
		ShipmentRequestID: scope.ShipmentRequestID,
		SubmissionVersion: scope.SubmissionVersion,
	})
	if err != nil {
		return adoptedBasis{}, basisStall{reason: CommercialBasisUnavailable}, nil
	}
	if resolution.Applicability != domain.CommerciallyApplicable {
		// 原因引用参与续办派生：`输入未受理`与`权威读不到`都落在`解析未决`，但两者要办的事
		// 不同，共用一个引用会让调用方按引用查回来的是另一种缺口。
		return adoptedBasis{}, basisStall{
			reason: commercialBasisPendingReason(resolution),
			scope:  []string{resolution.Reason.String()},
		}, nil
	}
	snapshot := resolution.Snapshot

	// 采用哪次解析要先记下，再据它形成时点。顺序不能反：一次已经用来形成时点的解析若没留住
	// 标识，提交决定前就无从按它重解，而判断正是在它的时点策略下形成的。
	if err := recorder.RecordAdoptedCommercialResolution(
		ctx,
		scope.Identity.TenantID(),
		scope.ShipmentRequestID,
		snapshot.ResolutionID(),
	); err != nil {
		return adoptedBasis{}, basisStall{reason: AdoptedCommercialBasisNotRecorded}, nil
	}

	declared, present := snapshot.DeclaredAsOfFor(kind)
	if !present {
		return adoptedBasis{}, basisStall{reason: asOfNotDeclared}, nil
	}

	// 第二阶段：值按声明的语义在适配器里形成，再由 party-commercial 校验回显。编排不参与
	// 形成——它手上只有本地时钟，而用例明禁用一个全局时间代替逐项时点。
	formation, err := commercial.FormJudgmentAsOf(ctx, ports.JudgmentAsOfQuery{
		Identity:          scope.Identity,
		ShipmentRequestID: scope.ShipmentRequestID,
		SubmissionVersion: scope.SubmissionVersion,
		Resolution:        snapshot.ResolutionID(),
		Declared:          declared,
	})
	if err != nil {
		return adoptedBasis{}, basisStall{reason: reasons.unavailable}, nil
	}
	if formation.Outcome != ports.JudgmentAsOfFormed {
		reason, err := reasons.forOutcome(formation.Outcome)
		if err != nil {
			return adoptedBasis{}, basisStall{}, err
		}
		return adoptedBasis{}, basisStall{reason: reason}, nil
	}

	return adoptedBasis{snapshot: snapshot, asOf: formation.AsOf}, basisStall{}, nil
}

// awaitOperatorRegistration 在**决定形成之前**把委托停在`等待运营登记`并落库，再交回本轮该报的
// 原因（ADR-0094 Decision 五）。
//
// 只对续办路径为`等待运营登记`的停顿动手，判据取自 ResumePath 而不是原因的名字：谁该落等待态
// 是恢复动作那一层的知识，在这里按名字再列一遍就是第二处定义。其余未决要么由信封重投自然再驱
// （内部重试）、要么由 Decide 看过校验后写下并各自落库（等待人工复核走 pauseForManualReview），
// 这里不重做那份判断，也不多读一次聚合。
//
// 等待态没落库时**不**交回原停顿原因：那一格是消费门（Decision 四落地后）提交暂停的凭据，暂停
// 没落库就交它，等待态会随本轮回滚蒸发而投递已被记为完毕，队列从此列不出这份委托。三种没落库
// 的样子各交回自己那一格（委托查不到、保存没落库、版本被抢先），全部归内部重试，照旧回滚重投，
// 下一轮重新走到这里——与 pauseForManualReview 对`等待人工复核`的处置同一判断。
//
// 转移被聚合拒绝（已越过决定边界、任务已停）时原因照交不改：那份委托已经不在`已提交`的判断路上，
// 没有等待态要落，也没有队列条目要保；本轮真实停在哪一步仍由原因说出来。
//
// 等待态落了库时一并交回这一版申报的服务产品（ADR-0383 决定三）：落库的处理尝试要记它，而委托此刻就在手上，
// 不经结算与计价转交。其余几种结局不交——内部重试那一路回滚，记了也不留；没落等待的那一份不在等登记。
func awaitOperatorRegistration(
	ctx context.Context,
	requests ports.ShipmentRequestRepository,
	identity domain.SourceIdentity,
	version domain.SubmissionVersionID,
	stall JudgmentPendingReason,
) (JudgmentPendingReason, domain.DeclaredServiceProduct, error) {
	none := domain.DeclaredServiceProduct{}
	if stall.resumePath() != domain.ResumeByOperatorRegistration {
		return stall, none, nil
	}
	request, found, err := requests.FindBySourceIdentity(ctx, identity)
	if err != nil || !found {
		return ShipmentRequestUnavailable, none, nil
	}
	waiting, err := request.AwaitOperatorRegistration()
	if err != nil {
		return stall, none, nil
	}
	saved, err := requests.Save(ctx, identity, waiting)
	if err != nil {
		return OperatorRegistrationWaitNotSaved, none, nil
	}
	if saved != ports.ShipmentRequestSaved {
		reason, err := saveStallReason(saved)
		return reason, none, err
	}
	judged, ok := waiting.SubmissionVersionByID(version)
	if !ok {
		return stall, none, nil
	}
	return stall, judged.RequestedServiceProduct(), nil
}

// awaitCustomerSupplement 在**决定形成之前**把委托停在`等待受控补充`、缺口一并落库，再交回本轮该报的原因
// （ADR-0094 Decision 五那道护栏原样扩用到 ADR-0381 决定四的这一停）。与 awaitOperatorRegistration 同形同纪律，
// 不并成一个函数：两停的判据路径、落的等待态与没落库时的那一格都不同，参数开关会把「谁该落哪个等待态」的
// 知识又挪回调用点。
//
// 只对续办路径为`等待受控补充`的停顿动手，判据取自 ResumePath 而不是原因的名字；等待态没落库时**不**交回原
// 停顿原因（那一格是消费门提交暂停的凭据），三种没落库的样子各交回自己那一格，全部归内部重试；转移被聚合
// 拒绝（已越过决定边界、任务已停）时原因照交不改——没有等待态要落。缺口为空被领域拒绝的那一种不同：那是
// 适配器契约被打破（点不出缺项的申报不全不该走到这一停），上抛而不是把一次没缺口的等待报成在等客户。
//
// 等待态落了库一并交回这一版申报的服务产品，理由同登记那一支：落库的处理尝试要记它，委托此刻就在手上。
func awaitCustomerSupplement(
	ctx context.Context,
	requests ports.ShipmentRequestRepository,
	handoff ports.CustomerSupplementHandoff,
	identity domain.SourceIdentity,
	version domain.SubmissionVersionID,
	stall JudgmentPendingReason,
	gaps []domain.SupplementGap,
) (JudgmentPendingReason, domain.DeclaredServiceProduct, error) {
	none := domain.DeclaredServiceProduct{}
	if stall.resumePath() != domain.ResumeByCustomerSupplement {
		return stall, none, nil
	}
	request, found, err := requests.FindBySourceIdentity(ctx, identity)
	if err != nil || !found {
		return ShipmentRequestUnavailable, none, nil
	}
	waiting, err := request.AwaitCustomerSupplement(gaps)
	if errors.Is(err, domain.ErrInvalidAcceptanceCheck) {
		return PendingReasonNone, none, fmt.Errorf("await customer supplement: %w", err)
	}
	if err != nil {
		return stall, none, nil
	}
	saved, err := requests.Save(ctx, identity, waiting)
	if err != nil {
		return CustomerSupplementWaitNotSaved, none, nil
	}
	if saved != ports.ShipmentRequestSaved {
		reason, err := saveStallReason(saved)
		return reason, none, err
	}
	judged, ok := waiting.SubmissionVersionByID(version)
	if !ok {
		return stall, none, nil
	}
	if err := handOffCustomerSupplement(ctx, handoff, identity, waiting, version); err != nil {
		return PendingReasonNone, none, err
	}
	return stall, judged.RequestedServiceProduct(), nil
}

func handOffCustomerSupplement(
	ctx context.Context,
	handoff ports.CustomerSupplementHandoff,
	identity domain.SourceIdentity,
	request domain.ShipmentRequest,
	version domain.SubmissionVersionID,
) error {
	if handoff == nil {
		return nil
	}
	gaps := request.AcceptanceDecisionTask().SupplementGaps()
	copied := make([]ports.CustomerSupplementGap, 0, len(gaps))
	for _, gap := range gaps {
		parcel, _ := gap.Parcel()
		copied = append(copied, ports.CustomerSupplementGap{Group: gap.Group().String(), Parcel: parcel.String(), Reason: gap.Reason().String()})
	}
	return handoff.HandOffCustomerSupplement(ctx, ports.CustomerSupplementHandoffIntent{
		Identity: identity, ShipmentRequestID: request.ShipmentRequestID(), SubmissionVersion: version, Gaps: copied,
	})
}

// attemptDetail 是处理尝试在原因、续办方、续办引用、时刻之外另记的几格（ADR-0383 决定三；ADR-0381 决定四）。
// 零值即都没有：结算没答未形成、或这一轮不是那几种停法，都不代拟。
type attemptDetail struct {
	settlementReason domain.SettlementNotFormedReason
	serviceProduct   domain.DeclaredServiceProduct
	estimateGaps     []string
}

// recordAttempt 把没能推进的这一轮追加到接受判断任务上。用例要求任务同时留下判断与处理
// 尝试，只留成功的判断会让一份卡了十轮的委托看起来和刚建单的一样。
//
// 记录失败不改写本轮的未决原因：原因说的是判断为何没推进，用「记录失败」顶替它会把真实
// 缺口藏起来，而调用方正是按原因决定该补缺口还是该重试依赖。这条记录本身按同一续办引用
// 补写。
//
// 续办路径由原因导出，不在这里给定值：谁能补上这个缺口是原因自带的属性，写死在记录处会让
// 同一个原因在不同调用点走不同路径。版本随记录落下：委托详情的「上次处理」读当前这一版任务的
// 最近一条（ADR-0383 决定四），续办引用虽由版本派生，却是摘要、读不回来。
func recordAttempt(
	ctx context.Context,
	recorder ports.AcceptanceJudgmentRecorder,
	clock ports.Clock,
	tenant domain.TenantID,
	requestID domain.ShipmentRequestID,
	version domain.SubmissionVersionID,
	reason JudgmentPendingReason,
	continuation domain.OwnershipContinuationReference,
	detail attemptDetail,
) {
	// 只有空串会走到这里，而空串只可能来自一个漏补 String() 的取值——那是编程错误，不是
	// 依赖答不出，因此它不该变成一条记着空原因的处理尝试。它由 judgmentPendingReasonEnd 那
	// 条遍历用例在写下当天就拦住，所以这一支在跑起来时是够不到的。
	attemptReason, err := domain.NewProcessingAttemptReason(reason.String())
	if err != nil {
		return
	}
	attempt, err := domain.NewProcessingAttempt(domain.ProcessingAttemptSpec{
		Reason:           attemptReason,
		ResumePath:       reason.resumePath(),
		Continuation:     continuation,
		AttemptedAt:      clock.Now(),
		SettlementReason: detail.settlementReason,
		ServiceProduct:   detail.serviceProduct,
		EstimateGapCodes: detail.estimateGaps,
	})
	if err != nil {
		return
	}
	_ = recorder.RecordProcessingAttempt(ctx, tenant, requestID, version, attempt)
}

// judgmentContinuation 由未决原因与判断范围共同派生，因此同一范围因同一原因停滞时拿到的
// 引用始终相同——这正是调用方能查询原次尝试而不必靠猜的原因。原因参与派生也意味着停在
// 不同阶段的两次未决给出不同引用，用例要求二者分别统计、各走各的续办路径。
//
// 「不同原因给出不同引用」立在 String() 对封闭集合单射上：漏补的空串或抄重的名字都会让两个
// 原因拼出同一份摘要，安静地建出一条撞车的引用。尾部那个错误分支对此拦不住——"CONT-"+hex
// 永远非空，引用永远建得出来，只是建错了。单射由
// TestEveryPendingReasonHasAStringAndAResumePath 守住，不靠这条注释。
func judgmentContinuation(reason JudgmentPendingReason, scope ...string) domain.OwnershipContinuationReference {
	digest := sha256.Sum256([]byte(strings.Join(append([]string{reason.String()}, scope...), "\x00")))
	continuation, err := domain.NewOwnershipContinuationReference("CONT-" + hex.EncodeToString(digest[:8]))
	if err != nil {
		return domain.OwnershipContinuationReference{}
	}
	return continuation
}
