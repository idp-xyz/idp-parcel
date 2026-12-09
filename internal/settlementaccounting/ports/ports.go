// Package ports 声明 settlement-accounting 自有的语义边界。这些只是接口：它们的
// PostgreSQL 适配器仍阻断在 Bento 持久化闸门之后（ADR-0017），今天唯一的实现是测试替身。
package ports

import (
	"context"
	"errors"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// PreAcceptanceControlPolicyView 取商业侧对「这个范围要不要接受前财务控制」的回答。
//
// 本上下文只消费它，绝不自行推导：CONTEXT 把接受前财务控制策略的版本生命周期判给
// `party-commercial`，也明写不适用依据由那边提供。在这里判一次就成了第二处定义。
//
// 依赖调不通要作为错误返回。把它读成「不要求控制」正是 CONTEXT 禁止的「默认信用通过」，
// 一次商业侧故障会因此变成一个看起来通过了的接受前控制。
//
// 三格（ADR-0054）：
//
//   - found=true + policy：商业侧登记过本范围的控制策略，答案在 policy 里（要求带策略正文里
//     本费用范围的控制项、共同通过条件与采用的控制策略版本，外加要保存在结果上的结算方式与
//     结算政策引用——ADR-0122；不要求带商业不适用依据）。
//   - found=false：**未登记**。合同声明、解析键里的控制策略、策略正文、本范围下的控制项，
//     缺任何一样都落这一格。`PAR-COM-15` 是待提供的实例参数，首发没有租户时这是唯一走得到的
//     真实分支。消费方据以停在自己的未决格，不得当成`无控制`——后者是合同已经说过的终局
//     答案，据它可以放行接受判断，而没人说过话时放行就是默认信用通过。
//   - error：调不通，等重试。
//
// 第三格不是可有可无的形状之争：少了它，适配器交回零值加 nil 就会在编排里落成一个带空
// 依据的`无控制`，而两格代数里没有任何地方能把那一格拦下来。
//
// 键形（sa-preacceptance-policy-view/01 裁决）：除作用域外还收一格**商业解析回指**。
// 作用域是资金维（法人/账户/币种），而商业侧的控制声明按客户合同版本键入——两者不同维，
// 少了回指，实现者只能自己从作用域反查合同，那正是「本上下文只消费不自行推导」禁的事，
// 且反查目录会成为账户映射的第二处定义。回指由调用方从同一次解析回显带来（施加路径的
// 作用域本就派生自它），实现凭（租户+回指）取商业侧已固定的闭包再读声明。
//
// 回指是必备入参，不是可选：空回指下没有任何诚实答案——它既不是「未登记」（没人问过，
// 谈不上登记与否）也不是「调不通」。调用方给不出回指时，命令在编排的受理判断处就该停住。
type PreAcceptanceControlPolicyView interface {
	LoadControlPolicy(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.SettlementScope,
		resolution domain.CommercialResolutionReference,
	) (domain.PreAcceptanceControlPolicy, bool, error)
}

// OperationalBalanceView 取一个结算作用域当前的运营结算余额。按作用域取而不按账户取，
// 是因为责任法人、结算账户与币种三者共同决定一份余额的归属——少一维就可能拿另一个作用域
// 的钱来冻这一笔。
type OperationalBalanceView interface {
	LoadBalance(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.SettlementScope,
	) (domain.OperationalBalance, error)
}

// FreezeLedgerRepository 按结算作用域取回只增不删的冻结登记册。幂等与请求冲突都由登记册
// 自己判定，所以整册取回而不是按请求逐条查：判定「同一请求身份是否携带了不同内容」需要它
// 原先记下的摘要，逐条查回来的单条冻结带不出那个。
type FreezeLedgerRepository interface {
	LoadForScope(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.SettlementScope,
	) (*domain.FreezeLedger, error)
	Save(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.SettlementScope,
		ledger *domain.FreezeLedger,
	) error
}

// CreditStandingView 取一个账期作用域当前的信用状况（额度、已占用暴露、是否逾期）。
// 与运营余额分开取：SET-03 明写预付冻结不与同一客户账期范围共用余额、额度（ADR-0047）。
// 依赖调不通要作为错误返回，读成「有额度」同样是被禁止的默认信用通过。
type CreditStandingView interface {
	LoadCreditStanding(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.SettlementScope,
	) (domain.CreditStanding, error)
}

// CreditBasisView 取商业侧对「这个账期范围授权多少额度」的回答——闭包里已采用的信用政策版本
// 与它授权的额度（ADR-0127）。
//
// 本上下文只消费它，绝不自行推导：信用政策的版本生命周期与选择归 `party-commercial`，额度由那边
// 按（法人、等级、费用类型、时点）在闭包解析里选出。在这里按作用域猜一个额度、或拿登记状况里
// 的 limit 当政策额度，都是第二处定义。
//
// 三格照 PreAcceptanceControlPolicyView（ADR-0054）：
//
//   - found=true + basis：闭包采用了信用政策，额度与出处在 basis 里。
//   - found=false：**未配置**——闭包没采用信用政策：租户登记的解析键没要求这一项，或该范围没有
//     生效的信用政策正文。消费方停在自己的未决格，不得当成「无限信用」或「零额度」——两者都是
//     CONTEXT 禁止本上下文替商业侧说的话。
//   - error：坏回指 / 闭包读不回 / 闭包不是唯一已解析 / 闭包采用了信用政策却没带额度。都不是
//     「没人登记过」，答成 found=false 会把租户支去补一份其实已经存在的东西。
//
// 键形同 PreAcceptanceControlPolicyView：作用域是资金维，商业侧的额度按闭包键入，回指由调用方从
// 同一次解析回显带来；空回指下没有任何诚实答案，命令在编排的受理判断处就该停住。
type CreditBasisView interface {
	LoadCreditBasis(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.SettlementScope,
		resolution domain.CommercialResolutionReference,
	) (domain.CreditBasis, bool, error)
}

// CreditRatioBaseView 取比例额度声明的基数在本上下文账本里的当前取值（ADR-0129 决定三）：入账余额读
// 运营余额登记，上一结算周期已确认费用合计读最近一张已发布对账单的费用行——都是本上下文自己写下的事实，
// 不问任何人；基数**是什么**由商业侧的政策正文声明，这里只答**它现在是多少**。
//
// 三格照 PreAcceptanceControlPolicyView（ADR-0054）：
//
//   - found=true + 取值：基数在本作用域有事实。取值可为负（入账余额为负是账户欠款），折不折成额度、
//     折成多少由领域 CreditBasis.LimitOnBase 说，这里只如实交数。
//   - found=false：**尚无事实**——该作用域未登记运营余额，或本账户从未发布过对账单 / 最近一张已作废且
//     尚无替代。消费方停在自己的未决格，不得当成 0（那会让「没登记余额」与「余额为零」同形）也不得当成
//     无限；恢复动作是等事实出现（登记余额、发布首张对账单），不是重试，也不是补配置。
//   - error：读不回，等重试。
//
// 键取控制请求的结算作用域全部四维：作用域不是过滤器而是身份的一部分，少一维就可能拿另一个作用域的钱
// 当分母。基数取当前值、不按 asOf 回溯，与已占用暴露、逾期同一读法（ADR-0127 决定四）。
type CreditRatioBaseView interface {
	LoadCreditRatioBase(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.SettlementScope,
		base domain.CreditRatioBase,
	) (int64, bool, error)
}

// CreditExposureLedgerRepository 按结算作用域取回只增不删的信用暴露登记册。整册取回的
// 理由与冻结登记册一字不差；它是另一本账，与冻结账本互不借用。
type CreditExposureLedgerRepository interface {
	LoadForScope(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.SettlementScope,
	) (*domain.CreditExposureLedger, error)
	Save(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.SettlementScope,
		ledger *domain.CreditExposureLedger,
	) error
}

// PreAcceptanceControlScopeLock 让同一（租户，结算作用域）上的接受前控制施加与释放一次只走一路，锁在当前事务里取、随事务结束放。
//
// 两本账都是整册读、领域改、整册写，可用余额与可用额度也是读后写：账本的求和与内部编号都不知道别的事务刚落了什么。不排队，两路
// 施加各自判够、编出同一个内部编号，后提交的那一路撞键整笔回滚；同一笔的两次释放各读到占着，各报一个释放时刻。锁要先于余额、额度与
// 账本的读取，且与写入同一笔事务，否则读到的仍是锁外的旧账。账本写口另守一层：旧快照写回压不回库里已落的释放，那一层不靠这把锁。
//
// 一把锁管两本账，不是两本账合流——ADR-0047 守的是余额与额度互不借用，锁不承载余额。释放按冻结、暴露的次序碰两本，施加的次序由
// 策略正文定（ADR-0122），每本一把锁就会有两路按相反次序取锁而互等。
//
// 调用方若同一事务里还要写委托行（parcel-shipment 的 shipment_request），必须先取本锁、后写委托行；与委托行、取消边界锁的
// 全序见 parcel-shipment 的 ports.PreAcceptanceControlScopeLock 头注。
type PreAcceptanceControlScopeLock interface {
	LockControlScope(ctx context.Context, tenant domain.TenantID, scope domain.SettlementScope) error
}

type Clock interface {
	Now() time.Time
}

// BillReceptionKey 是供应商账单接收的幂等键：相同供应商、账期、主张身份和版本重复
// 到达返回原结果；同一身份内容变化形成版本冲突（UC-SA-004 一致性）。
type BillReceptionKey struct {
	TenantID domain.TenantID
	Claim    domain.BillClaimID
	Version  domain.BillClaimVersion
}

// BillReceptionRecord 是一次账单接收越过提交边界留下的东西：主张本体与逐行匹配。
// 这里刻意没有任何审核应付字段——匹配完成不是应付，审核通过才是（分步），应付由
// 审核步骤依据本记录另行形成。
type BillReceptionRecord struct {
	Key                      BillReceptionKey
	ContentDigest            string
	Claim                    domain.SupplierBillClaim
	Matches                  []domain.BillLineMatch
	AuditAuthorityConfigured bool
	RecordedAt               time.Time
	// OperationEvidence 记经哪个渠道、由谁接收并裁决匹配（运营决定口是 `OPERATOR/<发行方>#<sub>`，ADR-0340 决定三）。只作审计：
	// 不进摘要、不进重放比对；受控登记口与存量行为空，读作「这一份不记提交方」。
	OperationEvidence string
}

type BillSaveOutcome uint8

const (
	BillSaveOutcomeInvalid BillSaveOutcome = iota
	BillSaved
	BillAlreadyRecorded
)

// BillReceptionStore 按幂等键找回并保存账单接收（写入代数同 ADR-0031：并发落败读回
// 赢家，不覆盖）。
//
// 供应商账单号是主张的外部标识，记在供应商账单号册上（ADR-0357 决定一）：Save 在主张带号时连同写下这层关系；FindByKey 读回
// 的主张带的是这份主张的号（不论哪一版带来的）。FindBillNumberHolder 答（供应商，账单号）标识的是哪份主张，FindClaimBillNumber
// 答一份主张已以哪个号登记、那个号的分配方是哪家供应商；LockBillNumber 把同一主张（带号时还有同一供应商的同一账单号）的接收排成一队到本事务结束，查与写
// 之间不漏并发——理由同 AuditDecisionStore.LockLine。number 为零值即这次来件没带号，只按主张排队。
type BillReceptionStore interface {
	FindByKey(ctx context.Context, key BillReceptionKey) (BillReceptionRecord, bool, error)
	Save(ctx context.Context, record BillReceptionRecord) (BillSaveOutcome, error)
	LockBillNumber(
		ctx context.Context,
		tenant domain.TenantID,
		supplier domain.SupplierPartyReference,
		number domain.SupplierBillNumber,
		claim domain.BillClaimID,
	) error
	FindBillNumberHolder(
		ctx context.Context,
		tenant domain.TenantID,
		supplier domain.SupplierPartyReference,
		number domain.SupplierBillNumber,
	) (domain.BillClaimID, bool, error)
	FindClaimBillNumber(
		ctx context.Context,
		tenant domain.TenantID,
		claim domain.BillClaimID,
	) (domain.SupplierPartyReference, domain.SupplierBillNumber, bool, error)
	// FindClaimSupplier 答一份主张已接收的版本是哪家供应商的（最早落库的那一版）；还没有任何版本答 false。同一份主张的各版本
	// 供应商不变（ADR-0357 决定一），编排拿它挡换了供应商的新版本。
	FindClaimSupplier(ctx context.Context, tenant domain.TenantID, claim domain.BillClaimID) (domain.SupplierPartyReference, bool, error)
}

// ExpectedCostView 按版本取回供应商预期成本供逐行匹配引用。found=false 表示该版本
// 不存在——指错版本是提交矛盾，不是等谁。
type ExpectedCostView interface {
	LoadExpectedCost(
		ctx context.Context,
		tenant domain.TenantID,
		version domain.SupplierCostVersionID,
	) (domain.SupplierExpectedCost, bool, error)
}

// BuyEvaluationOutcome 是一份 BUY `PricingEvaluation` 在 SA 眼里的封闭集合：已完成，提供方的四种非完成
// 结果——待判断（缺事实/缺汇率序列）、不可计价（价卡明确排除）、冲突、未形成（技术）——以及金额未声明。
// 各格逐一保留不合并：它们在 UC-SA-002 里各有自己的结束格（待判断 / 计价明确排除已接收 / 冲突 / 未形成），
// 续办完全不同，折成一格就答不出该等谁；折成零金额更是把「算不出」写成「不要钱」（AT-SA-175）。
//
// BuyEvaluationAmountUndeclared 与 SELL 那一侧的同名格同理（见 SellEvaluationOutcome 头注）：评价已完成，可价卡
// 没声明金额取整（提供方问题项 AMOUNT_PRECISION_UNDECLARED），合计换写不成最小币单位（ADR-0107 决定五）。评价
// 不可变，重读还是这一格，所以作结果交回、不作读口错误——报错就连回指一起丢了，形成编排答不出它出自哪份请求。
// 这一格不带金额。
type BuyEvaluationOutcome uint8

const (
	BuyEvaluationOutcomeInvalid BuyEvaluationOutcome = iota
	BuyEvaluationCompleted
	BuyEvaluationPending
	BuyEvaluationUnratable
	BuyEvaluationConflict
	BuyEvaluationNotFormed
	BuyEvaluationAmountUndeclared
)

func (outcome BuyEvaluationOutcome) String() string {
	switch outcome {
	case BuyEvaluationCompleted:
		return "COMPLETED"
	case BuyEvaluationPending:
		return "PENDING"
	case BuyEvaluationUnratable:
		return "UNRATABLE"
	case BuyEvaluationConflict:
		return "CONFLICT"
	case BuyEvaluationNotFormed:
		return "NOT_FORMED"
	case BuyEvaluationAmountUndeclared:
		return "AMOUNT_PRECISION_UNDECLARED"
	default:
		return ""
	}
}

// BuyEvaluationAdoption 是 SA 从一份 BUY `PricingEvaluation` 采用的那几件（UC-SA-002 步 5
// 「保存评价引用、结算采用快照……原币与合同结算币不同时，直接采用评价内的原币金额、汇率
// 序列版本和换算步骤作为换算依据」）。金额已是本上下文的最小币单位；换算步骤只在跨币种
// 且评价内已换算时在场——评价没算过的数这里不补（AT-SA-177 由领域形成门拒）。
//
// 计价基准时点（asOf）不在这里：它由评价固定在评价内，SA 以 Evaluation 引用回指，不复制
// 第二份；发生项、费用项目与供应商协议也不在这里——它们归 TF/PC，随命令进入，与评价一起
// 形成预期成本。RuleVersion 是评价命中的可执行价卡版本（GLOSSARY「可执行价卡版本」），
// 不是 party-commercial 的价格规则版本。
//
// Request 是评价回指的 BUY 评价请求标识，各格都带；评价没有回指（计价内部或测试路径形成）时是零值。它是不是真
// 的一份 BUY 请求，由 BUY 评价请求册按标识回答，读口不认前缀、不猜。形成命令缺的发生项、费用项目与供应商协议
// 引用就从那份请求取。
//
// PendingCause 只在`待判断`时在场：评价缺的是哪一类东西（domain.EvaluationStopCause.PendingJudgmentOfEvaluation 那几格），
// 由读口按提供方的问题项分格，续办按它找解得开的那一类登记。
type BuyEvaluationAdoption struct {
	Evaluation         domain.BuyEvaluationReference
	Outcome            BuyEvaluationOutcome
	PendingCause       domain.EvaluationStopCause
	Request            domain.EvaluationRequestID
	RuleVersion        domain.PurchaseRuleVersionReference
	OriginalCurrency   domain.CurrencyCode
	OriginalMinor      int64
	SettlementCurrency domain.CurrencyCode
	SettlementMinor    int64
	Conversion         domain.ConversionStepReference
	// SubjectKind 与 MemberPackages 是票级 / 主单级评价（ADR-0111 Decision 三）交过来的那两件：金额向包裹的归因
	// 归本上下文既有的「成本分摊结果 / 未分摊余额」机制、按版本化分摊规则做，分摊规则是实例参数——这里只把
	// 评价主体的种类与成员清单如实带过来，不摊。逐包裹评价的 MemberPackages 为空。
	SubjectKind    string
	MemberPackages []string
}

// BuyEvaluationView 是 BUY `PricingEvaluation` → SA 的入向缝在本上下文这一侧的形状：按评价
// 引用查一份采用快照。found=false 表示该评价不存在——指错评价是提交矛盾，不是等谁。
//
// 缝的形状（mechanism-executor-triage/06 SA-c 裁定）：触发用提供方已发的
// `parcel-pricing.evaluation.recorded`（指针载荷），内容按引用查回；适配器落在消费侧
// internal/settlementaccounting/adapters/parcelpricing/（ADR-0025），读提供方的评价库翻译——
// 方向/目的不是 BUY·SUPPLIER_COST 拒；非完成结果逐格译。金额的精度依据是提供方的取整留痕
// （ADR-0107）：声明了策略的卡，合计已按卡上进位单位取整，进位单位的 scale 就是最小币单位的依据；
// 没声明的卡评价带 AMOUNT_PRECISION_UNDECLARED，适配器交回 BuyEvaluationAmountUndeclared、不带金额——
// **不得自己补一次取整**（label-channel/13 已裁没有币种小数位表）。
type BuyEvaluationView interface {
	LoadBuyEvaluation(
		ctx context.Context,
		tenant domain.TenantID,
		evaluation domain.BuyEvaluationReference,
	) (BuyEvaluationAdoption, bool, error)
}

// ExpectedCostSaveOutcome 是一份预期成本版本在持久化面的落点封闭代数（ADR-0031）：同
// （租户+版本）已有行、或同（发生项+费用项目+价卡版本）已有首版，都是`已登记`——绝不覆盖，
// 纠错是新版本不是改写。
type ExpectedCostSaveOutcome uint8

const (
	ExpectedCostSaveOutcomeInvalid ExpectedCostSaveOutcome = iota
	ExpectedCostSaved
	ExpectedCostAlreadyRecorded
)

func (outcome ExpectedCostSaveOutcome) String() string {
	switch outcome {
	case ExpectedCostSaved:
		return "SAVED"
	case ExpectedCostAlreadyRecorded:
		return "ALREADY_RECORDED"
	default:
		return ""
	}
}

// ExpectedCostRegistry 是供应商预期成本的登记面（UC-SA-002 步 5 BUY 侧形成、步 8 纠错追加）。
// 与读取面 ExpectedCostView 分两个接口、同一个适配器实现：读方（UC-SA-004 逐行匹配）不该拿到
// 写口。LoadFirstVersion 按幂等三维（发生项、费用项目、价卡版本）取首版——UC-SA-002 的「同一发生项、费用项目和规则版本不得重复形成预期
// 成本」撞上时，编排要读回先到的首版作答，而它的版本身份调用方不知道。
type ExpectedCostRegistry interface {
	Save(
		ctx context.Context,
		tenant domain.TenantID,
		cost domain.SupplierExpectedCost,
		recordedAt time.Time,
	) (ExpectedCostSaveOutcome, error)
	LoadFirstVersion(
		ctx context.Context,
		tenant domain.TenantID,
		occurrence domain.ChargeOccurrenceID,
		feeItem domain.FeeItemReference,
		priceCardVersion domain.PurchaseRuleVersionReference,
	) (domain.SupplierExpectedCost, bool, error)
	// LoadOccurrenceCostState 先取这一项发生项的事务级串行锁，再交它各条版本链的链头与已失效的那几版（ADR-0232 决定七、八）。形成、
	// 纠错与撤下都经它读：评价晚到的形成与失效信封并发时，两边各凭对方还没提交的样子判，就会在已失效的那一版上形成一份没人撤的成本。
	// 不在事务里调用由实现拒。
	LoadOccurrenceCostState(
		ctx context.Context,
		tenant domain.TenantID,
		occurrence domain.ChargeOccurrenceID,
	) (OccurrenceCostState, error)
}

// SupplierAuditAuthorityView 取该供应商/责任法人范围的审核授权配置。found=false 表示
// 授权册上没有这一组——审核停在未决，不默认放行也不虚构授权人（UC-SA-004
// 「无授权不得人工接受或拒绝」）。
type SupplierAuditAuthorityView interface {
	LoadSupplierAuditAuthority(
		ctx context.Context,
		tenant domain.TenantID,
		supplier domain.SupplierPartyReference,
		legalEntity domain.LegalEntityReference,
	) (domain.AuditorReference, bool, error)
}

// SupplierPayableAccountView 取该供应商/责任法人/币种的供应商审核应付所归集的结算账户
// （`PAR-SET-01`「首发主伙伴供应商审核应付/费用贷项的结算账户、方向、币种和归集范围」）。
// found=false 表示这一组没有登记——审核停在未决，不默认账户、不从供应商身份
// 推导：CONTEXT「结算账户……不能由客户账户或当前组织临时推导」对供应商侧同样成立。
//
// 与 SupplierAuditAuthorityView 分两个读口：授权答「谁能审」，账户答「审过的应付归哪本账」，
// 两者的未配置态等的东西不同，并成一格之后未决理由就说不出等的是哪一半。
type SupplierPayableAccountView interface {
	LoadSupplierPayableAccount(
		ctx context.Context,
		tenant domain.TenantID,
		supplier domain.SupplierPartyReference,
		legalEntity domain.LegalEntityReference,
		currency domain.CurrencyCode,
	) (domain.SettlementAccountID, bool, error)
}

// AuditedPayableKey 是审核应付的幂等键：同一应付身份只形成一次。
type AuditedPayableKey struct {
	TenantID domain.TenantID
	Payable  domain.PayableID
}

// AuditedPayableRecord 是一次审核越过提交边界留下的东西。这里刻意没有付款、收款或净额
// 字段——审核应付不表示供应商已付款（UC-SA-004 结果契约），贷项也不净入它。
type AuditedPayableRecord struct {
	Key           AuditedPayableKey
	ContentDigest string
	Payable       domain.AuditedPayable
	RecordedAt    time.Time
	// OperationEvidence 记由谁点下这一次审核，判据同 BillReceptionRecord 的同名格。auditor_ref 是审核授权册上登的那一方，不是它。
	OperationEvidence string
	// Numbering 是应付的单据号，或为什么没有（ADR-0355）。形成时在同一事务里取得，此后不变；重放读回这一格，不再取号。
	Numbering domain.DocumentNumbering
}

type AuditedPayableSaveOutcome uint8

const (
	AuditedPayableSaveOutcomeInvalid AuditedPayableSaveOutcome = iota
	AuditedPayableSaved
	AuditedPayableAlreadyRecorded
)

// AuditedPayableStore 按幂等键找回并保存审核应付（写入代数同 ADR-0031）。一行可以有几份应付，各对应一段通过的范围
// （ADR-0357 决定三）；同一行的审核在 AuditDecisionStore.LockLine 上排队，范围守恒由审核决定册担保，这里不再按行找。
// DocumentNumberUsed 答一个应付号是否已在本租户的册上，给取号判撞。
//
// PassedOnExpectedCost 把凭同一版预期成本的通过排成一队（锁到事务结束），再答各张账单已经凭这一版形成的审核应付之和。
// 一行之内的守恒管不到跨账单：同一版成本被两张账单各点名一次，各自那一行都没超，合起来却付了两遍。贷项不抵回这个和。
type AuditedPayableStore interface {
	FindByKey(ctx context.Context, key AuditedPayableKey) (AuditedPayableRecord, bool, error)
	PassedOnExpectedCost(ctx context.Context, tenant domain.TenantID, version domain.SupplierCostVersionID) (int64, error)
	DocumentNumberUsed(ctx context.Context, tenant domain.TenantID, number string) (bool, error)
	Save(ctx context.Context, record AuditedPayableRecord) (AuditedPayableSaveOutcome, error)
}

// AuditDecisionKey 是审核决定的幂等键：同一决定身份只形成一次。通过时它也是所形成审核应付的身份。
type AuditDecisionKey struct {
	TenantID domain.TenantID
	Decision domain.AuditDecisionID
}

// AuditDecisionRecord 是一次审核决定越过提交边界留下的东西：通过、争议或拒绝哪一种，落在哪一行的哪一段，依据与所解争议。
// OperationEvidence 记由谁点下这一次，判据同 BillReceptionRecord 的同名格；审核授权方在决定本体上。
type AuditDecisionRecord struct {
	Key               AuditDecisionKey
	ContentDigest     string
	Decision          domain.BillLineAuditDecision
	RecordedAt        time.Time
	OperationEvidence string
}

type AuditDecisionSaveOutcome uint8

const (
	AuditDecisionSaveOutcomeInvalid AuditDecisionSaveOutcome = iota
	AuditDecisionSaved
	AuditDecisionAlreadyRecorded
)

// AuditDecisionStore 按幂等键找回并保存审核决定（写入代数同 ADR-0031）。ListByLine 读同一主张同一行上的全部决定（不分版本，
// 含迁移回填的旧应付），审核门要在这一行的完整历史上判范围守恒。
//
// LockLine 把同一决定身份、同一行主张的审核排成一队，到本事务结束才放：后到者要在取号之前就看见先到者，同一行上的范围
// 才判得准，理由同 PublishedStatementStore.LockPublicationIntent。Save 撞主键或撞库上的范围排他约束都答`已有记录`。
type AuditDecisionStore interface {
	LockLine(ctx context.Context, key AuditDecisionKey, claim domain.BillClaimID, line domain.BillLineReference) error
	FindByKey(ctx context.Context, key AuditDecisionKey) (AuditDecisionRecord, bool, error)
	ListByLine(
		ctx context.Context,
		tenant domain.TenantID,
		claim domain.BillClaimID,
		line domain.BillLineReference,
	) ([]AuditDecisionRecord, error)
	Save(ctx context.Context, record AuditDecisionRecord) (AuditDecisionSaveOutcome, error)
}

// SupplierCreditNoteKey 是供应商费用贷项的幂等键：同一贷项身份与版本只形成一次。
type SupplierCreditNoteKey struct {
	TenantID domain.TenantID
	Note     domain.CreditNoteID
	Version  domain.CreditNoteVersion
}

// SupplierCreditNoteRecord 是一次贷项形成越过提交边界留下的东西。
type SupplierCreditNoteRecord struct {
	Key           SupplierCreditNoteKey
	ContentDigest string
	Note          domain.SupplierCreditNote
	RecordedAt    time.Time
}

type SupplierCreditNoteSaveOutcome uint8

const (
	SupplierCreditNoteSaveOutcomeInvalid SupplierCreditNoteSaveOutcome = iota
	SupplierCreditNoteSaved
	SupplierCreditNoteAlreadyRecorded
)

// SupplierCreditNoteStore 按幂等键找回并保存供应商费用贷项（写入代数同 ADR-0031）。只追加、
// 无改写口：贷项回指原应付而不改它，贷项自己的更正是新版本。
type SupplierCreditNoteStore interface {
	FindByKey(ctx context.Context, key SupplierCreditNoteKey) (SupplierCreditNoteRecord, bool, error)
	Save(ctx context.Context, record SupplierCreditNoteRecord) (SupplierCreditNoteSaveOutcome, error)
}

// SupplierBillHandoffIntent 把 UC-SA-004 越过提交边界的三种东西之一交给下游：接收记录
// （审核与对账消费）、审核应付引用、供应商费用贷项引用（UC-SA-005 核销与 UC-SA-006 经营口径
// 消费）。三者各携其记录，同一时刻只填一格，消费方自分；意图由各自幂等键认领，重放重发
// 同一份（ADR-0043 同款纪律）。应付与贷项**分别发布**（UC-SA-004 步 7）：一方投递成功不推定
// 另一方已发布（AT-SA-098）。
type SupplierBillHandoffIntent struct {
	Record     BillReceptionRecord
	Payable    AuditedPayableRecord
	CreditNote SupplierCreditNoteRecord
}

// SupplierBillHandoff 把接收记录、审核应付与贷项写入 Outbox（`OutboxSupplierBillHandoff`）。
type SupplierBillHandoff interface {
	HandOffSupplierBill(ctx context.Context, intent SupplierBillHandoffIntent) error
}

// ConfirmationCondition 是费用类型确认条件的核对应答：Met 时携带确认依据（交付确认、
// 里程碑达成……），未满足时携带缺口引用——缺口是续办入口，不是拒绝理由。
type ConfirmationCondition struct {
	Met   bool
	Basis domain.ConfirmationBasisReference
	Gap   string
}

// ChargeConfirmationConditionRegister 是确认条件目录的写口：一个费用项目要哪种确认依据。同费用项目已登同一种答重放，
// 登了另一种答冲突、不覆盖。
type ChargeConfirmationConditionRegister interface {
	SaveConfirmationCondition(
		ctx context.Context,
		tenant domain.TenantID,
		feeItem domain.FeeItemReference,
		kind domain.ConfirmationBasisKind,
		at time.Time,
	) (CatalogueRegistrationEffect, error)
}

// ConfirmationBasisRecorder 记下一笔费用到达的一份确认依据。键是（费用、费用项目、依据种类）：同键已有即答重放，不覆盖
// 先到的那份引用——确认只认一份依据，后到的同种依据不改它。
type ConfirmationBasisRecorder interface {
	RecordConfirmationBasis(
		ctx context.Context,
		tenant domain.TenantID,
		charge domain.CustomerChargeID,
		feeItem domain.FeeItemReference,
		kind domain.ConfirmationBasisKind,
		basis domain.ConfirmationBasisReference,
		at time.Time,
	) (CatalogueRegistrationEffect, error)
}

// ParcelConfirmationSerializer 让同一件包裹上「记确认依据」的两头排队：终局到达那一头读费用之前、费用形成那一头读终局之前
// 都先取它，锁到各自事务结束（ADR-0336 决定二）。费用形成那一头读代次链之前也先取它：同一件包裹各代的形成排成一列，
// 后到的一代读到的是先到那一代提交之后的链。
type ParcelConfirmationSerializer interface {
	SerializeParcelConfirmation(ctx context.Context, tenant domain.TenantID, parcel domain.ParcelReference) error
}

// EffectiveDeliveryFinalView 问一件包裹此刻有没有已终局的「有效交付」。有就交回指得回那一份终局采用的依据引用；终局
// 不是有效交付、未终局或没有终局都答 false。
type EffectiveDeliveryFinalView interface {
	FindEffectiveDeliveryFinal(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.ParcelReference,
	) (domain.ConfirmationBasisReference, bool, error)
}

// ConfirmationConditionView 取该费用类型的确认条件核对结果。found=false 表示确认
// 条件目录未配置——实例半边未提供时确认停在未决，不默认转正（UC-SA-002「费用已确认：
// 确认条件已满足」，条件本身是实例参数）。
type ConfirmationConditionView interface {
	LoadConfirmationCondition(
		ctx context.Context,
		tenant domain.TenantID,
		charge domain.CustomerChargeID,
		feeItem domain.FeeItemReference,
	) (ConfirmationCondition, bool, error)
}

// ConfirmedChargeFactsView 取这笔费用在确认时必须固定的七项事实（SA CONTEXT「费用形成
// 与证据」硬句，ADR-0087 决定一的结果列另写在费用行上）。found=false 表示确认事实册
// 上没有这一行——确认停在未决，不用空值凑格。
//
// 与 ConfirmationConditionView 分两个读口而不并成一个：条件核对答的是「这笔费用能不能
// 确认」，本读口答的是「确认下来钉哪些事实」，两者的未配置态等的东西不同（一个等确认
// 条件目录，一个等结算事实册），并成一格之后未决理由就说不出等的是哪一半。
type ConfirmedChargeFactsView interface {
	LoadConfirmedChargeFacts(
		ctx context.Context,
		tenant domain.TenantID,
		charge domain.CustomerChargeID,
	) (domain.ConfirmedChargeFacts, bool, error)
}

type ChargeSaveOutcome uint8

const (
	ChargeSaveOutcomeInvalid ChargeSaveOutcome = iota
	ChargeSaved
	ChargeAlreadyConfirmed
)

// CustomerChargeStore 按标识找回并保存客户费用（写入代数同 ADR-0031：并发二确落败
// 读回赢家，不覆盖）。
type CustomerChargeStore interface {
	FindByID(
		ctx context.Context,
		tenant domain.TenantID,
		id domain.CustomerChargeID,
	) (domain.CustomerCharge, bool, error)
	SaveConfirmed(
		ctx context.Context,
		tenant domain.TenantID,
		charge domain.CustomerCharge,
	) (ChargeSaveOutcome, error)
}

// ChargeConfirmationHandoffIntent 把已确认的费用交给对账单纳入消费（UC-SA-003 只
// 纳已确认费用）。意图由费用标识认领，重放重发同一份（ADR-0043 同款纪律）。
type ChargeConfirmationHandoffIntent struct {
	TenantID domain.TenantID
	Charge   domain.CustomerCharge
}

// ChargeConfirmationHandoff 把已确认费用写入 Outbox（`OutboxChargeConfirmationHandoff`）。
type ChargeConfirmationHandoff interface {
	HandOffChargeConfirmation(ctx context.Context, intent ChargeConfirmationHandoffIntent) error
}

// AdvanceAssessmentKey 是实际代垫评估的幂等键：同一评估标识只登一次。
type AdvanceAssessmentKey struct {
	TenantID   domain.TenantID
	Assessment domain.AdvanceAssessmentID
}

// AdvanceAssessmentRecord 是一次代垫评估越过提交边界留下的东西。
type AdvanceAssessmentRecord struct {
	Key           AdvanceAssessmentKey
	ContentDigest string
	Assessment    domain.ActualAdvanceAssessment
	RecordedAt    time.Time
}

type AdvanceAssessmentSaveOutcome uint8

const (
	AdvanceAssessmentSaveOutcomeInvalid AdvanceAssessmentSaveOutcome = iota
	AdvanceAssessmentSaved
	AdvanceAssessmentAlreadyRecorded
)

// AdvanceAssessmentStore 按幂等键找回并保存代垫评估（写入代数同 ADR-0031）。
type AdvanceAssessmentStore interface {
	FindByKey(ctx context.Context, key AdvanceAssessmentKey) (AdvanceAssessmentRecord, bool, error)
	Save(ctx context.Context, record AdvanceAssessmentRecord) (AdvanceAssessmentSaveOutcome, error)
}

// AdvanceRecoveryKey 是客户代垫回收的幂等键。
type AdvanceRecoveryKey struct {
	TenantID domain.TenantID
	Recovery domain.AdvanceRecoveryID
}

// AdvanceRecoveryRecord 是一次回收形成越过提交边界留下的东西。
type AdvanceRecoveryRecord struct {
	Key           AdvanceRecoveryKey
	ContentDigest string
	Recovery      domain.CustomerAdvanceRecovery
	RecordedAt    time.Time
}

type AdvanceRecoverySaveOutcome uint8

const (
	AdvanceRecoverySaveOutcomeInvalid AdvanceRecoverySaveOutcome = iota
	AdvanceRecoverySaved
	AdvanceRecoveryAlreadyFormed
)

// AdvanceRecoveryStore 按幂等键找回并保存客户代垫回收（写入代数同 ADR-0031）。
type AdvanceRecoveryStore interface {
	FindByKey(ctx context.Context, key AdvanceRecoveryKey) (AdvanceRecoveryRecord, bool, error)
	Save(ctx context.Context, record AdvanceRecoveryRecord) (AdvanceRecoverySaveOutcome, error)
}

// RecoveryAdjustmentKey 是回收调整的幂等键。
type RecoveryAdjustmentKey struct {
	TenantID   domain.TenantID
	Adjustment domain.RecoveryAdjustmentID
}

// RecoveryAdjustmentRecord 是一次回收调整越过提交边界留下的东西。
type RecoveryAdjustmentRecord struct {
	Key           RecoveryAdjustmentKey
	ContentDigest string
	Adjustment    domain.RecoveryAdjustment
	RecordedAt    time.Time
}

type RecoveryAdjustmentSaveOutcome uint8

const (
	RecoveryAdjustmentSaveOutcomeInvalid RecoveryAdjustmentSaveOutcome = iota
	RecoveryAdjustmentSaved
	RecoveryAdjustmentAlreadyFormed
)

// RecoveryAdjustmentStore 按幂等键找回并保存回收调整（写入代数同 ADR-0031）。
type RecoveryAdjustmentStore interface {
	FindByKey(ctx context.Context, key RecoveryAdjustmentKey) (RecoveryAdjustmentRecord, bool, error)
	Save(ctx context.Context, record RecoveryAdjustmentRecord) (RecoveryAdjustmentSaveOutcome, error)
}

// ContractResponsibilityView 取客户对该税费义务的合同责任依据。found=false 表示合同
// 责任目录未配置——回收需要合同依据（实例半边），未配置停在未决，不默认可回收。
type ContractResponsibilityView interface {
	LoadContractResponsibility(
		ctx context.Context,
		tenant domain.TenantID,
		customer domain.RecoveryCustomerReference,
		obligation domain.TaxObligationReference,
	) (domain.ContractResponsibilityReference, bool, error)
}

// AdvanceRecoveryIntent 把已形成的回收/调整交给对账单纳入消费（UC-SA-003 上游）。
// 意图由幂等键认领，重放重发同一份（ADR-0043）。
type AdvanceRecoveryIntent struct {
	Recovery   AdvanceRecoveryRecord
	Adjustment RecoveryAdjustmentRecord
}

// AdvanceRecoveryHandoff 把回收与调整写入 Outbox（`OutboxAdvanceRecoveryHandoff`）。
type AdvanceRecoveryHandoff interface {
	HandOffAdvanceRecovery(ctx context.Context, intent AdvanceRecoveryIntent) error
}

// StatementKey 是已发布对账单的寻址键：（租户，单号）。单号在发布事务里按编号规则取得（ADR-0355 决定九），作废、
// 纳入与争议都按它找单；作废以 Replace 换值，替代单取新单号。发布的幂等不在这里，见 StatementPublicationIntent。
type StatementKey struct {
	TenantID domain.TenantID
	Number   domain.StatementNumber
}

// StatementPublicationIntent 是对账单发布的幂等键（ADR-0355 决定九）：同一结算账户、周期与截止版本（截单命令里的
// 草稿版本）的发布，内容相同的重放答原单与原号，内容不同答发布意图冲突。意图到单号的关系由本上下文持有，记在
// 对账单行上。
type StatementPublicationIntent struct {
	TenantID domain.TenantID
	Account  domain.SettlementAccountID
	Period   domain.BillingPeriodReference
	Version  domain.StatementDraftVersion
}

// StatementRecord 是一次对账单发布越过提交边界留下的东西。DraftVersion 是发布意图里的截止版本；本决定之前手工发布的
// 单当时没有记下它，读回是零值（自动截单的单由迁移按它固定的 v1 补上了）。
type StatementRecord struct {
	Key           StatementKey
	ContentDigest string
	Statement     domain.PublishedStatement
	DraftVersion  domain.StatementDraftVersion
	RecordedAt    time.Time
}

type StatementSaveOutcome uint8

const (
	StatementSaveOutcomeInvalid StatementSaveOutcome = iota
	StatementSaved
	StatementAlreadyPublished
)

// PublishedStatementStore 按单号找回、按发布意图查重并保存已发布对账单（写入代数同 ADR-0031）。
//
// LockPublicationIntent 把同一发布意图的发布排成一队，到本事务结束才放：先锁、再按意图查、再取号落单，后到的那一笔
// 等先到者提交之后才查，查到的就是先到者的单，答原单或意图冲突，不会两笔都取了号、输的那笔再撞库——那样输家的号
// 已从序列取走，事务一提交就成了空号（ADR-0355 决定三只许跳号成为空号）。必须在事务里调。
//
// FindByIntent 按意图读出那一张单。FindUnversionedInPeriod 读本决定之前手工发布、没记下截止版本的同账户同账期的单（作废的
// 也读）：它们认不出截止版本，按内容与是否作废认（见截单编排 findPublished）。StatementNumberUsed 在同一事务里答一个单号
// 是否已在本租户的册上，给取号判撞。
type PublishedStatementStore interface {
	FindByKey(ctx context.Context, key StatementKey) (StatementRecord, bool, error)
	LockPublicationIntent(ctx context.Context, intent StatementPublicationIntent) error
	FindByIntent(ctx context.Context, intent StatementPublicationIntent) (StatementRecord, bool, error)
	FindUnversionedInPeriod(
		ctx context.Context,
		tenant domain.TenantID,
		account domain.SettlementAccountID,
		period domain.BillingPeriodReference,
	) ([]StatementRecord, error)
	StatementNumberUsed(ctx context.Context, tenant domain.TenantID, number string) (bool, error)
	FindOpenStatementCarryingCharge(
		ctx context.Context,
		tenant domain.TenantID,
		account domain.SettlementAccountID,
		charge domain.CustomerChargeID,
	) (StatementRecord, bool, error)
	Save(ctx context.Context, record StatementRecord) (StatementSaveOutcome, error)
	Replace(ctx context.Context, record StatementRecord) (bool, error)
}

// InclusionKey 是后续账期纳入的幂等键。
type InclusionKey struct {
	TenantID  domain.TenantID
	Inclusion domain.InclusionReference
}

// InclusionRecord 是一次后续账期纳入越过提交边界留下的东西。
type InclusionRecord struct {
	Key           InclusionKey
	ContentDigest string
	Inclusion     domain.SubsequentInclusion
	RecordedAt    time.Time
}

type InclusionSaveOutcome uint8

const (
	InclusionSaveOutcomeInvalid InclusionSaveOutcome = iota
	InclusionSaved
	InclusionAlreadyRecorded
)

// SubsequentInclusionStore 按幂等键找回并保存后续账期纳入（写入代数同 ADR-0031）。
//
// Withdraw 撤回一笔调整纳入：带它的那张对账单作废了，这笔调整回到没出账。只在原行上记撤回的时刻与依据，不删行；已经
// 撤回的再撤一次什么都不改。交回这一次有没有撤下。撤回之后同一笔调整可以由后面的单再纳入一次。
// 撤回只对调整纳入成立：后到费用的纳入是运营的决定，带它的单作废之后仍然成立，对它调 Withdraw 一行不动、答没撤。
type SubsequentInclusionStore interface {
	FindByKey(ctx context.Context, key InclusionKey) (InclusionRecord, bool, error)
	Save(ctx context.Context, record InclusionRecord) (InclusionSaveOutcome, error)
	Withdraw(ctx context.Context, key InclusionKey, basis string, at time.Time) (bool, error)
}

// ChargeAdjustmentKey 是一笔客户费用调整的幂等键。
type ChargeAdjustmentKey struct {
	TenantID   domain.TenantID
	Adjustment domain.ChargeAdjustmentID
}

// ChargeAdjustmentRecord 是一笔调整越过提交边界留下的东西。
type ChargeAdjustmentRecord struct {
	Key        ChargeAdjustmentKey
	Adjustment domain.ChargeAdjustment
	RecordedAt time.Time
}

type ChargeAdjustmentSaveOutcome uint8

const (
	ChargeAdjustmentSaveOutcomeInvalid ChargeAdjustmentSaveOutcome = iota
	ChargeAdjustmentSaved
	ChargeAdjustmentAlreadyRecorded
)

// ChargeAdjustmentStore 是普通客户费用调整的追加式登记册（ADR-0087 决定二）。写入代数
// 同 ADR-0031：同标识重放答`已登记`，不覆盖先到者。
//
// 只追加、无改写口：CONTEXT「重复触发返回原结果，语义或范围不同则形成独立关联调整」
// ——语义不同的那一笔本就该另起一个调整标识，因此这里不需要内容冲突格。
//
// 本册只收 domain.ChargeAdjustment，而它的种类封闭在 UC-SA-002 拥有的计价纠错与商业让利
// 两格；赔付、索赔退款、追偿与供应商贷项各归其唯一创建用例与各自的册，在这里连可表达的
// 取值都没有（CONTEXT「调整类型与唯一所有权」表）。
type ChargeAdjustmentStore interface {
	FindByKey(ctx context.Context, key ChargeAdjustmentKey) (ChargeAdjustmentRecord, bool, error)
	ListByCharge(
		ctx context.Context,
		tenant domain.TenantID,
		charge domain.CustomerChargeID,
	) ([]ChargeAdjustmentRecord, error)
	Save(ctx context.Context, record ChargeAdjustmentRecord) (ChargeAdjustmentSaveOutcome, error)
}

// ChargeAdjustmentView 是调整册的只读半边：按标识取回一笔既有调整，供 UC-SA-003 把它纳入
// 后续账期（步 7「接收发布后的……既有调整，校验其唯一创建用例和有效性，关联原账单并归入
// 后续周期」）。
//
// 它与 ChargeAdjustmentStore 分成两个名字，理由在 CONTEXT「调整类型与唯一所有权」表：
// 后续对账纳入「只拥有纳入关系，不创建任何……借项或贷项调整」，而 internal/architecture 的
// TestOnlyTheOwningUseCaseReachesTheChargeAdjustmentRegister 按名字守着「编排包内只有唯一
// 创建用例够得着 ChargeAdjustmentStore」。截单编排要读调整却不许拿到写口，只能给它一个
// **没有 Save 的类型**——这不是绕那道门，是那道门要的形状：读与写在类型上分开，读方连
// 能写的方法都拿不到。适配器同一个类型两个接口都实现，行模型只有一份。
type ChargeAdjustmentView interface {
	FindByKey(ctx context.Context, key ChargeAdjustmentKey) (ChargeAdjustmentRecord, bool, error)
	// ListUnbilledForCutoff 交这一户、这一结算币下还没进任何未作废对账单、也还没纳入后续账期的调整。
	// charges 是本期要出账的费用。includePrior 为真时，一并交回挂在同一账户已发布、未作废对账单上的那些。
	ListUnbilledForCutoff(
		ctx context.Context,
		tenant domain.TenantID,
		account domain.SettlementAccountID,
		currency domain.CurrencyCode,
		charges []domain.CustomerChargeID,
		includePrior bool,
	) ([]ChargeAdjustmentRecord, error)
}

// DisputeKey 是客户异议的幂等键。
type DisputeKey struct {
	TenantID domain.TenantID
	Dispute  domain.DisputeID
}

// DisputeRecord 是一次异议越过提交边界留下的东西。裁定以 Replace 换值——异议是独立
// 对象，不改写对账单。
type DisputeRecord struct {
	Key           DisputeKey
	ContentDigest string
	Dispute       domain.StatementDispute
	RecordedAt    time.Time
	// OperationEvidence 记经哪个渠道、由谁代登记这一项争议；ResolutionEvidence 记由谁形成当前那一次处理（运营决定口是
	// `OPERATOR/<发行方>#<sub>`，ADR-0354 决定四）。只作审计：不进摘要、不进重放比对，也不进任何门；编排直调与存量行为空，
	// 读作「这一份不记提交方」。待复核再处理时 ResolutionEvidence 跟着裁定三件一起换成后一位，前一位不留。
	OperationEvidence  string
	ResolutionEvidence string
	// Numbering 是争议的单据号，或为什么没有（ADR-0355）。登记时在同一事务里取得，此后不变；重放读回这一格，不再取号。
	Numbering domain.DocumentNumbering
}

type DisputeSaveOutcome uint8

const (
	DisputeSaveOutcomeInvalid DisputeSaveOutcome = iota
	DisputeSaved
	DisputeAlreadyOpened
)

// StatementDisputeStore 按幂等键找回并保存异议（写入代数同 ADR-0031）。LockRegistration 把同一争议标识的登记排成一队，
// 到本事务结束才放，理由同 PublishedStatementStore.LockPublicationIntent：后到者先看见先到者的那一项，按内容答已存在
// 或冲突，不在取了号之后才撞主键。DocumentNumberUsed 答一个争议号是否已在本租户的册上，给取号判撞。
type StatementDisputeStore interface {
	FindByKey(ctx context.Context, key DisputeKey) (DisputeRecord, bool, error)
	LockRegistration(ctx context.Context, key DisputeKey) error
	DocumentNumberUsed(ctx context.Context, tenant domain.TenantID, number string) (bool, error)
	Save(ctx context.Context, record DisputeRecord) (DisputeSaveOutcome, error)
	Replace(ctx context.Context, record DisputeRecord) (bool, error)
}

// StatementIntent 把对账单事件交给下游（客户通知、外部资金核销的目标索引）。发布、
// 作废与后续纳入各携其记录，消费方自分；重放重发同一份（ADR-0043）。
type StatementIntent struct {
	Statement StatementRecord
	Inclusion InclusionRecord
}

// StatementHandoff 把对账单事件写入 Outbox（`OutboxStatementHandoff`）。
type StatementHandoff interface {
	HandOffStatement(ctx context.Context, intent StatementIntent) error
}

// FundsFactKey 是外部资金事实的**身份**键：事实归银行/支付系统拥有，同一事实引用只有一条身份、
// 首版只采用一次；更正是同一身份下回指前版的新版本（UC-SA-001「更正必须形成新来源版本」），
// 版本在记录的 Fact 上、不在键上——映射与核销引用的也是身份，不是某一版（票 sa-cc/20 裁决 1）。
type FundsFactKey struct {
	TenantID domain.TenantID
	Fact     domain.FundsFactReference
}

// FundsFactRecord 是一次资金事实采用越过提交边界留下的东西：一条记录就是一个版本。
type FundsFactRecord struct {
	Key           FundsFactKey
	ContentDigest string
	Fact          domain.ExternalFundsFact
	RecordedAt    time.Time
	// OperationEvidence 是采用这一版的操作证据：经哪个渠道、由谁提交（ADR-0236 决定三）。空即这一路不记提交方。只进审计——不进
	// ContentDigest、不进重放比对、不进任何门：同一版本由另一位操作者重放答已存在，交回的仍是首次那一位。
	OperationEvidence string
}

type FundsFactSaveOutcome uint8

const (
	FundsFactSaveOutcomeInvalid FundsFactSaveOutcome = iota
	FundsFactSaved
	// FundsFactAlreadyAdopted 落在（身份、版本）已在——身份已在而版本是新的，正是更正版本该走进去的口。
	// 库上守链形的唯一约束（一条事实一个首版、一个前版只被更正一次）撞上时也答它：这一版没有落，
	// 占着那个位置的是先到的那一版，编排读回链头作答。同一个「回指的不是当前链头」，顺序到达在 CorrectFact
	// 里答`未受理`，并发到达撞约束才答它、交回赢家那一版；两答不一致是缺陷（票 demo-chain-gaps/125 的 SA 同形
	// 追记）：编排读回赢家后不比内容摘要，在线口的答复又不带记录，输家分不出自己那份被丢了。
	FundsFactAlreadyAdopted
)

// ExternalFundsFactStore 按身份键找回并保存资金事实引用（写入代数同 ADR-0031）。
//
// FindByKey 交回**链头**——无后继的那一版，也就是最近采用的那一版：本上下文是铸造方，更正必须回指当前
// 链头（票 sa-cc/20 裁决 2），链因此线性、链头唯一，不需要「谁是当前」的标记。Map / Apply 按它读当前
// 有效版本；FindVersion 按版本字面读某一版，给「同版本重放 / 冲突」的判定与回指核对用。
type ExternalFundsFactStore interface {
	FindByKey(ctx context.Context, key FundsFactKey) (FundsFactRecord, bool, error)
	FindVersion(ctx context.Context, key FundsFactKey, version domain.FundsFactVersion) (FundsFactRecord, bool, error)
	Save(ctx context.Context, record FundsFactRecord) (FundsFactSaveOutcome, error)
}

// AdoptedFundsFactView 按（租户、资金事实引用、采用版本）取回一条已采用事实的只读本体——
// 给下游按 `settlement-accounting.external-funds-fact.adopted` 信封所带的引用回查内容用
// （今天是 `customs-compliance` 的税费付款核对，票 sa-cc/03）。
//
// 键带版本、取信封所指的那一版而不取当前版：信封先后与版本先后不同源，按 latest 读会把后到的
// 更正当成原事实（票 lc/24 的教训）。库里还没有那一版（可见性滞后，或存的是另一版）就诚实答
// found=false，由消费方按自己的续办纪律处置。
//
// 与 ExternalFundsFactStore 分名（形照 parcel-shipment 的 LabelTransactionsByParcelView）：读方拿到
// 事实本体，但不该拿到 Save；写侧登记面的键也不带版本。
type AdoptedFundsFactView interface {
	LoadAdoptedFundsFact(
		ctx context.Context,
		tenant domain.TenantID,
		fact domain.FundsFactReference,
		version domain.FundsFactVersion,
	) (domain.ExternalFundsFact, bool, error)
}

// CollectedPrincipalFundsFact 是 collection-remittance 按事实引用读到的一条资金事实：Head 是当前链头那一版的本体
// （外部更正照采，后到的版本才是此刻的金额），SetAside 说它在结算一侧是否已被整条认作代收本金（TargetCollectedPrincipal
// 映射在册）。两者一起答「这条回款此刻是多少钱、是不是运营企业替客户保管的那一种」。
type CollectedPrincipalFundsFact struct {
	Head     domain.ExternalFundsFact
	SetAside bool
}

// CollectedPrincipalFundsView 是 collection-remittance 登记与移位运营企业真实到账时读结算已采用事实的口（ADR-0330）。
// 代收与清分不读结算的表，只经这一口读：事实归结算采用，认作代收本金也在结算一侧判，那边才看得见这条事实上有没有别的映射。
//
// LockCollectedPrincipalFact 在调用方的事务里先对事实身份行取共享锁、再另起一句读链头与认作状态，找不到事实答 found=false。
// 共享锁与结算一侧外部更正、映射、核销取的 FOR UPDATE 互斥（FundsFactApplicationLock 头注）：读到的金额在读方事务提交
// 之前不会被更正改掉，读方据此判的「引用同一条事实的到账之和不超过它」到落册那一刻仍然成立；更正排在读方事务之后，读方下一次
// 再读才看见新金额。无环境事务即拒。读方先取自己的锁、再取这一把，结算一侧从不回头等读方的锁，两边接不成环。
type CollectedPrincipalFundsView interface {
	LockCollectedPrincipalFact(
		ctx context.Context,
		tenant domain.TenantID,
		fact domain.FundsFactReference,
	) (CollectedPrincipalFundsFact, bool, error)
}

// FundsMappingKey 是资金映射的幂等键。
type FundsMappingKey struct {
	TenantID domain.TenantID
	Mapping  domain.MappingReference
}

// FundsMappingRecord 是一次映射越过提交边界留下的东西。
type FundsMappingRecord struct {
	Key           FundsMappingKey
	ContentDigest string
	Mapping       domain.FundsMapping
	RecordedAt    time.Time
	// OperationEvidence 是映射的提交方，只作审计（判据同 FundsFactRecord 同名字段）；离线命令与存量行为空。
	OperationEvidence string
}

type FundsMappingSaveOutcome uint8

const (
	FundsMappingSaveOutcomeInvalid FundsMappingSaveOutcome = iota
	FundsMappingSaved
	FundsMappingAlreadyRecorded
)

// FundsMappingStore 按幂等键找回并保存资金映射（写入代数同 ADR-0031）。
//
// ListByFact 交回一条事实上全部已登记的映射（任何目标种类），按映射标识排序。整条认作代收本金与别的映射互斥，
// 编排要在事实锁下读回它们才判得了（MapExternalFundsHandler.Map）；没有映射即空切片。
type FundsMappingStore interface {
	FindByKey(ctx context.Context, key FundsMappingKey) (FundsMappingRecord, bool, error)
	ListByFact(ctx context.Context, tenant domain.TenantID, fact domain.FundsFactReference) ([]FundsMappingRecord, error)
	Save(ctx context.Context, record FundsMappingRecord) (FundsMappingSaveOutcome, error)
}

// SettlementApplicationKey 是核销的幂等键。撤销以 Replace 换值，撤销关系在本体上。
type SettlementApplicationKey struct {
	TenantID    domain.TenantID
	Application domain.ApplicationReference
}

// SettlementApplicationRecord 是一次核销越过提交边界留下的东西。
type SettlementApplicationRecord struct {
	Key           SettlementApplicationKey
	ContentDigest string
	Application   domain.SettlementApplication
	RecordedAt    time.Time
	// OperationEvidence 是核销的提交方，ReversalEvidence 是撤销的提交方；只作审计，离线命令与存量行为空。
	OperationEvidence string
	ReversalEvidence  string
}

type SettlementApplicationSaveOutcome uint8

const (
	SettlementApplicationSaveOutcomeInvalid SettlementApplicationSaveOutcome = iota
	SettlementApplicationSaved
	SettlementApplicationAlreadyApplied
)

// SettlementApplicationStore 按幂等键找回并保存核销（写入代数同 ADR-0031）。
type SettlementApplicationStore interface {
	FindByKey(ctx context.Context, key SettlementApplicationKey) (SettlementApplicationRecord, bool, error)
	Save(ctx context.Context, record SettlementApplicationRecord) (SettlementApplicationSaveOutcome, error)
	Replace(ctx context.Context, record SettlementApplicationRecord) (bool, error)
}

// FundsFactApplicationLock 锁一条资金事实并交回它上面未撤销核销的 applied 合计，核销据此判事实一级的上限
// （domain.SettlementApplication.AdmitWithinFact），外部更正据此说出新金额低于合计的超核（FundsResult.OverAppliedMinor）。
// 锁在调用方的事务里取、随事务结束放；锁后另起一句求合计，等锁的那一路读得到先到那笔已提交的核销。found=false 即
// 本租户没有这条事实。无环境事务即拒。
//
// 资金侧的锁只按一个全序取：事实（本口）→ 金额本体（ClaimSettlementTargets.LockClaimTarget，按格、引用）→ 运营余额
// 作用域（OperationalBalanceAdvance.LockOperationalBalanceScope，按法人、账户、币种）。哪条路径用不到前面的就从后面接着取，
// 不倒回去——两笔事务各握一半等另一半就是这样排除的。同一类里要取几把时按同一个键序取：金额本体按（格、引用），作用域
// 按（法人、账户、币种）。核销、撤销与更正路上随写入隐式取的行锁（核销主键与版本行插入时的等待、operational_balance
// 与 credit_standing 的 upsert、Outbox 入队）都落在作用域锁之后。任何一种目标的映射都先取本口、再读这条事实上已有的映射、再插映射行（整条认作代收本金与别的映射互斥，
// 要在同一把锁下读回再判）；映到对账单或账户的，之后再取作用域，映到别的目标的不取作用域。插映射行时的等待只会撞上同一
// 映射键的另一笔映射，那一笔已过了它自己的事实锁、往后只取作用域锁，而握作用域锁的事务都已过了事实锁、不会回头等哪一条
// 事实或哪一行映射，所以接不成环。作用域咨询锁的键是
// 哈希，两个作用域撞上同一把锁时这把锁的先后不再跟着键序，最坏由库的死锁检测拒掉其中一笔、答未决重试。
//
// 取哪几个作用域，就是这一笔改了 P 或 W 的那几个（ADR-0283；P 的记法见 CustomerReceiptBooks.CustomerDirectionNets）：
//   - 映到对账单或账户：目标所在的作用域；一条收款由这一笔从落到一个作用域变成两个时，连原来那个。
//   - 核销与撤销：对账单分配与账户分配所指的作用域；事实只落到一个作用域时那一个；事实是退回时它落到的全部作用域。
//   - 外部更正：事实落到的全部客户应收作用域（ADR-0285）——金额变了，收款的封顶与退回的 −(d+r) 都随之变，不逐个判
//     哪个作用域的 P 真动了。更正先取本口再读，取在落版本行之前：版本行的外键那把 KEY SHARE 来在读之后，晚了。
//
// 别的作用域不碰：一个作用域账已不平，只有碰到它的那一笔答账不平。
type FundsFactApplicationLock interface {
	LockFundsFactApplications(ctx context.Context, key FundsFactKey) (appliedMinor int64, found bool, err error)
}

// ClaimSettlementTargets 读、锁资金映射指向的两格金额本体：客户赔付（`customer_claim_amount` 那一条）与追偿认可
// （`recovery_acknowledgement` 那一条）。只读不写——映射与核销不改被指向的金额。按租户取：他租户的与不存在的同答
// false，两者对调用方是同一件事（ADR-0029）。
type ClaimSettlementTargets interface {
	// FindClaimTarget 核这条金额在本租户的册上在不在。映射用它；金额本体只增不改，映射时不必锁。
	FindClaimTarget(ctx context.Context, tenant domain.TenantID, key domain.ClaimTargetKey) (bool, error)
	// LockClaimTarget 在调用方的事务里先锁住那条金额，再读指向它、尚未撤销的核销分配净额，交回它的未核销面。
	// 锁与随后落核销同一笔事务：两笔并发核销同一条金额时后到的那笔等前一笔提交，读到的已核销含前一笔。
	// 在锁序全序里排在事实之后、运营余额作用域之前（FundsFactApplicationLock 头注）。
	// 无环境事务即拒（bentopg.ErrTransactionRequired）。
	LockClaimTarget(ctx context.Context, tenant domain.TenantID, key domain.ClaimTargetKey) (domain.ClaimTargetStanding, bool, error)
}

// SettlementApplicationIntent 把核销/撤销交给下游（对账单与应付的已结视图）。重放
// 重发同一份（ADR-0043）。
type SettlementApplicationIntent struct {
	Record SettlementApplicationRecord
}

// ErrSettlementApplicationHandoffRejected 表示核销或撤销信封被框架的确定性校验拒收（形状、长度、字符集）：同一份输入重投
// 永远同一个结果，与 Outbox 存储不可用那类重投会变的失败是两格（同 ErrFundsFactHandoffRejected 那条判据）。编排据此整笔
// 不作答、让事务壳回滚，不折成一个重跑永远补不上的续办引用。
var ErrSettlementApplicationHandoffRejected = errors.New("settlement accounting: settlement application handoff envelope rejected by envelope validation")

// SettlementApplicationHandoff 把核销与撤销写入 Outbox（`OutboxSettlementApplicationHandoff`）。信封被框架确定性校验拒收时
// 交回的错误 errors.Is ErrSettlementApplicationHandoffRejected；别的失败都是依赖不可用。
type SettlementApplicationHandoff interface {
	HandOffSettlementApplication(ctx context.Context, intent SettlementApplicationIntent) error
}

// ExternalFundsFactIntent 把一条已采用的外部资金事实交给下游——今天是 `customs-compliance`
// 的税费付款核对（票 sa-cc/02）。载荷只带引用（租户、事实引用、采用版本），金额与币种由
// 消费方按引用读 SA 读口：事实归银行、支付或财务系统拥有，SA 只采用一次、只发引用，不把
// 金额复制成第二处权威（ADR-0137 决定四）。更正是回指原事实的新版本，同一事件类型再发一
// 封（票 02 裁决 2）。重放重发同一份（ADR-0043）。
type ExternalFundsFactIntent struct {
	Record FundsFactRecord
}

// ErrFundsFactHandoffRejected 表示交接口铸出的采用信封被框架的**确定性**校验拒收（形状、长度、字符集）：同一份输入
// 重投永远同一个结果，与「Outbox 存储不可用」那类重投会变的失败是两格（票 sa-cc/32 裁决 2，形照 customs-compliance
// 的 ErrHandoffEnvelopeRejected）。交接口用它包住框架的拒收错误交出来，编排据此整笔不作答、让事务壳回滚——折成续办
// 引用会让「重跑同一命令补发同一封」在这一格恒假：版本行已提交、信封永不出，人照做只会一直退未决。
var ErrFundsFactHandoffRejected = errors.New("settlement accounting: funds fact handoff envelope rejected by envelope validation")

// ExternalFundsFactHandoff 把资金事实采用写入 Outbox（`OutboxExternalFundsFactHandoff`）。信封 ID 由（租户 / 事实 /
// 版本）折成定长指纹形（票 sa-cc/32 裁决 1），分区主体仍是可读的「租户 / 资金事实」。信封被框架确定性校验拒收时交回
// 的错误 errors.Is ErrFundsFactHandoffRejected；别的失败都是依赖不可用。
type ExternalFundsFactHandoff interface {
	HandOffExternalFundsFact(ctx context.Context, intent ExternalFundsFactIntent) error
}

// DutyPaymentVerificationAdoptionKey 是结算输入版本里「付款核对」一格的幂等键：租户加提供方核对版本的
// 完整引用（申报范围、税费义务、资金事实、版本指纹）。同一版重放答`已采用`；没有「同键异内容」这一格
// ——核对版本在 customs-compliance 那头不可变，内容变了是新指纹、新版本、新信封，到这里就是另一个键。
type DutyPaymentVerificationAdoptionKey struct {
	TenantID     domain.TenantID
	Verification domain.DutyPaymentVerificationReference
}

// DutyPaymentVerificationAdoptionRecord 是一次采用越过提交边界留下的东西。没有 ContentDigest：键就是
// 全部内容，采用时刻不参与重放比对——同一版第二次到达是重放，不是另一次采用。
type DutyPaymentVerificationAdoptionRecord struct {
	Key      DutyPaymentVerificationAdoptionKey
	Adoption domain.DutyPaymentVerificationAdoption
}

type DutyPaymentVerificationAdoptionSaveOutcome uint8

const (
	DutyPaymentVerificationAdoptionSaveOutcomeInvalid DutyPaymentVerificationAdoptionSaveOutcome = iota
	DutyPaymentVerificationAdoptionSaved
	DutyPaymentVerificationAlreadyAdopted
)

// DutyPaymentVerificationAdoptionStore 按幂等键找回并保存付款核对的采用（写入代数同 ADR-0031）。它是
// 结算输入版本今天唯一落成的一格（票 sa-cc/09）：税费版本、资金事实、付款方、合同责任几格的采用口另有
// 各自的票，不预开。
type DutyPaymentVerificationAdoptionStore interface {
	FindByKey(ctx context.Context, key DutyPaymentVerificationAdoptionKey) (DutyPaymentVerificationAdoptionRecord, bool, error)
	Save(ctx context.Context, record DutyPaymentVerificationAdoptionRecord) (DutyPaymentVerificationAdoptionSaveOutcome, error)
}

// DutyPaymentVerificationView 按引用向 `customs-compliance` 问：信封所指的那一版税费付款核对在不在册
// （票 sa-cc/09 做法 2，口径同票 03 裁决：按键取、走提供方只读口、取信封所指版本不取 latest）。
// 消费侧适配器 `adapters/customscompliance` 实现它；`application` 不 import 提供方。
//
// 只答在不在，不带三态：采用一格只需要确认引用指得到一版真实存在的核对；覆盖 / 差额 / 有效性由
// customs-compliance 持有，实际代垫判断形成时再按同一引用回读，不在采用时转述——转述一次就多一处口径。
// found=false 即那一版在提供方还看不见：可见性滞后是续办不是毒丸，重投会改变结果。
type DutyPaymentVerificationView interface {
	DutyPaymentVerificationExists(
		ctx context.Context,
		tenant domain.TenantID,
		verification domain.DutyPaymentVerificationReference,
	) (bool, error)
}

// AllocationRuleView 取来源费用适用的分摊规则版本。found=false 表示分摊规则目录未
// 配置——无规则不分摊、不默认均摊（实例半边，AT-SA-123）。
type AllocationRuleView interface {
	LoadAllocationRule(
		ctx context.Context,
		tenant domain.TenantID,
		source domain.AllocationSourceReference,
	) (domain.AllocationRuleVersionReference, bool, error)
}

// AllocationKey 是成本分摊的幂等键。重分摊以 Replace 换值，版本链在本体上回指。
type AllocationKey struct {
	TenantID   domain.TenantID
	Allocation domain.AllocationID
}

// AllocationRecord 是一次分摊越过提交边界留下的东西。
type AllocationRecord struct {
	Key           AllocationKey
	ContentDigest string
	Allocation    domain.CostAllocation
	RecordedAt    time.Time
}

type AllocationSaveOutcome uint8

const (
	AllocationSaveOutcomeInvalid AllocationSaveOutcome = iota
	AllocationSaved
	AllocationAlreadyFormed
)

// CostAllocationStore 按幂等键找回并保存成本分摊（写入代数同 ADR-0031）。
type CostAllocationStore interface {
	FindByKey(ctx context.Context, key AllocationKey) (AllocationRecord, bool, error)
	Save(ctx context.Context, record AllocationRecord) (AllocationSaveOutcome, error)
	Replace(ctx context.Context, record AllocationRecord) (bool, error)
}

// OperatingResultKey 是经营结果快照的幂等键：同一（口径+账期+基准）一版一登，重派生
// 以 Replace 换值、新版本关联原截点（AT-SA-137）。
type OperatingResultKey struct {
	TenantID domain.TenantID
	Scope    domain.OperatingScopeReference
	Period   domain.BillingPeriodReference
	Basis    domain.OperatingBasis
}

// OperatingResultRecord 是一次指标派生越过提交边界留下的东西。
type OperatingResultRecord struct {
	Key           OperatingResultKey
	ContentDigest string
	Result        domain.OperatingResult
	RecordedAt    time.Time
}

type OperatingResultSaveOutcome uint8

const (
	OperatingResultSaveOutcomeInvalid OperatingResultSaveOutcome = iota
	OperatingResultSaved
	OperatingResultAlreadyDerived
)

// OperatingResultStore 按幂等键找回并保存经营结果（写入代数同 ADR-0031）。
type OperatingResultStore interface {
	FindByKey(ctx context.Context, key OperatingResultKey) (OperatingResultRecord, bool, error)
	Save(ctx context.Context, record OperatingResultRecord) (OperatingResultSaveOutcome, error)
	Replace(ctx context.Context, record OperatingResultRecord) (bool, error)
}

// OperatingIntent 把分摊与指标交给分析消费。重放重发同一份（ADR-0043）。
type OperatingIntent struct {
	Allocation AllocationRecord
	Result     OperatingResultRecord
}

// OperatingHandoff 把分摊与指标写入 Outbox（`OutboxOperatingHandoff`）。
type OperatingHandoff interface {
	HandOffOperating(ctx context.Context, intent OperatingIntent) error
}

// ClaimAmountRuleView 取责任结论适用的限额/比例/免赔金额规则版本。found=false 表示
// 金额规则册上没有这一行——没有规则版本不形成金额（AT-SA-147）。限额、比例、免赔
// 怎样组成金额不在这本册里，三项取值在 AmountGrammarView。
type ClaimAmountRuleView interface {
	LoadClaimAmountRule(
		ctx context.Context,
		tenant domain.TenantID,
		responsibility domain.ResponsibilityConclusionReference,
	) (domain.AmountRuleVersionReference, bool, error)
}

// ClaimAmountKey 是客户方向索赔金额的幂等键。
type ClaimAmountKey struct {
	TenantID domain.TenantID
	Amount   domain.CustomerClaimAmountID
}

// ClaimAmountRecord 是一笔赔付/退款金额越过提交边界留下的东西。
type ClaimAmountRecord struct {
	Key           ClaimAmountKey
	ContentDigest string
	Amount        domain.CustomerClaimAmount
	RecordedAt    time.Time
}

type ClaimAmountSaveOutcome uint8

const (
	ClaimAmountSaveOutcomeInvalid ClaimAmountSaveOutcome = iota
	ClaimAmountSaved
	ClaimAmountAlreadyFormed
)

// CustomerClaimAmountStore 按幂等键找回并保存索赔金额（写入代数同 ADR-0031）。
type CustomerClaimAmountStore interface {
	FindByKey(ctx context.Context, key ClaimAmountKey) (ClaimAmountRecord, bool, error)
	Save(ctx context.Context, record ClaimAmountRecord) (ClaimAmountSaveOutcome, error)
}

// ReceivableKey 是应追偿金额的幂等键。
type ReceivableKey struct {
	TenantID   domain.TenantID
	Receivable domain.RecoveryReceivableID
}

// ReceivableRecord 是一笔应追偿越过提交边界留下的东西。
type ReceivableRecord struct {
	Key           ReceivableKey
	ContentDigest string
	Receivable    domain.RecoveryReceivable
	RecordedAt    time.Time
}

type ReceivableSaveOutcome uint8

const (
	ReceivableSaveOutcomeInvalid ReceivableSaveOutcome = iota
	ReceivableSaved
	ReceivableAlreadyFormed
)

// RecoveryReceivableStore 按幂等键找回并保存应追偿（写入代数同 ADR-0031）。
type RecoveryReceivableStore interface {
	FindByKey(ctx context.Context, key ReceivableKey) (ReceivableRecord, bool, error)
	Save(ctx context.Context, record ReceivableRecord) (ReceivableSaveOutcome, error)
}

// AcknowledgementKey 是追偿认可的幂等键。
type AcknowledgementKey struct {
	TenantID        domain.TenantID
	Acknowledgement domain.AcknowledgementID
}

// AcknowledgementRecord 是一次认可越过提交边界留下的东西。
type AcknowledgementRecord struct {
	Key             AcknowledgementKey
	ContentDigest   string
	Acknowledgement domain.RecoveryAcknowledgement
	RecordedAt      time.Time
}

type AcknowledgementSaveOutcome uint8

const (
	AcknowledgementSaveOutcomeInvalid AcknowledgementSaveOutcome = iota
	AcknowledgementSaved
	AcknowledgementAlreadyRecorded
)

// RecoveryAcknowledgementStore 按幂等键找回并保存认可（写入代数同 ADR-0031）。
type RecoveryAcknowledgementStore interface {
	FindByKey(ctx context.Context, key AcknowledgementKey) (AcknowledgementRecord, bool, error)
	Save(ctx context.Context, record AcknowledgementRecord) (AcknowledgementSaveOutcome, error)
}

// ClaimAdjustmentKey 是索赔金额调整的幂等键。
type ClaimAdjustmentKey struct {
	TenantID   domain.TenantID
	Adjustment domain.ClaimAmountAdjustmentID
}

// ClaimAdjustmentRecord 是一次调整越过提交边界留下的东西。
type ClaimAdjustmentRecord struct {
	Key           ClaimAdjustmentKey
	ContentDigest string
	Adjustment    domain.ClaimAmountAdjustment
	RecordedAt    time.Time
}

type ClaimAdjustmentSaveOutcome uint8

const (
	ClaimAdjustmentSaveOutcomeInvalid ClaimAdjustmentSaveOutcome = iota
	ClaimAdjustmentSaved
	ClaimAdjustmentAlreadyFormed
)

// ClaimAmountAdjustmentStore 按幂等键找回并保存调整（写入代数同 ADR-0031）。
type ClaimAmountAdjustmentStore interface {
	FindByKey(ctx context.Context, key ClaimAdjustmentKey) (ClaimAdjustmentRecord, bool, error)
	Save(ctx context.Context, record ClaimAdjustmentRecord) (ClaimAdjustmentSaveOutcome, error)
}

// ClaimSettlementIntent 把赔付金额与调整交给对账单纳入、把应追偿与认可交给追偿链。
// 各携其记录，消费方自分；重放重发同一份（ADR-0043）。
type ClaimSettlementIntent struct {
	ClaimAmount     ClaimAmountRecord
	Receivable      ReceivableRecord
	Acknowledgement AcknowledgementRecord
	Adjustment      ClaimAdjustmentRecord
}

// ClaimSettlementHandoff 把索赔结算各记录写入 Outbox（`OutboxClaimSettlementHandoff`）。
type ClaimSettlementHandoff interface {
	HandOffClaimSettlement(ctx context.Context, intent ClaimSettlementIntent) error
}
