// Package ports 声明 parcel-shipment 自己拥有的语义边界。这里只有接口：它们的
// PostgreSQL 适配器仍阻断在 Bento 持久化闸门之后（ADR-0017），所以当前唯一的实现是
// 测试用的确定性替身。
package ports

import (
	"context"
	"errors"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// SourceSubmissionRepository 在明确的来源作用域下保全不可变来源事实。查询以完整的
// SourceIdentity 为键，因此否定结果不区分「不存在」与「属于另一个租户或客户账户」。
type SourceSubmissionRepository interface {
	FindPreserved(ctx context.Context, identity domain.SourceIdentity) (domain.SourceSubmissionFingerprint, bool, error)
	Preserve(ctx context.Context, submission domain.SourceSubmissionFingerprint) error
	// AppendObservation 记录同一逻辑请求再次被观察到。它追加在已保全事实旁边，绝不
	// 替换它——这正是不同的 occurredAt/receivedAt 无法改写历史的原因。
	AppendObservation(ctx context.Context, observed domain.SourceSubmissionFingerprint) error
}

// ShipmentRequestSaveOutcome 是一次委托聚合写入在本上下文的落点。
//
// `版本冲突`不译成 error。写入这条路走通了，只是有人先落了一步——那是业务答案而非技术故障，
// 调用方要做的是重读再重放，不是把同一份过期聚合当作故障重试。译成 error 之后调用方只剩
// 「没落库」一格，而那一格既可能是库坏了也可能是正常竞争，两者的运维动作相反（ADR-0031）。
type ShipmentRequestSaveOutcome uint8

const (
	ShipmentRequestSaveOutcomeInvalid ShipmentRequestSaveOutcome = iota
	ShipmentRequestSaved
	ShipmentRequestRevisionConflict
)

func (outcome ShipmentRequestSaveOutcome) String() string {
	switch outcome {
	case ShipmentRequestSaved:
		return "SAVED"
	case ShipmentRequestRevisionConflict:
		return "REVISION_CONFLICT"
	default:
		return ""
	}
}

// ShipmentRequestInsertOutcome 是一次建单写入在本上下文的落点。
//
// `已存在`不译成 error，理由与 Save 那一格相同：写入这条路走通了，只是另一方先把同一个来源
// 身份建了单——那是业务答案而非技术故障。译成 error，调用方只剩「没落库」一格，而那一格既
// 可能是库坏了也可能是一次正常的并发重复，两者的运维动作相反（ADR-0031）。
//
// 它与 Save 的`版本冲突`**不共用一个代数**，判据是恢复动作不同：`版本冲突`要重读再重放，
// `已存在`要回到重放判定去重答。这一格由 `PBC-04`「并发重复不能创建第二份委托或第二个
// EventID」驱动。
//
// **`已存在`不是一个终局取值。** ADR-0031 的入口条件问「已经建过了」是不是就是 `SubmitOutcome`
// 里既有的`已有结果`，答案是否定的：建单前的重放判定先用 `ClassifySourceSubmission` 比内容，
// 同内容才答`已有结果`，不同内容答`接入冲突`；而既有那一份的内容同样可能与本次不同。直接译成
// `已有结果`会跳过那次内容比对，对一份其实是另一个载荷的输入答「这次请求已经办过了」。所以
// 编排拿到它要做的是**回去按重放规则重答**，而不是照抄某一格。
type ShipmentRequestInsertOutcome uint8

const (
	ShipmentRequestInsertOutcomeInvalid ShipmentRequestInsertOutcome = iota
	ShipmentRequestInserted
	ShipmentRequestAlreadyExists
)

func (outcome ShipmentRequestInsertOutcome) String() string {
	switch outcome {
	case ShipmentRequestInserted:
		return "INSERTED"
	case ShipmentRequestAlreadyExists:
		return "ALREADY_EXISTS"
	default:
		return ""
	}
}

// ShipmentRequestRepository 以产生委托的来源身份为键存储委托聚合，这样重放才能返回
// 原委托而不是再建一份。
//
// Insert 与 Save 分开：建单只能发生一次，而决定是在既有委托上推进。合成一个方法会让
// 「这是第一份还是第二份」失去表达。
//
// Save 的预期版本由聚合自己携带（`request.Revision()`），不作独立参数：ADR-0028 已把
// 「聚合只记自己是从哪一版读出来的」定为版本字段的含义，那就是预期版本；再开一个参数是
// 造第二个来源，而两者相等由「转移一律不动版本」保证、不由本签名保证（ADR-0031）。
//
// Insert 与 Save 各有各的写入结果代数，理由见 ShipmentRequestInsertOutcome：两者的失败答案
// 不是同一件事，恢复动作也不同。ADR-0031 把 Insert 那一格登记为已知缺口，本签名关闭它。
type ShipmentRequestRepository interface {
	FindBySourceIdentity(ctx context.Context, identity domain.SourceIdentity) (domain.ShipmentRequest, bool, error)
	Insert(
		ctx context.Context,
		identity domain.SourceIdentity,
		request domain.ShipmentRequest,
	) (ShipmentRequestInsertOutcome, error)
	Save(
		ctx context.Context,
		identity domain.SourceIdentity,
		request domain.ShipmentRequest,
	) (ShipmentRequestSaveOutcome, error)
}

// ShipmentRequestSubmittedHandoffIntent 把一份刚进入`已提交`的委托交给适用下游。
// 意图由来源身份认领：同一来源身份至多建立一份委托（同键同摘要重放返原、不同摘要
// 冲突拒绝），因此同一身份无论交几次都是同一份（ADR-0043）。
type ShipmentRequestSubmittedHandoffIntent struct {
	Identity domain.SourceIdentity
	Request  domain.ShipmentRequest
}

// ShipmentRequestSubmittedHandoff 把「委托已提交」写入 Outbox
// （`OutboxShipmentRequestSubmittedHandoff`）。信封 ID 由来源身份（含租户）再加类型段
// 认领，入队由 outboxintent.EnqueueOnce 承担；重放重发同一份（ADR-0043）。它必须与
// 建单写入同一事务交出（简报「事务边界」的委托提交事务），任一步失败全部回滚。
type ShipmentRequestSubmittedHandoff interface {
	HandOffShipmentRequestSubmitted(ctx context.Context, intent ShipmentRequestSubmittedHandoffIntent) error
}

// ManualReviewCompletedHandoffIntent 把一次刚记下的复核完成交给适用下游（ADR-0086
// Decision 二）。携带完成后的聚合而不是逐字段抄写：信封要的成员清单、提交版本与完成
// 时刻都在聚合上，抄成平铺字段就得在两处约定哪一份是准的。
type ManualReviewCompletedHandoffIntent struct {
	Identity domain.SourceIdentity
	Request  domain.ShipmentRequest
}

// ManualReviewCompletedHandoff 把「复核已完成」写入 Outbox
// （`OutboxManualReviewCompletedHandoff`）。信封 ID 由来源身份加提交版本再加类型段认领：
// 同一提交版本至多一次`已记录`完成（领域对重复完成答`已有完成`，不再走到交接），重放
// 因此重发同一份（ADR-0043）。它必须与完成落库同一事务交出（ADR-0086：完成与信封一起
// 成立或一起消失），任一步失败全部回滚——完成落了库而信封没入队，停等复核的委托就再也
// 没有投递来续办。
type ManualReviewCompletedHandoff interface {
	HandOffManualReviewCompleted(ctx context.Context, intent ManualReviewCompletedHandoffIntent) error
}

// SubmissionVersionFormedHandoffIntent 把一份刚形成的新提交版本交给适用下游（ADR-0106
// Decision 三）。携带形成之后的聚合而不是逐字段抄写，理由同复核完成那份意图：信封要的成员
// 清单、新版本与形成时刻都在聚合的当前版本上。
type SubmissionVersionFormedHandoffIntent struct {
	Identity domain.SourceIdentity
	Request  domain.ShipmentRequest
}

// SubmissionVersionFormedHandoff 把「新提交版本已形成」写入 Outbox
// （`OutboxSubmissionVersionFormedHandoff`）。信封 ID 由来源身份加**新**提交版本再加类型段认领：
// 同一版本至多形成一次（领域对同一补充身份的重放答`已处理`，走不到交接），重放因此重发同一份
// （ADR-0043）。它必须与新版本落库同一事务交出（ADR-0106 Decision 三：翻转与信封同笔落地，
// 否则不许落地），任一步失败全部回滚——版本落了库而信封没入队，停等补充的委托就再也没有投递
// 来续办，等待态入账反而成了更安静的永久停滞。
type SubmissionVersionFormedHandoff interface {
	HandOffSubmissionVersionFormed(ctx context.Context, intent SubmissionVersionFormedHandoffIntent) error
}

// CurrentAcceptedParcelTargetView 按（租户+声明包裹）反查**当前已接受**委托目标。
//
// 它与 ShipmentRequestRepository 分开：建单与推进的调用方不该持有反查；收寄/交付
// 下一票只依赖本口，不必打开整份聚合仓储。查询只认当前投影列上的已接受行
// （ADR-0060），不扫 snapshot 里的 priorVersions。
//
// 零行 = found=false；恰一行 = 交回来源身份、委托号与当前提交版本号；多于一行 =
// ErrAmbiguousParcelTarget，不按时间或行序任选。
type CurrentAcceptedParcelTargetView interface {
	FindCurrentAcceptedByParcel(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.DeclaredParcelID,
	) (domain.CurrentAcceptedParcelTarget, bool, error)
}

// CurrentDeclaredParcelsView 按（租户+委托）取回该委托当前提交版本的声明包裹清单。
//
// 它与 CurrentAcceptedParcelTargetView 读的是同一投影列（ADR-0060），方向相反：那口
// 按包裹反查委托，本口按委托取成员。两者分立而不合成一个：按包裹反查的调用方手上
// 没有委托标识，按委托取成员的调用方也不需要反查——合成会让各自的适配器实现一个它
// 根本答不了的方法。
//
// 委托标识与租户两样都收，理由同 RecordedJudgmentReader：`shipment_request_id_unique`
// 是（租户 + 委托标识）而不是单列唯一，只凭委托标识定不到一份委托。
//
// 本口刻意不设状态门。反查那口只认`已接受`是因为多份委托可能声明同一包裹，得靠状态
// 消歧义；而（租户 + 委托标识）本身唯一，再加一道状态门只会让一份确实存在的委托读起来
// 像不存在，那条规则没有任何用例要求过。
//
// 零行 = found=false。清单不造默认也不发明成员；读得到的那一行必有至少一件成员，库上
// `shipment_request_declared_parcels_present` 镜像的正是领域那条门。
type CurrentDeclaredParcelsView interface {
	FindCurrentDeclaredParcels(
		ctx context.Context,
		tenant domain.TenantID,
		requestID domain.ShipmentRequestID,
	) ([]domain.DeclaredParcelID, bool, error)
}

// ProductionOwnershipAuthority 是试点准入控制，回答完整拟受理范围当前由谁承接。
// parcel-shipment 只消费该决定，绝不自行推导一个。
type ProductionOwnershipAuthority interface {
	DecideProductionOwnership(ctx context.Context, scope domain.AdmissionScope) (domain.ProductionOwnershipDecision, error)
}

// SubmissionRefusal 是提交编排在取得放行之前就答完的那几格拒绝：输入立不起最小委托身份、关联指名的原委托不可见、关联方向
// 不适用。它们与归属挡下一样是已答出的业务答案，重发同一请求时答原结果、不再判（ADR-0081 Consequences「被拒提交的来源保全
// 从此独立存活」），所以同样要留下。零值即「不是拒绝」。
type SubmissionRefusal uint8

const (
	SubmissionRefusalInvalid SubmissionRefusal = iota
	SubmissionRefusedInputNotAccepted
	SubmissionRefusedPriorRequestNotFound
	SubmissionRefusedLinkIneligible
)

func (refusal SubmissionRefusal) String() string {
	switch refusal {
	case SubmissionRefusedInputNotAccepted:
		return "INPUT_NOT_ACCEPTED"
	case SubmissionRefusedPriorRequestNotFound:
		return "PRIOR_REQUEST_NOT_FOUND"
	case SubmissionRefusedLinkIneligible:
		return "LINK_INELIGIBLE"
	default:
		return ""
	}
}

// SubmissionAnswer 是提交编排为一份来源身份答出的一次答案：要么一格拒绝，要么一次生产归属决定加上据它评估门禁的结论。它
// 承载 UC-PS-001「必须持久保留的业务记录」里那份生产归属结果；重发同一请求时，编排凭它分辨这份提交上一次走到了哪一步
// （ADR-0266）。
//
// 拒绝时 Decision 为零值。门禁放行与挡下由 BlockReasons 是否为空表达，ShipmentRequestID 只在放行时在场：据这次答案将要建的
// 那份委托。放行的答案先于建单记下；生产装配里两者在续办守卫的同一笔事务里，建单没落成，这次答案也一起不在，重发照「什么都
// 没留下」接着办。建成之后，重发按委托号找回建单所据的那一次。
type SubmissionAnswer struct {
	Refusal           SubmissionRefusal
	Decision          domain.ProductionOwnershipDecision
	BlockReasons      []domain.FutureSubmissionBlockReason
	ShipmentRequestID domain.ShipmentRequestID
}

// Refused 说这次答案是不是取得放行之前就答完的拒绝。
func (answer SubmissionAnswer) Refused() bool {
	return answer.Refusal != SubmissionRefusalInvalid
}

// Allowed 说这次答案的门禁是否放行。
func (answer SubmissionAnswer) Allowed() bool {
	return !answer.Refused() && len(answer.BlockReasons) == 0
}

// SubmissionAnswers 按完整来源身份追加并读回提交答出的答案。
//
// 只追加不改写：生产归属未决之后重发会重判，每一次判断都要留下（UC-PS-001「归属未决时保留缺口与续办记录」），后一次不覆盖
// 前一次——逐次留存的判断不是第二份归属记录，它们答的是同一份提交在不同时刻的同一个问题。读口分两个，因为重发要问的是两件
// 事：委托已在时问「建它所据的是哪一次」，委托不在时问「最近一次答成了什么」。
type SubmissionAnswers interface {
	RecordSubmissionAnswer(ctx context.Context, identity domain.SourceIdentity, answer SubmissionAnswer) error
	FindLatestSubmissionAnswer(ctx context.Context, identity domain.SourceIdentity) (SubmissionAnswer, bool, error)
	FindSubmissionAnswerForRequest(
		ctx context.Context,
		identity domain.SourceIdentity,
		request domain.ShipmentRequestID,
	) (SubmissionAnswer, bool, error)
}

// SubmissionContinuationGuard 让同一来源身份的「查上一次答案 → 判归属（或重投交接） → 记答案 → 建单」一次只走一路。
//
// 没有它，两路同时续办可能一路判本产品放行去建单、另一路恰逢登记册翻转判成他方去投递，同一范围便一边在本地建单、一边交给
// 他方。建单的唯一键只拦得住第二份委托，拦不住一次已经发出去的投递；所以要串行的是判断那一段，不只是落库那一步。
//
// fn 拿到的 context 带着守卫自己那一笔事务：记答案、建单与「委托已提交」信封并进这一笔，一起提交或一起消失。不让它们在守卫外
// 各开各的事务，是因为排队的几路各占着一条连接等锁，持锁那一路若还要另取连接落笔，连接池一满就互相等死。来源保全与重放观察
// 在守卫之前、各自独立提交，不在这一笔里（ADR-0081 两段边界的第一段）。
type SubmissionContinuationGuard interface {
	Exclusively(ctx context.Context, identity domain.SourceIdentity, fn func(context.Context) error) error
}

// ShipmentDocumentNumberIssueOutcome 是一次取委托单据号的答案（ADR-0355 决定三、七、八），封闭集合。
type ShipmentDocumentNumberIssueOutcome uint8

const (
	ShipmentDocumentNumberIssueOutcomeInvalid ShipmentDocumentNumberIssueOutcome = iota
	// ShipmentDocumentNumberAssigned：取到了号，随委托同一笔落库。
	ShipmentDocumentNumberAssigned
	// ShipmentDocumentNumberingTimeZoneNotConfigured：委托的开立方没有业务时区、租户也没登单据编号时区。委托照常建成、
	// 不带号，记下这个无号原因（决定七）。
	ShipmentDocumentNumberingTimeZoneNotConfigured
	// ShipmentDocumentNumberRuleCollision：编号规则渲染出的号连续撞上已用的号到了跳号上限（决定八）。这一次不建单：
	// 编排必须让建单那一笔事务回滚——取过的流水只有回滚才释放，提交了就全成空号。
	ShipmentDocumentNumberRuleCollision
	// ShipmentDocumentNumberTooLong：编号规则带了客户账户，而这个客户账户太长，渲染出的号超出长度上限。这一次不建单，
	// 事务同样必须回滚；别的客户账户照常出号，只有这一个要等规则册把格式改短。
	ShipmentDocumentNumberTooLong
)

// ShipmentDocumentNumberIssue 是取号的结果。Number 只在 ShipmentDocumentNumberAssigned 时在场。
type ShipmentDocumentNumberIssue struct {
	Outcome ShipmentDocumentNumberIssueOutcome
	Number  domain.ShipmentDocumentNumber
}

// ShipmentDocumentNumberIssuer 是委托取单据号的消费侧端口（ADR-0025；ADR-0355 决定四）：编号能力属平台编号组件，
// 本上下文只说要一个`SHIPMENT`的号，并交上委托所属的客户账户——规则里带了客户账户时，它进号、流水也按它分开数。
//
// 它只能在建单那一笔事务里调——取号与委托落库同一事务，回滚即释放号码（决定三）；事务外调用即失败，不得替调用方另开
// 事务。只在委托确定落库之后调：建单答了「已存在」而没落单、事务照常提交的那一路不取号，否则留下空号。
type ShipmentDocumentNumberIssuer interface {
	IssueShipmentDocumentNumber(ctx context.Context, tenant domain.TenantID, account domain.CustomerAccountID) (ShipmentDocumentNumberIssue, error)
}

// ShipmentDocumentNumberRecorder 把开立结果（号或无号原因）记在刚建成的委托上，与建单同一笔事务。它只写还没有结果的
// 那一行：号开立后不变、事后不补（决定三），所以不是一次可重复的保存，也不推进委托版本。
type ShipmentDocumentNumberRecorder interface {
	RecordShipmentDocumentNumbering(ctx context.Context, identity domain.SourceIdentity, request domain.ShipmentRequest) error
}

// ProductionHandoffDelivery 是向已判为当前权威的他方投递完整拟受理范围的那一次尝试。
//
// 它只携带范围与对方是谁，不携带治理侧的停写证据：那份证据回答的是「前任停笔了没有」，是本方
// 判归属用的，对方要确认的是「这一笔范围」——把它一起发出去，等于让对方拿本方的归属依据当交接
// 依据。尝试身份由本上下文派生（同一份决定对应同一次尝试），对方据它认领重放。
type ProductionHandoffDelivery struct {
	AttemptID       domain.HandoffAttemptID
	Scope           domain.AdmissionScope
	TargetAuthority domain.ProductionAuthorityReference
}

// ProductionHandoffObservation 是他方对一次投递的应答在本上下文的落点，取值照 domain.HandoffObservation
// 的封闭集合，证据格随取值该有还是不该有由 AssessSafeHandoff 校验，本口不预判。
//
// `通道未配置`是其中一格（ADR-0128 决定三，与 ADR-0055 那族同形）：通往他方权威的协议、身份与
// 交接证据是 `PAR-GOV-05..07` 的实例半边，没有租户就没有通道；未配置的适配器如实答这一格、不带
// 任何引用，编排据以落「生产归属未决」并给出续办引用，不冒充成功。它不充作`查询不可用`——那一格的
// 证据形要求对方已经给过确认引用，而未配置时根本没投递。
//
// 依赖调不通仍作为错误返回，不折成`超时`或`失败`：那两格说的是对方的交接答复，本方通道自己坏了
// （对方应答译不进词表、本方调用失败）是另一件事，恢复动作不同（ADR-0029）。
type ProductionHandoffObservation struct {
	Observation          domain.HandoffObservation
	ConfirmedScopeDigest domain.AdmissionScopeDigest
	ConfirmationRef      domain.HandoffConfirmationReference
	QueryRef             domain.HandoffQueryReference
	EffectiveAt          time.Time
}

// OtherProductionAuthorityChannel 是面向他方生产权威的出向端口：投递范围、取回确认或查询结果。
//
// 它与 ProductionOwnershipAuthority 分开（ADR-0128 决定一）：那一口读治理登记册答「归谁」，这一口
// 对着那个「谁」交范围——两种证据、两个对方，合成一个端口会让治理读口的适配器被迫实现一个它根本
// 答不了的方法。它只在归属决定已判为`其他权威`之后被调用（决定二「接管记录在前」）：投递是对外动作、
// 不可撤，只在归属已定时做。
type OtherProductionAuthorityChannel interface {
	DeliverAdmissionScope(ctx context.Context, delivery ProductionHandoffDelivery) (ProductionHandoffObservation, error)
}

// SubmissionIdentityFactory 签发 parcel-shipment 自己拥有的内部身份。刻意不从调用方
// 接收：客户参考号不得变成内部标识。
//
// 委托号不在本口签，由接单入口每次现签（`CustomerSubmissionIntake.mintInternalIdentities`）。重发续办的收敛依赖这一点：
// 每一路续办记下的放行答案带着自己那一路的委托号，委托已在时按委托号找回建它所据的那一次答案；接单入口若对同一请求复用
// 一个号，两路的答案就分不开。
type SubmissionIdentityFactory interface {
	NextSubmissionVersionID(ctx context.Context) (domain.SubmissionVersionID, error)
	NextAcceptanceDecisionTaskID(ctx context.Context) (domain.AcceptanceDecisionTaskID, error)
}

// AcceptanceDecisionIdentity 与 SubmissionIdentityFactory 分开：建单期签发的身份与决定期
// 签发的身份由不同用例触发，合并会让形成决定的编排依赖它根本不签发的那两个身份。
type AcceptanceDecisionIdentity interface {
	NextAcceptanceDecisionID(ctx context.Context) (domain.AcceptanceDecisionID, error)
}

// RecordedJudgments 是接受判断任务上已经采用的全部权威判断。财务控制用零值表示尚未形成，
// 而不是配一个布尔：翻译函数据零值形成`无法判定`，因此「没有控制」无法被悄悄读成通过。
//
// AdoptedCommercialResolution 是这些判断形成时所采用的那次商业解析。它必须留住，否则提交
// 决定前无从做 `UC-PC-002` 步骤 8 的重解——拿决定时刻的新解析自比永远相容，`AT-PC-026` 的
// 提交前失效就永远抓不到，而判断是在旧依据的时点策略下形成的。零值表示还没有任何一轮采用
// 过依据。
type RecordedJudgments struct {
	Reachability                []domain.ReachabilityJudgment
	FinancialControl            domain.FinancialControlResult
	AdoptedCommercialResolution domain.CommercialResolutionID
	// ReachabilityStaleResolution 表示本版里有成员的可达性判断是在别的解析下形成的，当前采用的解析下还没有该成员的一份。
	// 决定不能拿另一份解析的判断配这一份依据。
	ReachabilityStaleResolution bool
}

// RecordedJudgmentReader 取回接受判断任务上已记录的判断，供形成决定那一步装配校验结果。
//
// 租户与委托标识两样都收，不是冗余：委托标识的唯一性本身就按租户圈定——`shipment_request`
// 上的 `shipment_request_id_unique` 是（租户 + 委托标识）而不是单列唯一，所以两个租户各有
// 一份同号委托不违反任何约束。只凭委托标识定不到一份委托，跨租户同号的两份就会读到彼此的
// 判断。按 ADR-0003 租户是最高数据隔离边界，跨越它必须在签名上看得见。
//
// 提交版本同样在签名上：可达性与财务控制只交回**这一版**的判断（ADR-0045 Consequences 预告的
// 版本维）。旧版本的判断是对旧内容作出的，受控补充正因内容变了才形成新版本——读跨版本最新会让
// 新版本尚未重判时拿旧版的`可达`去接受，不读版本会让同时点的新判断被旧判断压住；两个方向都是
// 把一版的判断用在另一版上。采用解析不分版本：每轮重解、后写覆盖，读回的恒是本轮那次。
type RecordedJudgmentReader interface {
	LoadRecordedJudgments(
		ctx context.Context,
		tenant domain.TenantID,
		requestID domain.ShipmentRequestID,
		version domain.SubmissionVersionID,
	) (RecordedJudgments, error)
}

type Clock interface {
	Now() time.Time
}

// IntakeEligibilityOutcome 是收寄阶段资格判断的封闭三值（UC-PS-003 资格核对第 5 条）。
// `不适用`单独一格：服务形态不承担网络责任与资格没过是两回事，用不适用代替资格失败被
// 用例明禁。
type IntakeEligibilityOutcome uint8

const (
	IntakeEligibilityOutcomeInvalid IntakeEligibilityOutcome = iota
	IntakeEligibilityEstablished
	IntakeEligibilityNotEstablished
	IntakeServiceNotApplicable
)

func (outcome IntakeEligibilityOutcome) String() string {
	switch outcome {
	case IntakeEligibilityEstablished:
		return "ESTABLISHED"
	case IntakeEligibilityNotEstablished:
		return "NOT_ESTABLISHED"
	case IntakeServiceNotApplicable:
		return "NOT_APPLICABLE"
	default:
		return ""
	}
}

// IntakeEligibility 是资格答复：非`成立`必带依据——没有依据的不适用与来源缺失分不开，
// 没有依据的不成立说不出缺哪条硬资格。
type IntakeEligibility struct {
	Outcome IntakeEligibilityOutcome
	Basis   domain.CheckReason
}

// IntakeEligibilityView 按接受时固定的产品与合同规则判断收寄阶段资格（PAR-COM-16）。
// 第二个返回值为 false 即「资格目录未配置」——保持未决，不默认通过（`AT-PS-047`）；
// 依赖调不通作为错误返回。
type IntakeEligibilityView interface {
	JudgeIntakeEligibility(
		ctx context.Context,
		identity domain.SourceIdentity,
		shipmentRequestID domain.ShipmentRequestID,
		source domain.IntakeSource,
	) (IntakeEligibility, bool, error)
}

// IntakeQualificationProof 是硬资格取证窄口的封闭两值（ADR-0063）。依赖不可用走
// error，不并进未证明，也不折成资格目录未配置——恢复动作不同（ADR-0029）。
type IntakeQualificationProof uint8

const (
	IntakeQualificationProofInvalid IntakeQualificationProof = iota
	IntakeQualificationProven
	IntakeQualificationUnproven
)

func (proof IntakeQualificationProof) String() string {
	switch proof {
	case IntakeQualificationProven:
		return "PROVEN"
	case IntakeQualificationUnproven:
		return "UNPROVEN"
	default:
		return ""
	}
}

// IntakeQualificationEvidenceView 问一条已声明的硬资格在收寄业务时点是否已证明。
// 端口是消费方的话语：身份、来源（含包裹）、引用、时点。未知前缀必须答未证明，
// 不得已证明。正式关务判断不在本口形成。
type IntakeQualificationEvidenceView interface {
	ProveIntakeQualification(
		ctx context.Context,
		identity domain.SourceIdentity,
		source domain.IntakeSource,
		rule domain.QualificationRuleReference,
		asOf time.Time,
	) (IntakeQualificationProof, error)
}

// IntakeAdoptionKey 是采用结果的幂等键：「同一包裹、同一来源类型和同一来源结果版本
// 只能形成一个有效网络收寄采用结果」——三维加租户隔离，全在键上。
type IntakeAdoptionKey struct {
	TenantID domain.TenantID
	Parcel   domain.DeclaredParcelID
	Kind     domain.IntakeSourceKind
	Version  domain.SourceResultVersion
}

// IntakeAdoptionRecord 是一次采用判断越过提交边界后留下的东西：采用（带收寄与承诺）或
// 不采用（带原因）二居其一。ContentDigest 是同一采用身份的内容比对锚——同键异内容是
// 来源冲突，不是重放。
//
// 客户与委托维度随记录带出：审计要求采用结果关联到接受决定与委托，下游（路由复核）的
// 触发键也要这两维——只有幂等键上的包裹身份，触发挂不回明确委托。
//
// SupersedesVersion 只在「同来源更正形成的新采用判断版本」上给出（ADR-0117 决定二）：它
// 指回本记录取代的那一版同种类来源，采用行由此成一条链——根（缺席）是先合法形成的责任
// 起点，此后每一版更正回指前一版；「当前责任起点」是链尾，按回指派生，不存列。带它的
// 记录其承诺必带前版与原因（RestateOnCorrectedIntake 的产物），不带它的承诺必是首版。
type IntakeAdoptionRecord struct {
	Key               IntakeAdoptionKey
	CustomerAccountID domain.CustomerAccountID
	ShipmentRequestID domain.ShipmentRequestID
	ContentDigest     string
	Adopted           bool
	Intake            domain.EffectiveNetworkIntake
	Commitment        domain.FormalCommitment
	SupersedesVersion domain.SourceResultVersion
	RefusalBasis      domain.CheckReason
	AdoptedAt         time.Time
}

// Supersedes 只在更正形成的采用记录上给出：被取代的那一版来源版本。
func (record IntakeAdoptionRecord) Supersedes() (domain.SourceResultVersion, bool) {
	return record.SupersedesVersion, record.SupersedesVersion.String() != ""
}

// IntakeAdoptionSaveOutcome 与其余判断库同一套写入代数（ADR-0031）。
type IntakeAdoptionSaveOutcome uint8

const (
	IntakeAdoptionSaveOutcomeInvalid IntakeAdoptionSaveOutcome = iota
	IntakeAdoptionSaved
	IntakeAdoptionAlreadyRecorded
)

// IntakeAdoptionStore 按幂等键找回并保存采用结果；FindResponsibilityStart 按包裹找回
// 责任起点**当前所在的那一版**——采用链的链尾（没有任何行回指它的那一行 adopted）。
// 链只有一个根（「客户送站与场外揽收都指向同一包裹时不能形成两个责任起点，先合法形成者
// 保留」，`AT-PS-049`），同来源更正在根之后逐版回指（`AT-PS-050`，ADR-0117 决定二）；
// 采用编排拿链尾核对更正关系、写拒绝依据。
type IntakeAdoptionStore interface {
	FindByKey(ctx context.Context, key IntakeAdoptionKey) (IntakeAdoptionRecord, bool, error)
	FindResponsibilityStart(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.DeclaredParcelID,
	) (IntakeAdoptionRecord, bool, error)
	Save(ctx context.Context, record IntakeAdoptionRecord) (IntakeAdoptionSaveOutcome, error)
}

// CommitmentIdentityFactory 签发正式承诺版本标识。与其余身份工厂分开的理由同
// AcceptanceDecisionIdentity：不同用例触发的签发合并会造出用不上的依赖。
type CommitmentIdentityFactory interface {
	NextCommitmentVersionID(ctx context.Context) (domain.CommitmentVersionID, error)
}

// ParcelCancellationView 按包裹读回有效的取消决定：已成立、且没有被取消先后冲突的解开决定认定依据不成立（ADR-0295）。
// 被认定不成立的取消记录原样保留，只是这里不交出它，取消编排、收寄采用、终局采用、面单渠道终局判断与委托完成派生
// 因此一处排除、各处一致。采用编排用它核对取消边界：取消早于收寄发生即不采用，收寄发生早于取消决定即顺序冲突
// 保持未决——按业务时间裁决，不按消息到达顺序。
type ParcelCancellationView interface {
	FindCancellation(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.DeclaredParcelID,
	) (domain.ParcelCancellation, bool, error)
}

// CancellationAuthorityJudgment 是取消授权规则的答复：允许、或不允许带依据。
type CancellationAuthorityJudgment struct {
	Granted bool
	Basis   domain.CheckReason
}

// CancellationAuthorityView 按请求方与目标包裹判断取消授权（PAR-COM-17 实例缝）。
// 第二个返回值为 false 即「授权目录未配置」——保持未决，不写默认授权（红线）；
// 依赖调不通作为错误返回。
type CancellationAuthorityView interface {
	JudgeCancellationAuthority(
		ctx context.Context,
		identity domain.SourceIdentity,
		requester domain.CancellationRequesterReference,
		parcel domain.DeclaredParcelID,
	) (CancellationAuthorityJudgment, bool, error)
}

// CancellationRequestKey 是取消请求的幂等键：同一请求身份返回原逐包裹结果。
type CancellationRequestKey struct {
	TenantID   domain.TenantID
	RequestKey domain.SourceRequestKey
	Parcel     domain.DeclaredParcelID
}

// CancellationRecordKind 是一次取消请求越过提交边界的三种走向：取消成立、边界后转
// 待处置（收寄已先行成立，明确不能回退取消）、规则明确拒绝。
type CancellationRecordKind uint8

const (
	CancellationRecordKindInvalid CancellationRecordKind = iota
	RecordParcelCancelled
	RecordDispositionPending
	RecordCancellationRefused
)

func (kind CancellationRecordKind) String() string {
	switch kind {
	case RecordParcelCancelled:
		return "PARCEL_CANCELLED"
	case RecordDispositionPending:
		return "DISPOSITION_PENDING"
	case RecordCancellationRefused:
		return "CANCELLATION_REFUSED"
	default:
		return ""
	}
}

// CancellationRecord 是一次取消判断留下的东西。`待处置`记录携带越过的收寄引用，以及请求方、授权依据、原因和请求的业务时间——
// 处置决定属后续独立判断（PostIntakeDispositions），这里登记「取消不能回退、在等明确处置」，并把决定人要回应的那次请求保全下来。
// 请求方这四件在先于保全落下的待处置记录上为空。
type CancellationRecord struct {
	Key           CancellationRequestKey
	ContentDigest string
	Kind          CancellationRecordKind
	Cancellation  domain.ParcelCancellation
	IntakeVersion domain.SourceResultVersion
	RefusalBasis  domain.CheckReason
	// StopRequest 只在待处置记录上带。
	StopRequest StopRequest
	DecidedAt   time.Time
}

// StopRequest 是越界后被拒回退的那次取消请求本身：谁、凭哪条授权、为什么、在什么业务时间。
type StopRequest struct {
	Requester   domain.CancellationRequesterReference
	Authority   domain.CancellationAuthorityReference
	Reason      domain.CancellationReasonReference
	RequestedAt time.Time
}

type CancellationSaveOutcome uint8

const (
	CancellationSaveOutcomeInvalid CancellationSaveOutcome = iota
	CancellationSaved
	CancellationAlreadyRecorded
)

// ParcelCancellationStore 按请求键找回并保存取消判断（写入代数同 ADR-0031）。
// 采用编排的 ParcelCancellationView 读的就是这里成立的取消决定。
type ParcelCancellationStore interface {
	FindByKey(ctx context.Context, key CancellationRequestKey) (CancellationRecord, bool, error)
	Save(ctx context.Context, record CancellationRecord) (CancellationSaveOutcome, error)
}

// ParcelCancellationHandoffIntent 把已提交的取消决定交给适用下游（路由释放、财务控制
// 释放等各自独立承接）。意图由请求键认领，重放重发同一份（ADR-0043）。
type ParcelCancellationHandoffIntent struct {
	Record CancellationRecord
}

// ParcelCancellationHandoff 把已提交的取消决定写入 Outbox
// （`OutboxParcelCancellationHandoff`）。信封 ID 由取消键（含租户）认领，入队由
// outboxintent.EnqueueOnce 承担；重放重发同一份（ADR-0043）。
type ParcelCancellationHandoff interface {
	HandOffParcelCancellation(ctx context.Context, intent ParcelCancellationHandoffIntent) error
}

// FinalRuleJudgment 是合同终局规则对一份责任结果的答复：满足时带终局类型与规则版本，
// 不满足时带缺口依据。类型由规则给出——网络服务不统一规定跨产品终局集合。
type FinalRuleJudgment struct {
	Satisfied   bool
	Kind        domain.FinalKindReference
	RuleVersion domain.FinalRuleVersionReference
	Basis       domain.CheckReason
}

// FinalRuleView 按接受时固定的产品与合同解析终局规则（PAR-COM-17 实例缝）。第二个
// 返回值为 false 即「终局规则未配置」——保持未决，不默认「有效交付即所有产品终局」
// （红线）；依赖调不通作为错误返回。
type FinalRuleView interface {
	JudgeFinalOutcome(
		ctx context.Context,
		identity domain.SourceIdentity,
		outcome domain.ResponsibilityOutcome,
	) (FinalRuleJudgment, bool, error)
}

// FinalAdoptionKey 是终局采用判断的幂等键：「同一包裹、来源身份和来源版本只能形成
// 一个终局采用判断」。
type FinalAdoptionKey struct {
	TenantID domain.TenantID
	Parcel   domain.DeclaredParcelID
	Kind     domain.ResponsibilityOutcomeKind
	Version  domain.ResponsibilityOutcomeVersion
}

// FinalOutcomeRecord 是一次终局采用判断留下的东西：终局（首派生或重派生）或不采用
// 二居其一。
//
// CancellationReplay 只在依据一份取消的不采用记录上带：它是该来源的回放原料，与这一行同笔落地——取消被认定不成立之后，续办凭它把被挡住的
// 来源重新交给终局采用（CancellationRefusedFinalVoider 作废这一行，回放让来源重新进入规则判断）。
type FinalOutcomeRecord struct {
	Key                FinalAdoptionKey
	ContentDigest      string
	Finalized          bool
	Final              domain.ParcelFinalOutcome
	RefusalBasis       domain.CheckReason
	AdoptedAt          time.Time
	CancellationReplay *CancellationBlockedReplay
}

type FinalOutcomeSaveOutcome uint8

const (
	FinalOutcomeSaveOutcomeInvalid FinalOutcomeSaveOutcome = iota
	FinalOutcomeSaved
	FinalOutcomeAlreadyRecorded
)

// FinalOutcomeStore 按幂等键找回并保存终局采用判断；FindCurrentFinal 按包裹找回当前
// 有效终局（重派生的锚与委托完成派生的读口）。
type FinalOutcomeStore interface {
	FindByKey(ctx context.Context, key FinalAdoptionKey) (FinalOutcomeRecord, bool, error)
	FindCurrentFinal(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.DeclaredParcelID,
	) (FinalOutcomeRecord, bool, error)
	Save(ctx context.Context, record FinalOutcomeRecord) (FinalOutcomeSaveOutcome, error)
}

// FinalOutcomeByVersionView 是终局采用账按终局版本的读半边，已翻下当前位的历史版照样读得回。
// 重派生的终局只以终局版本（ParcelFinalOutcome.PriorVersion）指回前一代，而前一代的采用键
// ——尤其它的责任结果版本——只在那一行上；消费方要把这层前后关系译成自己的语言（追踪投影
// 的来源事实替代关系就是这样），只能按终局版本找回那一行。不采用记录没有终局版本，永远不
// 从这里出来。
//
// 包裹进参数而不只给版本：前后两代必在同一包裹（Rederive 不换包裹），带上包裹，读口就不必
// 依赖签发器铸号的全局唯一。
type FinalOutcomeByVersionView interface {
	FindByFinalVersion(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.DeclaredParcelID,
		version domain.FinalOutcomeVersionID,
	) (FinalOutcomeRecord, bool, error)
}

// FinalIdentityFactory 签发终局判断版本标识。
type FinalIdentityFactory interface {
	NextFinalOutcomeVersionID(ctx context.Context) (domain.FinalOutcomeVersionID, error)
}

// FinalOutcomeHandoffIntent 把已提交的终局判断交给适用下游（追踪、异常、结算消费稳定
// 引用，不回写终局）。意图由采用键认领，重放重发同一份（ADR-0043）。
type FinalOutcomeHandoffIntent struct {
	Record FinalOutcomeRecord
}

// FinalOutcomeHandoff 把已提交的终局判断写入 Outbox（`OutboxFinalOutcomeHandoff`）。
// 信封 ID 由采用键（含租户）加该包裹的作废代次（成立过的「取消依据不成立」决定个数，没有则不入 ID）再加类型段认领，
// 入队由 outboxintent.EnqueueOnce 承担；同一代次内重放重发同一份（ADR-0043、ADR-0295 决定六）。实现在调用方事务里读代次，
// 调用方持包裹取消边界锁，所以代次与同笔能读到的不采用行互相一致。
type FinalOutcomeHandoff interface {
	HandOffFinalOutcome(ctx context.Context, intent FinalOutcomeHandoffIntent) error
}

// LabelTransactionBeat 是面单交易写侧会触发包裹终局判断的两拍（ADR-0134 决定四）：记录渠道
// 结果让定案由假变真；追加后续动作（作废 / 替代）改变关闭路径「已有成功结果均已成功作废」那一格
// 的输入。两拍都触发，消费者不据它分支——分支就是第二套关闭路径口径；它进意图只为追溯。
type LabelTransactionBeat uint8

const (
	LabelTransactionBeatInvalid LabelTransactionBeat = iota
	LabelTransactionResultRecorded
	LabelTransactionFollowUpAppended
)

func (beat LabelTransactionBeat) String() string {
	switch beat {
	case LabelTransactionResultRecorded:
		return "RESULT_RECORDED"
	case LabelTransactionFollowUpAppended:
		return "FOLLOW_UP_APPENDED"
	default:
		return ""
	}
}

// LabelTransactionJudgmentIntent 是「这件包裹值得判一次终局」的指针（ADR-0134 决定一），不是
// 事实副本：判断的输入是此刻该包裹的全部相关交易与登记册，消费者不按它读回交易。**一封一包裹**
// ——覆盖包裹建立即固定（ADR-0084 决定二），写入方在 `Save` 成功后逐件交出，让每件包裹各自成一次
// 消费、反查不中那一件不拖累其余。Revision 取 `Save` 成功那一代（仓储按预期版本加一写回）：
// 它进事件 ID，让定案那一拍与作废那一拍各自入队，少了它两封算出同一个字符串、第二封静默不入队。
// OccurredAt 是这一拍的业务时间（渠道形成结果 / 作废发生的时间），随命令进来，不在这里铸。
type LabelTransactionJudgmentIntent struct {
	Tenant        domain.TenantID
	TransactionID domain.LabelTransactionID
	Parcel        domain.DeclaredParcelID
	Revision      int64
	Beat          LabelTransactionBeat
	OccurredAt    time.Time
}

// LabelTransactionJudgmentHandoff 把判断意图写入 Outbox（`OutboxLabelTransactionJudgmentHandoff`），
// 与写入方的 `Save` 同一事务——两者都从 ctx 取同一个事务执行器，事务由组合根的事务壳开（ADR-0134
// 决定三）。它不是渠道调用：面单交易编排「不发起任何渠道调用」那句仍真，它只在写后留一道缝。
type LabelTransactionJudgmentHandoff interface {
	HandOffLabelTransactionJudgment(ctx context.Context, intent LabelTransactionJudgmentIntent) error
}

// NetworkIntakeHandoffIntent 把一份已提交的采用结果交给适用下游（network-routing 的
// 复核触发正是它的消费者）。意图由采用键认领：同一结果无论交几次都是同一份（ADR-0043）。
//
// Geo 是采用所对那一版提交的地理解析投影。复核要的关务适用性按寄件、收件两端国家答，地址又只随判断请求
// 携带、路由侧不回读（ADR-0075 决定一），所以复核触发与接受交接一样把它带上；不带，复核就只能答两端未知。
// 它不进采用记录，也不进采用键：地址归委托，采用只引用那一版。
type NetworkIntakeHandoffIntent struct {
	Record IntakeAdoptionRecord
	Geo    domain.CarriedGeoProjection
}

// NetworkIntakeHandoff 把已提交的采用结果写入 Outbox（`OutboxNetworkIntakeHandoff`）。
// 信封 ID 由采用键（含租户）再加类型段认领，入队由 outboxintent.EnqueueOnce 承担；
// 重放重发同一份（ADR-0043）。
type NetworkIntakeHandoff interface {
	HandOffNetworkIntake(ctx context.Context, intent NetworkIntakeHandoffIntent) error
}

// CommercialBasisQuery 是 parcel-shipment 请 party-commercial 据以解析的范围。它只
// 携带引用：本上下文说明需要哪种依据，绝不指定应当选中哪个商业版本；产品身份不是版本。
//
// 选商业版本的时刻取 SubmissionVersion 那一版的来源发生时间，发生时间为零停在未配置。接受判断、接受前财务控制（判断与施加
// 作用域）及形成决定前的重解问的都是这一份查询，因此固定同一次解析。
type CommercialBasisQuery struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
}

// CommercialBasisResolution 是 parcel-shipment 视角下的一次商业解析结果。
//
// 它不只交回快照。`UC-PC-002` 的消费者端口契约明写「必须返回结构化的唯一成功、无适用依据、
// 适用冲突、解析未决……不能只返回对象或通用错误」，原因就在这里：`无适用依据`要由本上下文
// 形成拒绝，`解析未决`只能保持未决，而两者都表现为「没有快照」，光看快照分不出来。
//
// Reason 是 party-commercial 给的稳定原因引用，本上下文原样记到校验结果上，不重新解释。
type CommercialBasisResolution struct {
	Snapshot      domain.CommercialBasisSnapshot
	Applicability domain.CommercialApplicability
	Reason        domain.CheckReason
	// ProductOutsideContract 只随`不适用`为真：这一户有合同，合同写明的可用产品里没有委托要的那个。它与「没有合同」要办的事
	// 不同，所以由适配器译成一格，不让编排去认提供方的原因串。
	ProductOutsideContract bool
}

// JudgmentAsOfQuery 请 party-commercial 为某一类判断校验并回显一个时点值。
//
// 它只回指第一阶段的解析标识，不回传第一阶段的结果对象：跨上下文多步协议的中间状态由提供方
// 按标识保留（ADR-0027）。
//
// 它刻意不带时点值。`UC-PC-002` 步骤 6 要消费方形成值，而 ADR-0025 把「消费方」定为适配器：
// 值按声明的语义在适配器里形成，编排给不出它——编排手上只有本地时钟，拿它顶就是用例明禁的
// 「用一个全局时间代替」。没有租户时适配器形不出值，交回`未配置`，那正是首发要停下的地方。
type JudgmentAsOfQuery struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	Resolution        domain.CommercialResolutionID
	Declared          domain.DeclaredAsOf
}

// JudgmentAsOfOutcome 是 party-commercial 第二阶段答复在本上下文的落点。
//
// 五种未成形分开而不压成一个「不可用」：`未配置`等租户把 `PAR-COM-14` 登记上，`未决`等依赖
// 恢复，`值被拒`要本方改这次请求，`依据未解析`要回第一阶段重解，`输入未受理`说的是提供方在
// 任何查询发生之前就短路拒绝了——身份或解析标识立不起来——五者里只有一种靠重试能解决。压平
// 之后调用方只能靠猜，而 ADR-0025 要求提供方封闭集合里每个取值都有明确落点。
//
// `输入未受理`**不**再指「本方指名了一份不属于自己的解析」。越权那一支按 ADR-0029 改落
// `依据未解析`：它与「查无此解析」的恢复动作相同（都得回第一阶段重解），而让两者可区分等于
// 回答一个调用方无权知道的问题——标识存不存在。取值本身保留，短路支仍是它的来源。
type JudgmentAsOfOutcome uint8

const (
	JudgmentAsOfOutcomeInvalid JudgmentAsOfOutcome = iota
	JudgmentAsOfFormed
	JudgmentAsOfBasisNotResolved
	JudgmentAsOfNotConfigured
	JudgmentAsOfPending
	JudgmentAsOfValueRejected
	JudgmentAsOfInputNotAccepted
)

func (outcome JudgmentAsOfOutcome) String() string {
	switch outcome {
	case JudgmentAsOfFormed:
		return "FORMED"
	case JudgmentAsOfBasisNotResolved:
		return "BASIS_NOT_RESOLVED"
	case JudgmentAsOfNotConfigured:
		return "NOT_CONFIGURED"
	case JudgmentAsOfPending:
		return "PENDING"
	case JudgmentAsOfValueRejected:
		return "VALUE_REJECTED"
	case JudgmentAsOfInputNotAccepted:
		return "INPUT_NOT_ACCEPTED"
	default:
		return ""
	}
}

// JudgmentAsOfFormation 只在`已形成`时携带时点。其余取值一律不带：交回一个零值时点，调用方
// 会拿一个没人授权过的时刻去推进权威判断。
//
// 不写「其余几种」：那个数字每加一个未成形取值就过期一次，而它过期时没有任何东西会变红。
// 上一次它就是这么错的——`输入未受理`加进来之后这里仍写着四种。
type JudgmentAsOfFormation struct {
	Outcome JudgmentAsOfOutcome
	AsOf    domain.JudgmentAsOf
}

// CommercialRevalidationQuery 请 party-commercial 在本方提交决定前按原查询重解一次。
//
// 与第二阶段同样只回指解析标识：让调用方另给一份解析键，一次「校验」就能拿另一个范围的视图
// 去证明这份解析仍然成立（ADR-0027）。
type CommercialRevalidationQuery struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	Resolution        domain.CommercialResolutionID
}

// CommercialRevalidationOutcome 是第三阶段独有的结果代数。
//
// `已失效`必须与`解析未决`分开，不能一起落进 CommercialApplicability 的`无法判定`。两者要
// 采取的动作相反：未决是等权威恢复，本方重试同一次重校验就行；`已失效`重试一万次也还是失效，
// `UC-PC-002` 要的是**重新解析**——回第一阶段拿当前有效的那一份。混成一格，一份被新修订
// 推翻的依据会拿着同一个失效标识把第三阶段重试到底。
//
// 后两个取值属**取回那一步**的拒绝，与前两个「取回成功之后作出的判断」分属不同步骤。
// ADR-0029 只管取回失败那一步，`已失效`不在它管辖内——因此不能援引它把`依据未解析`并进
// `已失效`：那不是应用它的合并规则，是把它扩到它明确划出去的地方。`UC-PC-002` 的结果表也
// 把两者列为两行，交接一节更把它们并列为消费者端口必须分别返回的结构化结果。
//
// 两个一起补而不是先补一个：ADR-0029 要求消费侧同轮改完，只补一个会让中间态既不全函数也
// 不隐蔽。**补落点**本身不需要新记录——ADR-0027 已把「端口结果代数缺口」判为 ADR-0025「翻译
// 必须是全函数」下的端口契约缺陷，改 ports 即可；而`依据未解析`**落成什么形状**（自占一格
// 还是并进`已失效`）是另一问，由 ADR-0033 裁定，权威口径以它为准，此处只作就近说明。
//
// **`依据未解析`刻意不可再分。** 提供方已经把「该标识从未签发」与「它属于另一个客户账户」
// 合并进这一格，为的是不让一串标识挨个问就能枚举同租户下别人的解析。在消费侧拆回两格，就是
// 把刚拆掉的预言机在这边重建一遍——ADR-0029 点名警告过这条下场。
type CommercialRevalidationOutcome uint8

const (
	CommercialRevalidationOutcomeInvalid CommercialRevalidationOutcome = iota
	CommercialBasisStillValid
	CommercialBasisSuperseded
	CommercialRevalidationUndetermined
	CommercialRevalidationBasisNotResolved
	CommercialRevalidationInputNotAccepted
)

func (outcome CommercialRevalidationOutcome) String() string {
	switch outcome {
	case CommercialBasisStillValid:
		return "STILL_VALID"
	case CommercialBasisSuperseded:
		return "SUPERSEDED"
	case CommercialRevalidationUndetermined:
		return "UNDETERMINED"
	case CommercialRevalidationBasisNotResolved:
		return "BASIS_NOT_RESOLVED"
	case CommercialRevalidationInputNotAccepted:
		return "INPUT_NOT_ACCEPTED"
	default:
		return ""
	}
}

// CommercialRevalidation 只在`仍然成立`时携带解析。`已失效`不带：交回一份，调用方会以为
// 可以继续用它，而用例明写「不能继续使用或覆盖原历史」。
type CommercialRevalidation struct {
	Outcome    CommercialRevalidationOutcome
	Resolution CommercialBasisResolution
	Reason     domain.CheckReason
}

// ReachabilityRevalidationQuery 请 network-routing 在本方提交决定前核对一次可达性判断
// 是否仍基于当前网络视图（`AT-PS-037` 提交前窗口）。它携带原判断形成时的标识组成——
// 提供方按请求关联持有中间状态（ADR-0027），适配器据这些标识重建同一个关联，本上下文
// 不持有提供方的关联或视图修订。
type ReachabilityRevalidationQuery struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	DeclaredParcelID  domain.DeclaredParcelID
	AsOf              domain.JudgmentAsOf
	// JudgmentID 是形成那次判断时记下的关联。解析标识在关联里、不在判断键里，重校要回指
	// 这一份，不能按不含解析的派生另查一次。零值沿用派生，给还没带上解析的旧判断。
	JudgmentID domain.ReachabilityJudgmentID
}

// ReachabilityRevalidationOutcome 是可达性重校在本上下文的封闭落点。
//
// `已换代`与`无法判定`分开：前者重试一万次也还是换代了，要重新请求判断（ReachabilityRequest.Supersedes）；后者等
// 权威恢复重试同一次重校即可。`判断未找回`说的是提供方找不到本方回指的那次判断——恢复
// 动作同样是重新请求判断，但可观测性上它是关联丢失而不是正常换代，压成一格运维会把丢失
// 当成日常。
type ReachabilityRevalidationOutcome uint8

const (
	ReachabilityRevalidationOutcomeInvalid ReachabilityRevalidationOutcome = iota
	ReachabilityJudgmentStillCurrent
	ReachabilityJudgmentSuperseded
	ReachabilityRevalidationJudgmentNotFound
	ReachabilityRevalidationUndetermined
	ReachabilityRevalidationInputNotAccepted
)

func (outcome ReachabilityRevalidationOutcome) String() string {
	switch outcome {
	case ReachabilityJudgmentStillCurrent:
		return "STILL_CURRENT"
	case ReachabilityJudgmentSuperseded:
		return "SUPERSEDED"
	case ReachabilityRevalidationJudgmentNotFound:
		return "JUDGMENT_NOT_FOUND"
	case ReachabilityRevalidationUndetermined:
		return "UNDETERMINED"
	case ReachabilityRevalidationInputNotAccepted:
		return "INPUT_NOT_ACCEPTED"
	default:
		return ""
	}
}

// ReachabilityRevalidation 不在任何取值下携带新判断：重校只回答「失效没失效」，重判是
// 本方另行发起的新判断（提供方 CONTEXT 的分工句），混在一起会让一次「核对」悄悄换掉
// 判断本体。
type ReachabilityRevalidation struct {
	Outcome ReachabilityRevalidationOutcome
	Reason  domain.CheckReason
}

// ReachabilityRevalidator 与 CommercialBasisResolver 的第三阶段同属提交前重校窗口，分成
// 两个端口：两类判断由不同权威拥有，合成一个会让某一方的适配器实现它根本答不了的方法。
type ReachabilityRevalidator interface {
	RevalidateReachabilityJudgment(ctx context.Context, query ReachabilityRevalidationQuery) (ReachabilityRevalidation, error)
}

// CommercialBasisResolver 是 parcel-shipment 视角下的 party-commercial 三步协议。
//
// 三个方法对应 `UC-PC-002` 的第一阶段解析、第二阶段逐项 `asOf` 与业务决定提交前的重校；用例
// 「给开发的交接」要求第一阶段解析与第二阶段逐项 `asOf` 在类型和测试中可见。它们不合成
// 一个带开关的方法：
// 三步由三个不同时刻的事件触发——开始判断、逐项形成时点、即将提交决定——合成会让编排依赖
// 它当轮根本不会走的分支，也会把提交前重解提前到判断开始时做（ADR-0027）。
type CommercialBasisResolver interface {
	ResolveCommercialBasis(ctx context.Context, query CommercialBasisQuery) (CommercialBasisResolution, error)
	FormJudgmentAsOf(ctx context.Context, query JudgmentAsOfQuery) (JudgmentAsOfFormation, error)
	RevalidateCommercialBasis(ctx context.Context, query CommercialRevalidationQuery) (CommercialRevalidation, error)
}

// ReachabilityRequest 携带按所采用规则包声明的策略形成的判断时点。权威提供方必须校验
// 并回显它——所以它显式随请求传递，而不是留给提供方自己的时钟。
//
// Resolution 是本轮已经记下的商业解析（ADR-0156）。它是命令附加字段，不是判断维。
// 零值表示还没有采用过解析，提供方答未形成，不代拟标识。
type ReachabilityRequest struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	DeclaredParcelID  domain.DeclaredParcelID
	AsOf              domain.JudgmentAsOf
	Resolution        domain.CommercialResolutionID
	// Geo 是当前提交版本的地理解析投影。零值表示这次请求没带。
	Geo domain.CarriedGeoProjection
	// Supersedes 是重判时被顶替的那一份判断的标识，零值是首判。时点按提交接收形成、同一版本不变，
	// 关联若仍只由版本、成员与解析派生，重问拿回的永远是被推翻的那一份（提供方按关联重放）。带上它，
	// 适配器从被顶替的标识派生一个新关联：同一份被顶替的判断重放仍落同一个关联，幂等不丢。
	Supersedes domain.ReachabilityJudgmentID
}

// ReachabilityOutcome 是 network-routing 一次可达性答复在本上下文的落点。
//
// `请求冲突`与`未受理`不译成 error。它们是业务答案而非技术故障——调用方必须能据以纠正自己
// 这次请求，而不是当作故障重试。译成 error 之后消费侧只剩「依赖答不出」一格，续办路径是
// 内部重试，正是那句话禁止的事：对着一个拼错的请求重试到底，冲突也不会消失。
//
// `未配置`与`未形成`按恢复动作分格，判据同 PreAcceptanceControlOutcome：提供方说这个判断范围的网络定义还没登
// （网点目录是空的，或判断时点没有适用的路线策略）时落`未配置`，只有租户登一次网络定义推得动，而那次登记会发「网络
// 定义已登记」信封来重驱；说候选都卡在关务目录没登齐（口岸、口岸所在国或申报路径）时落`关务未配置`，恢复动作同类、
// 去登的册子不同，由「关务目录已登记」信封重驱；其余没形成的原因留在`未形成`，等依赖自己回来。哪个提供方原因落哪一格由消费侧适配器判，
// 编排不解析原因串。
type ReachabilityOutcome uint8

const (
	ReachabilityOutcomeInvalid ReachabilityOutcome = iota
	ReachabilityAssessed
	ReachabilityNotFormed
	ReachabilityRequestConflict
	ReachabilityRequestNotAccepted
	ReachabilityNotConfigured
	ReachabilityCustomsNotConfigured
)

func (outcome ReachabilityOutcome) String() string {
	switch outcome {
	case ReachabilityAssessed:
		return "ASSESSED"
	case ReachabilityNotFormed:
		return "NOT_FORMED"
	case ReachabilityRequestConflict:
		return "REQUEST_CONFLICT"
	case ReachabilityRequestNotAccepted:
		return "REQUEST_NOT_ACCEPTED"
	case ReachabilityNotConfigured:
		return "NOT_CONFIGURED"
	case ReachabilityCustomsNotConfigured:
		return "CUSTOMS_NOT_CONFIGURED"
	default:
		return ""
	}
}

// ReachabilityAssessment 只在`已判断`时携带判断，其余一律不带：交回一份零值判断，编排会把
// 一次没作出的判断记到接受判断任务上。
//
// 提供方的`首次形成`、`重放既有`与`不适用`都落在`已判断`。前两者交回的是同一份判断，重放与
// 首次对本上下文没有分别；`不适用`的分别由判断自身的取值与所携依据带过来，不必在这一层再
// 声明一次——`ReachabilityValue` 已经有那一格。
//
// Reason 是提供方给的稳定原因引用，非`已判断`时给出，本上下文原样记录，不重新解释。
type ReachabilityAssessment struct {
	Outcome  ReachabilityOutcome
	Judgment domain.ReachabilityJudgment
	Reason   domain.CheckReason
}

// ReachabilityAssessor 是 parcel-shipment 视角下的 network-routing 可达性答复。没有一个
// 取值是接受决定，本上下文也不得在这里据其推导出一个。
type ReachabilityAssessor interface {
	AssessParcelReachability(ctx context.Context, request ReachabilityRequest) (ReachabilityAssessment, error)
}

// FinancialControlRequest 是 parcel-shipment 请求一次接受前财务控制的范围。它按当前提交
// 版本取，不像可达性那样按声明包裹取：控制作用在整份委托上，逐成员发起会把一份委托的资金
// 占用重复成成员份数。
//
// 它同样不携带金额、账户或阈值。价格、余额与冻结属 settlement-accounting，策略属
// party-commercial；本上下文说明要为哪份提交版本、按哪个时点控制，仅此而已。
type FinancialControlRequest struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	AsOf              domain.JudgmentAsOf
}

// PreAcceptanceControlOutcome 是 settlement-accounting 一次接受前控制答复在本上下文的落点。
//
// 与可达性同一条分界：`请求冲突`与`未受理`是业务答案，提供方明写「调用方必须能据以纠正，而
// 不是当作故障重试」。译成 error 会让它们并进「依赖答不出」，续办路径变成内部重试。
//
// `未配置`与`未形成`按恢复动作分格，不按提供方的原因名字分格（ADR-0094 决定一、ADR-0029）：
// 前者只有运营做一次登记推得动、且那次登记会发信封来重驱，后者等依赖自己回来。哪几个原因落
// 前一格由消费侧适配器判——它认得提供方的原因集合，编排不解析原因串；触发还没到位的未配置
// 原因留在`未形成`，挪过来只会把烧完预算换成一次没人来推的等待（ADR-0094 决定四）。
//
// `等受控补充`是同一判据下的第三格（ADR-0381 决定一）：申报不全且缺项全是客户补得上的那几样时，只有客户
// 补一次申报推得动，续办由新提交版本的信封驱动。缺项里混着登记才解得开的（分区、地址性质）落`未配置`——
// 两类同场先走运营登记，登记解开后下一轮若还缺客户那几样再停等补充；一格缺项都点不出的申报不全留在
// `未形成`照旧内部重试。分流照样在消费侧适配器：编排一个缺项码都不解析。
type PreAcceptanceControlOutcome uint8

const (
	PreAcceptanceControlOutcomeInvalid PreAcceptanceControlOutcome = iota
	PreAcceptanceControlFormed
	PreAcceptanceControlNotFormed
	PreAcceptanceControlRequestConflict
	PreAcceptanceControlRequestNotAccepted
	PreAcceptanceControlNotConfigured
	PreAcceptanceControlCustomerSupplementRequired
)

func (outcome PreAcceptanceControlOutcome) String() string {
	switch outcome {
	case PreAcceptanceControlFormed:
		return "FORMED"
	case PreAcceptanceControlNotFormed:
		return "NOT_FORMED"
	case PreAcceptanceControlRequestConflict:
		return "REQUEST_CONFLICT"
	case PreAcceptanceControlRequestNotAccepted:
		return "REQUEST_NOT_ACCEPTED"
	case PreAcceptanceControlNotConfigured:
		return "NOT_CONFIGURED"
	case PreAcceptanceControlCustomerSupplementRequired:
		return "CUSTOMER_SUPPLEMENT_REQUIRED"
	default:
		return ""
	}
}

// PreAcceptanceControlAssessment 只在`已形成`时携带结果。提供方的`已执行`与`明确无控制`
// 都落在`已形成`：两者的分别由 FinancialControlOutcome 与所携依据带过来。
//
// 其余取值一律不带结果。交回一个零值结果正是用例禁止的默认放行——一次没能执行的控制会因此
// 看起来像通过了。数字不写进来，理由同 JudgmentAsOfFormation。
//
// SettlementReason 只在提供方答未形成时在场，是它的原因码原样（ADR-0383 决定三）。它与 Reason 分开：Reason 是续办
// 派生用的引用，消费侧适配器自己形成的停因（作用域没形成）也在那一格；编排不解析 Reason 的字面，要记下「结算说了
// 什么」只能另交一格。
//
// SupplementGaps 只在`等受控补充`时在场：申报不全的缺项已由适配器按本上下文的封闭码译好、按缺的是哪件指名
// （ADR-0381 决定四），编排把它原样落到等待态上，不再分流。EstimateGapCodes 是计价点名的缺项码原样、先见先记去重：
// 申报不全分出的两路等待（受控补充与运营登记）都要把它记上处理尝试，而登记那一路不交译后缺口，所以它与
// SupplementGaps 各是一格、不从彼此推。
type PreAcceptanceControlAssessment struct {
	Outcome          PreAcceptanceControlOutcome
	Result           domain.FinancialControlResult
	Reason           domain.CheckReason
	SettlementReason domain.SettlementNotFormedReason
	SupplementGaps   []domain.SupplementGap
	EstimateGapCodes []string
}

// ErrUntranslatableProviderAnswer 是消费侧适配器把提供方的答复译不进本上下文端口封闭集合时交回的错误所包的
// 哨兵：提供方答出了词汇表外的东西，或阶段契约被打破（刚施加的控制交回已释放的冻结之类）。
//
// 它与依赖调不通分开，是因为恢复动作相反：依赖会自己回来，重试是对的；同一请求重投得到的是同一份答复，折进
// 依赖不可用会内部重试到失败预算耗尽，看起来像一直在等某个依赖（ADR-0081 决定三）。编排见到它不折成未决。
var ErrUntranslatableProviderAnswer = errors.New("parcel shipment: provider answer is outside the port's closed set")

// PreAcceptanceFinancialController 是 parcel-shipment 视角下的接受前财务控制。没有一个
// 取值是接受决定，本上下文也不得在这里据其推导出一个。
//
// 依赖调不通仍作为错误返回。把它读成`明确无控制`正是用例禁止的默认放行：一次故障会因此
// 变成一个看起来通过了的接受前控制。答复译不进本端口的封闭集合时，错误包着 ErrUntranslatableProviderAnswer。
type PreAcceptanceFinancialController interface {
	ApplyPreAcceptanceFinancialControl(
		ctx context.Context,
		request FinancialControlRequest,
	) (PreAcceptanceControlAssessment, error)
}

// ControlReleaseRequest 指名要释放哪一次接受前资金控制。它只携带原控制的业务关联与施加时存下的那份作用域，
// 不带金额：释放哪一笔、放多少由 settlement-accounting 按原关联认领，冻结不属本上下文。
//
// Scope 取控制结果上存下的那一份，不在释放时重新推导（ADR-0282 决定四）；存量结果没有，就交零值。
type ControlReleaseRequest struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	ControlResultID   domain.FinancialControlResultID
	Scope             domain.OccupationScope
}

// ControlReleaseOutcome 是一次释放请求的答复在本上下文的落点，按调用方的恢复动作分三格（ADR-0029、ADR-0282
// 决定一）：
//
//   - `已收口`：已释放，或这一关联下无可释放。没有资金停留在占用状态，补偿就此收口。
//   - `可重试未形成`：账本读不回或存不回、依赖答不出。重放同一请求可能放得掉，照旧走补偿续办。
//   - `确定未受理`：提供方拒收了这次请求（身份或作用域立不起来）。重放一万次也是同一个答复，补偿续办推不动它，
//     要人来处理。
//
// 后两格必须分开：并成一格，确定的拒收就会被当成补偿续办或内部重试，永远收不了口。
type ControlReleaseOutcome uint8

const (
	ControlReleaseOutcomeInvalid ControlReleaseOutcome = iota
	ControlReleaseSettled
	ControlReleaseNotFormed
	ControlReleaseNotAccepted
)

func (outcome ControlReleaseOutcome) String() string {
	switch outcome {
	case ControlReleaseSettled:
		return "SETTLED"
	case ControlReleaseNotFormed:
		return "NOT_FORMED"
	case ControlReleaseNotAccepted:
		return "NOT_ACCEPTED"
	default:
		return ""
	}
}

// ControlReleaseAnswer 是一次释放请求的答复。Reason 是提供方给的稳定原因引用，非`已收口`时给出，本上下文原样
// 记录、不重新解释。
type ControlReleaseAnswer struct {
	Outcome ControlReleaseOutcome
	Reason  domain.CheckReason
}

// PreAcceptanceControlRelease 在接受确定未成立后按原关联请求解除资金控制。
//
// 它与 PreAcceptanceFinancialController 分开：施加控制由推进判断那一步发起，解除由形成决定
// 那一步发起，合并成一个端口会让形成决定的编排依赖一个它根本不会调用的方法。
//
// 答复落在 ControlReleaseOutcome 的三格里，依赖答不出也在`可重试未形成`里答，不作错误。错误只在形不成三格之一时
// 交回：提供方的答复译不进来（包着 ErrUntranslatableProviderAnswer），或释放口本身没装齐。两者都是确定性的，各路
// 不把它当作一次可重试的放不掉（ADR-0282 决定一）。
type PreAcceptanceControlRelease interface {
	ReleasePreAcceptanceControl(ctx context.Context, request ControlReleaseRequest) (ControlReleaseAnswer, error)
}

// ControlReleaseRefusal 是一笔释放确定未受理、待人处理的占用：哪一份委托的哪一版、哪一次控制、存下的作用域，以
// 及提供方（或本上下文译不动答复时自己）给的原因。
type ControlReleaseRefusal struct {
	TenantID          domain.TenantID
	CustomerAccountID domain.CustomerAccountID
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	ControlResultID   domain.FinancialControlResultID
	Scope             domain.OccupationScope
	Reason            domain.CheckReason
	RecordedAt        time.Time
}

type ControlReleaseRefusalSaveOutcome uint8

const (
	ControlReleaseRefusalSaveOutcomeInvalid ControlReleaseRefusalSaveOutcome = iota
	ControlReleaseRefusalRecorded
	// ControlReleaseRefusalAlreadyRecorded：这一笔占用已经在册。重放撤回、或暂停与撤回先后遇到同一笔，拒收的都是
	// 同一笔占用，不是第二份。
	ControlReleaseRefusalAlreadyRecorded
)

// ControlReleaseRefusalRegister 是释放未受理册（ADR-0282 决定二）：只追加，一笔占用一行。业务事实照常成立、不因
// 释放回滚，释放这一侧落在这里交人处理，而不是留一条没有东西推得动的补偿续办引用。写口要环境事务：登记与
// 那件业务事实同笔落地，事实提交了登记却没记下就丢了这一笔。
type ControlReleaseRefusalRegister interface {
	Record(ctx context.Context, refusal ControlReleaseRefusal) (ControlReleaseRefusalSaveOutcome, error)
	ListByShipmentRequest(
		ctx context.Context,
		tenant domain.TenantID,
		requestID domain.ShipmentRequestID,
	) ([]ControlReleaseRefusal, error)
}

// ControlDispositionQuery 凭本轮已采用的商业解析回指策略正文：失败处置与责任引用按控制种类登记在闭包里
// 已采用的接受前财务控制策略版本的正文行上，费用范围取同一闭包里已采用结算政策的适用范围——与
// settlement-accounting 执行控制时读的同源（票 sa-preacceptance-policy-view/03 裁决、ADR-0125 决定五）。
// 不另收费用范围一格：再让调用方送一格进来，两处就可以不一致。
type ControlDispositionQuery struct {
	Identity   domain.SourceIdentity
	Resolution domain.CommercialResolutionID
}

// ControlDispositionView 读策略正文为本次委托费用范围逐种类登记的失败处置与责任引用，译成本上下文的采用
// 引用（ADR-0132 决定三）。只在 settlement-accounting 交回含受限项的结果时才问；读回的按种类采用到受限项上，
// 随 FinancialControlResult 落库，Decide 与读面从已记录判断取、不重读正文。
//
// found=false 是正文那一侧没有可读的行：闭包没采用结算政策或控制策略、正文未登记、本费用范围下一项都没写
// ——都是租户要补的配置。「有受限项对不上」不在这里判：适配器交回范围下全部行，对不对得上由领域的
// AdoptControlDispositions 回答，两处各判一半会让「对不上」有两种说法。答不出（回指译不动、闭包读不回或坏、
// 正文坏、词汇集外）是 error，不折成 found=false——那会把一份坏回指伪装成租户没登记。
type ControlDispositionView interface {
	LoadControlDispositions(
		ctx context.Context,
		query ControlDispositionQuery,
	) (map[domain.ControlItemKind]domain.AdoptedControlDisposition, bool, error)
}

// AuthorizationOutcome 是各授权端口共用的封闭答复集合。端口分开而答案集合共用：授权来源、
// 有效期间与原因目录各不相同（那是端口分开的理由），但「答得出什么」是同一组，且分格
// 维度相同——按消费方的恢复动作分（ADR-0029）。共用一个集合还有一层强制力：日后多一种答复，
// 每一处译函数会一起报错，而不是各自静默归入某一格。
//
// `未配置`与`不允许`必须分开，这是本类型存在的全部理由：前者要租户先把 `PAR-COM-14` 的授权
// 规则登记上，后者是权威已经答过的业务拒绝，再登记也不会变。压成一格，**没有租户的首发期
// 每一次请求都会被答以「你无权这么做」**——而真相是还没有人给这个产品配过授权规则。那是红线
// 「实例半边留空并拒绝默认值」在授权这一维上的同一个错。
//
// 这不是新裁断：`JudgmentAsOfOutcome` 早把`未配置`单列，理由一字不差，连待提供的实例参数都
// 是同一个 `PAR-COM-14`。那次只做在时点那一维，这里补上授权这一维。
//
// 零值取`未设`而不取`未配置`：适配器必须说出它看到的是哪一种，靠漏填落进`未配置`会让「问过、
// 确实没规则」与「压根没实现这一支」长得一模一样。漏填因此是一次端口坏了（译函数上抛），
// 不是一次安静的停顿。
//
// `适用冲突`（ADR-0261 决定三）说的是同一刻多于一条授予允许这次请求，或委派方不同的多条委派
// 命中。权威允许了，只是答不出采用哪一版——读作已授权，消费方就要保存一版谁也没选过的规则；读作
// `不允许`，就把一次换版未收尾说成「你无权」。恢复动作是商业责任方收尾旧版或撤去重复的那一条，
// 与`未配置`的「租户登记规则」也不同，所以单列。
type AuthorizationOutcome uint8

const (
	AuthorizationOutcomeInvalid AuthorizationOutcome = iota
	AuthorizationGranted
	AuthorizationRefused
	AuthorizationRulesNotConfigured
	AuthorizationApplicabilityConflict
)

func (outcome AuthorizationOutcome) String() string {
	switch outcome {
	case AuthorizationGranted:
		return "GRANTED"
	case AuthorizationRefused:
		return "REFUSED"
	case AuthorizationRulesNotConfigured:
		return "RULES_NOT_CONFIGURED"
	case AuthorizationApplicabilityConflict:
		return "APPLICABILITY_CONFLICT"
	default:
		return ""
	}
}

// ActiveRejectionAuthorizationQuery 说明谁要以什么原因主动拒绝哪一份提交版本。它刻意不带
// 授权引用：调用方自带一个，就等于自己给自己签字。
type ActiveRejectionAuthorizationQuery struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	Decider           domain.DeciderReference
	Reason            domain.RejectionReasonReference
}

// ActiveRejectionAuthorization 只在`已授权`时携带授权引用，其余取值一律不带：交回一个零值
// 引用，编排会把一次没拿到的授权记进决定。
type ActiveRejectionAuthorization struct {
	Outcome   AuthorizationOutcome
	Authority domain.RejectionAuthorityReference
}

// ActiveRejectionAuthorizer 回答 party-commercial 是否授权这次主动拒绝。授权引用由那边
// 签发，parcel-shipment 只保存所采用的引用——角色等级与原因目录都不属本上下文。
//
// 答不出与答得出分属两回事：前者是错误，后者一律经 AuthorizationOutcome 交回，包括拒绝。
type ActiveRejectionAuthorizer interface {
	AuthorizeActiveRejection(ctx context.Context, query ActiveRejectionAuthorizationQuery) (ActiveRejectionAuthorization, error)
}

// ManualReviewAuthorizationQuery 说明谁要凭什么证据为哪一份提交版本完成人工复核。与主动拒绝
// 那一支同样不带授权引用：调用方自带一个，就等于自己给自己签字——而复核完成的授权引用此前
// 恰恰是由 Intake 整组注入的，没有人问过 party-commercial（票 wiring-baseline-remainder/04）。
//
// 它答的是「谁有权复核」，不是「要不要复核」。后者的单一权威是接单规则包正文的
// `ManualReviewDirective`，经商业依据快照进 Decide；两问并格是 ADR-0042 明拦的事，本查询
// 因此不携带任何关于复核该不该发生的内容。
//
// 证据引用随查询进提供方：PC 的授权请求要求每个动作都带证据，而复核「按证据完成」（UC-PS-001
// `AT-PS-034`），PS 手上正好有这一份。结构化原因 PS 没有——复核完成不是一次带原因的决定——
// 由实例半边的请求映射给出，不在这里造一个。
type ManualReviewAuthorizationQuery struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	Reviewer          domain.ReviewerReference
	Evidence          domain.ReviewEvidenceReference
}

// ManualReviewAuthorization 只在`已授权`时携带授权引用，其余取值一律不带：交回一个零值引用，
// 编排会把一次没拿到的授权签进复核留痕。
type ManualReviewAuthorization struct {
	Outcome   AuthorizationOutcome
	Authority domain.ReviewAuthorityReference
}

// ManualReviewAuthorizer 回答 party-commercial 是否授权这位复核人为这份提交版本完成复核。
// 授权引用由那边签发（所采用的授权规则版本），parcel-shipment 只把它记进复核留痕——角色目录
// 与权限等级都不属本上下文（`BD-PS-002`、`PAR-COM-14`）。
//
// 它与 ActiveRejectionAuthorizer 分开：获准复核不等于获准直接拒掉这单业务（PC CONTEXT 把两者
// 定为互不蕴含的两个动作），合成一个端口会让一份只授复核权的规则被读成拒绝权。
//
// 答不出与答得出分属两回事：前者是错误，后者一律经 AuthorizationOutcome 交回，包括拒绝。
type ManualReviewAuthorizer interface {
	AuthorizeManualReview(ctx context.Context, query ManualReviewAuthorizationQuery) (ManualReviewAuthorization, error)
}

// AuthorizedDispositionAuthorizationQuery 说明谁要以什么原因、凭什么证据对哪一份停在`等待授权处置`的提交
// 版本选定去向。与其余授权查询同样不带授权引用：调用方自带一个，就等于自己给自己签字。它不带去向：处置权
// 是一个动作（ADR-0132 决定二），去向是获准之后选的，不是两种权。
type AuthorizedDispositionAuthorizationQuery struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	Disposer          domain.DisposerReference
	Reason            domain.DispositionReasonReference
	Evidence          domain.DispositionEvidenceReference
}

// AuthorizedDispositionAuthorization 只在`已授权`时携带授权引用，其余取值一律不带：交回一个零值引用，
// 编排会把一次没拿到的授权签进处置留痕。
type AuthorizedDispositionAuthorization struct {
	Outcome   AuthorizationOutcome
	Authority domain.DispositionAuthorityReference
}

// AuthorizedDispositionAuthorizer 回答 party-commercial 是否授权这位处置人对这份提交版本选定去向。授权
// 引用由那边签发，parcel-shipment 只把它记进处置留痕——角色目录与权限等级都不属本上下文（`PAR-COM-14`）。
//
// 它与 ActiveRejectionAuthorizer、ManualReviewAuthorizer 都分开，理由同那两只分开的理由：处置权、复核权、
// 拒绝权在 PC CONTEXT 里互不蕴含，合成一个端口会让一份只授复核权或只授拒绝权的规则被读成处置权——而
// 处置的一个去向正是形成拒绝决定，读错了就是让复核角色拒单。
//
// 答不出与答得出分属两回事：前者是错误，后者一律经 AuthorizationOutcome 交回，包括拒绝。
type AuthorizedDispositionAuthorizer interface {
	AuthorizeDisposition(
		ctx context.Context,
		query AuthorizedDispositionAuthorizationQuery,
	) (AuthorizedDispositionAuthorization, error)
}

// WithdrawalAuthorizationQuery 说明谁要以什么原因撤回哪一份待决委托。与主动拒绝那一支同样
// 不带授权引用：调用方自带一个，就等于自己给自己签字。
type WithdrawalAuthorizationQuery struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	Requester         domain.WithdrawalRequesterReference
	Reason            domain.WithdrawalReasonReference
}

// WithdrawalAuthorizer 回答请求方当前是否有权撤回这份委托。它与 ActiveRejectionAuthorizer
// 分开：一个问的是货主客户或其授权代表，另一个问的是运营侧授权角色，两者的授权来源、有效
// 期间与原因目录都不同，合并会让「客户能不能取消」和「我们能不能不接」共用一套规则。
//
// 答不出与答得出分属两回事：前者是错误，后者一律经 AuthorizationOutcome 交回。真实撤回授权
// 角色与原因语义仍是 `PAR-COM-14` 待提供的实例参数，本上下文不内置任何默认——`UC-PS-005`
// 明禁默认任何角色有撤回权，而把没有规则答成`不允许`同样是一次默认，只是方向朝紧。
type WithdrawalAuthorization struct {
	Outcome   AuthorizationOutcome
	Authority domain.WithdrawalAuthorityReference
}

type WithdrawalAuthorizer interface {
	AuthorizeWithdrawal(ctx context.Context, query WithdrawalAuthorizationQuery) (WithdrawalAuthorization, error)
}

// SourceDataAmendmentAuthorizationQuery 说明谁要以什么原因修订哪一处资料范围。它同样不带
// 授权引用：调用方自带一个，就等于自己给自己签字。
type SourceDataAmendmentAuthorizationQuery struct {
	Identity  domain.SourceIdentity
	Scope     domain.SourceDataScope
	Requester domain.RequesterReference
	Reason    domain.AmendmentReasonReference
}

// SourceDataAmendmentAuthorization 交回本次修订所采用的授权依据与实际决定方。
//
// 两项一起由 party-commercial 给出，不由调用方声明：`UC-PS-002` 要求「登录操作人不能替代实际
// 决定方」，而让请求方自报决定方正是那句话禁止的事。本上下文只保存所采用的那一份，不判断它
// 够不够格——授权规则属 party-commercial。
// 两项只在`已授权`时携带，其余取值一律不带。
type SourceDataAmendmentAuthorization struct {
	Outcome   AuthorizationOutcome
	Authority domain.AmendmentAuthoritySnapshot
	Decider   domain.DeciderReference
}

// SourceDataAmendmentAuthorizer 回答请求方当前是否有权修订这处资料范围。
//
// 答不出与答得出分属两回事：前者是错误，后者一律经 AuthorizationOutcome 交回。真实请求方、
// 实际决定方与授权入口仍是 `BD-PS-009` 待确认的实例参数，本上下文不内置任何默认。
type SourceDataAmendmentAuthorizer interface {
	AuthorizeSourceDataAmendment(
		ctx context.Context,
		query SourceDataAmendmentAuthorizationQuery,
	) (SourceDataAmendmentAuthorization, error)
}

// SourceDataAmendmentAllowance 是某处资料范围在当前阶段上「能不能这样改」的登记结论。
//
// `NotDeclared` 是零值且刻意如此：矩阵没登记就是没登记，而零值必须落在最保守的那一格。让它
// 落在`允许`上，一个尚未登记规则的租户会因为系统便利而放行任意修订，那正是 `UC-PS-002`
// 「未登记时只能形成未决或业务拒绝，不能以系统便利推断允许」明禁的事。
type SourceDataAmendmentAllowance uint8

const (
	SourceDataAmendmentNotDeclared SourceDataAmendmentAllowance = iota
	SourceDataAmendmentAllowed
	SourceDataAmendmentDisallowed
)

// SourceDataAmendmentQuery 说明要判断哪一处资料范围在当前阶段的允许动作。
//
// Intent 随查询进矩阵：允许性按「哪一处、哪个动作」登记，`AT-PS-020` 的显式清空与改成
// 新值在同一阶段的允许性可以相反，矩阵收不到意图就登记不了那种规则。
//
// Stage 同样随查询进矩阵，且由本上下文判出后才发问：矩阵按（资料组 × 阶段 × 意图）登记
// （`UC-PS-002` 阶段表六行、`BD-PS-010`「版本化阶段矩阵」），「此刻在哪个阶段」是 PS 对自己
// 对象生命周期位置的判断，规则包只声明「在某阶段允许什么」。判不出阶段的查询不该发出——
// 编排在那之前就停在未决；实现方收到零值 Stage 应当拒答而不是当最早阶段查。
type SourceDataAmendmentQuery struct {
	Identity domain.SourceIdentity
	Scope    domain.SourceDataScope
	Intent   domain.AmendmentIntent
	Reason   domain.AmendmentReasonReference
	Stage    domain.AmendmentStage
}

// SourceDataRuleDeclaration 回答已登记规则是否允许这次修订。
//
// 字段、字段组、阶段与允许动作由 `PAR-COM-13` 与真实合同、产品、线路和关务规则登记，属实例
// 半边；本上下文只消费登记结论，绝不自带一份矩阵。没有租户时它必然交回 `NotDeclared`，编排
// 据以停在`待复核`——那是「还没人说这能不能改」，不是「客户违规」。
type SourceDataRuleDeclaration interface {
	DeclareSourceDataAmendment(
		ctx context.Context,
		query SourceDataAmendmentQuery,
	) (SourceDataAmendmentAllowance, error)
}

// SourceDataVersionIdentity 签发客户原始资料版本的内部身份。与另外两个身份工厂分开，理由
// 相同：建单期、决定期与修订期由不同用例触发，合并会让一个编排依赖它根本不签发的身份。
type SourceDataVersionIdentity interface {
	NextSourceDataVersionID(ctx context.Context) (domain.SourceDataVersionID, error)
}

// SourceDataVersionHandoffIntent 是步骤 9 交给下游的那份引用。
//
// 它只携带引用与范围，不携带资料内容：跨上下文只传自己拥有的事实与引用，`UC-CC-002` 等下游按
// 各自的业务时间与门禁重新判断，本上下文既不替它们判断，也不把客户声明复制过去。
//
// Adoption 与 Version 一起交出，两者在分叉时并不是同一个。下游要消费的是「此刻该用哪一份」，
// 只发刚形成的那个版本号，会让它把一份尚未合并的支线当成当前资料。
type SourceDataVersionHandoffIntent struct {
	Identity domain.SourceIdentity
	Version  domain.SourceDataVersionID
	Scope    domain.SourceDataScope
	Adoption domain.SourceDataAdoptionJudgment
}

// SourceDataVersionAppendOutcome 是一次版本追加在本上下文的落点。`已记录`不译成
// error，理由与建单的`已存在`相同（ADR-0031）：写入这条路走通了，只是同一个版本号
// 已经在库里——版本只形成一次，重复追加是重放不是故障。
type SourceDataVersionAppendOutcome uint8

const (
	SourceDataVersionAppendOutcomeInvalid SourceDataVersionAppendOutcome = iota
	SourceDataVersionAppended
	SourceDataVersionAlreadyRecorded
)

func (outcome SourceDataVersionAppendOutcome) String() string {
	switch outcome {
	case SourceDataVersionAppended:
		return "APPENDED"
	case SourceDataVersionAlreadyRecorded:
		return "ALREADY_RECORDED"
	default:
		return ""
	}
}

// SourceDataVersionRecords 以委托的来源身份加版本标识为键登记客户原始资料版本。
//
// 它与聚合仓储分立：版本不可覆盖、只追加，而资料版本只在`已接受`之后形成。聚合重建门对每个有名字的
// 委托状态放行，domain.ErrRehydrationStateNotSupported 只给没有快照表达力的新状态（ADR-0030、ADR-0061）。独立
// 登记册按版本链平铺（基准/前版引用可查），聚合侧持有的仍是同一批版本的运行时视图。
type SourceDataVersionRecords interface {
	FindVersion(
		ctx context.Context,
		identity domain.SourceIdentity,
		versionID domain.SourceDataVersionID,
	) (domain.CustomerSourceDataVersion, bool, error)
	Append(
		ctx context.Context,
		identity domain.SourceIdentity,
		version domain.CustomerSourceDataVersion,
	) (SourceDataVersionAppendOutcome, error)
}

// SourceDataVersionHandoff 把一份已形成的客户原始资料版本引用交给适用下游。
//
// 一份版本发一份意图，而不是逐下游各设一个端口：哪些下游该重新判断，取决于范围、阶段与各自的
// 门禁，那是下游自己的判断。按下游拆端口会把那份判断搬进本上下文，而 `UC-PS-002` 明写本用例
// 「不形成关务、节点、运输、路由或财务决定」。
//
// 意图由版本标识认领，因此重发的是同一份而不是第二份——`AT-PS-031` 要的「版本只形成一次；仅
// 重试同一发布意图」正落在这里。首次交接失败时编排停在`技术未形成`，版本不因此重形成一遍。
//
// 交接写入 Outbox（`OutboxSourceDataHandoff`）。
type SourceDataVersionHandoff interface {
	HandOffSourceDataVersion(ctx context.Context, intent SourceDataVersionHandoffIntent) error
}

// AcceptanceDecisionHandoffIntent 是一次已越过提交边界的接受决定交给适用下游的那份引用。
//
// 它携带决定标识、委托与提交版本的引用及决定后的生命周期状态，不携带校验明细或基线内容：
// 跨上下文只传引用，下游按各自的门禁重新读取与判断。State 一起交出，因为接受与拒绝都是
// 已形成的决定而下游要办的事不同——只发决定标识会逼每个下游先回读一次才能分流。
// Geo 是该提交版本的地理解析投影，随交接带走；网络与路由不回读地址。
type AcceptanceDecisionHandoffIntent struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	DecisionID        domain.AcceptanceDecisionID
	State             domain.ShipmentRequestState
	Geo               domain.CarriedGeoProjection
}

// AcceptanceDecisionHandoff 把一份已提交的接受决定引用交给适用下游。
//
// 形状与 SourceDataVersionHandoff 是同一条缝：一份结果发一份意图、意图由结果标识认领、
// 重放重发同一份。`AT-PS-013`「重试同一发布意图，不重复接受或回退决定」正落在这里——
// 首次投递失败不改写业务结果，决定已越过提交边界，编排交回决定本身外加一条发布续办引用。
//
// 本上下文不记意图完没完成：那份状态要与决定同一事务落库才算数，而事务与 outbox 仍阻断于
// ADR-0017 的 Bento 闸门。在那之前重放一律重发同一意图，由下游按决定标识认领。它今天没有
// 实现，唯一的实现是测试用的确定性替身。
type AcceptanceDecisionHandoff interface {
	HandOffAcceptanceDecision(ctx context.Context, intent AcceptanceDecisionHandoffIntent) error
}

// ShipmentRequestSummaryRecord 是委托查阅列表的一行。它是读模型而不是聚合：查阅要跨
// 生命周期覆盖每个有名字的委托状态，读的是「登记过什么」而不是「聚合此刻能不能重建」：一行坏快照在聚合仓储上读不回，
// 走聚合仓储的查阅就会让恰恰最需要交代的那一行消失。
type ShipmentRequestSummaryRecord struct {
	CustomerAccountID   domain.CustomerAccountID
	Source              domain.Source
	SourceRequestKey    domain.SourceRequestKey
	ShipmentRequestID   domain.ShipmentRequestID
	State               domain.ShipmentRequestState
	SubmissionVersionID domain.SubmissionVersionID
	DeclaredParcelCount int
	SubmittedAt         time.Time
	// DocumentNumbering 是委托的单据号这一格（ADR-0355 决定十一）：有号，或记下的无号情形——管理台按它注明是
	// 上线前开立还是单据编号时区未配置，不一律写成前者。
	DocumentNumbering domain.ShipmentDocumentNumbering
	// Completion 是已接受委托按包裹结果派生的完成摘要（domain.DeriveShipmentCompletion，与终局形成时派生的是同一个）；
	// HasCompletion 为假即不适用——委托不是已接受。委托的状态停在已接受不再往后走，查阅的人靠这一格分得清「受理了还在路上」
	// 与「各件都有了结果」。DeliveredParcels 是其中终局来源结果为有效交付的件数：签收与别的终局要分得开。
	Completion       domain.ShipmentCompletionSummary
	HasCompletion    bool
	DeliveredParcels int
	// Waiting 只在仍停在`已提交`的委托上在场：此刻在等谁、从什么时候等起、上一次停在哪。
	Waiting *ShipmentWaitingRecord
}

// ShipmentWaitingRecord 是一份还没形成决定的委托此刻在等谁。On 是任务上记下的等待态；零值即没有人在被等——消费门停了，或复核已录
// 完成而链没有接着走，要人点「重新受理」。Since 与 StalledAcceptanceRecord 的 WaitingSince 同一个起点。
type ShipmentWaitingRecord struct {
	On                          domain.ResumePath
	Since                       time.Time
	LastAttemptReason           string
	LastAttemptSettlementReason string
}

// ParcelShipment 是一件包裹所在的那票委托：只带包裹号的待办行凭它说得出是哪一票、哪个客户的。
type ParcelShipment struct {
	ShipmentRequestID domain.ShipmentRequestID
	CustomerAccountID domain.CustomerAccountID
	DocumentNumbering domain.ShipmentDocumentNumbering
}

// DeclaredParcelViewRecord 是详情里的一件声明包裹。测量值保持客户引用原样的字符串
// （"2.50" 不规范化），与快照存的形状一致；缺画像时测量字段为空——画像本就可缺。
type DeclaredParcelViewRecord struct {
	Parcel         domain.DeclaredParcelID
	WeightValue    string
	WeightUnit     string
	HasDimensions  bool
	Length         string
	Width          string
	Height         string
	DimensionsUnit string
	// CustomerParcelNumber 与 PlatformBoxLabel 是委托上为这一件声明的客户包裹件号与平台箱标号（ADR-0184 决定四、ADR-0374
	// 决定四），空串即没报。界面上叫客户件号与平台箱标号（PS CONTEXT「号码的界面词」）。
	CustomerParcelNumber string
	PlatformBoxLabel     string
	// TrackingNumbers 是此刻仍适用、标识这一件的渠道包裹件号（含尾程件号），按形成先后；界面上叫跟踪号。作废或被替代的
	// 不在内。一件包裹换过渠道可以有几个。
	TrackingNumbers []string
	// Cancelled 说这一件此刻算已取消，口径与完成摘要同一条：有有效取消、且没有当前终局。CancelledAt 是那份取消决定的时刻。
	// 委托的完成摘要只说取消了几件，这一格说是哪几件。
	Cancelled   bool
	CancelledAt time.Time
	// StopRequestedAt 是客户申请取消、而那份取消转成了待处置的时刻（收寄之后才申请的，或先后冲突裁定取消不成立的），零值即没有。Disposition 是这一件当前那一份
	// 收寄后处置决定（决定链尾），没决定过为 nil。两格让客服在详情上答得出「客户要停，货现在怎么办」，不必另去处置待办里翻。
	StopRequestedAt time.Time
	Disposition     *ParcelDispositionViewRecord
}

// ParcelDispositionViewRecord 是详情里一件包裹当前那一份收寄后处置决定的摘要：去向、第几次决定、何时决定。理由与待办不进读面，
// 那是处置待办的事。
type ParcelDispositionViewRecord struct {
	Direction domain.PostIntakeDispositionDirection
	Version   int
	DecidedAt time.Time
}

// AcceptanceDecisionViewRecord 是详情里已形成的接受决定摘要。只带查阅要用的三样，
// 校验明细与商业依据不进读面——那是复核与争议入口的事。
type AcceptanceDecisionViewRecord struct {
	DecisionID domain.AcceptanceDecisionID
	Accepted   bool
	DecidedAt  time.Time
	// FailedChecks 是决定里没过的那几项检查，按决定里的先后；接受时为空。拒绝是终局，不读这一格客服就说不出为什么拒。
	FailedChecks []FailedAcceptanceCheckView
	// ActiveRejectionReason 只在主动拒绝（含处置`拒绝`）时在场：拒绝方给的结构化原因，原样。
	ActiveRejectionReason string
}

// FailedAcceptanceCheckView 是没过的一项检查：哪一组、哪一件（整份委托的检查缺席）、原因码（可缺）。
type FailedAcceptanceCheckView struct {
	Group  domain.AcceptanceCheckGroup
	Parcel string
	Reason string
}

// AcceptanceTaskViewRecord 是详情里当前接受判断任务的查阅面：任务阶段、最近一次没能
// 推进的处理记录、当前停在哪个等待态、复核完成留痕。前两样是用例对任务的要求——只留
// 成功判断，一份卡了十轮的委托看起来会和刚建单的一模一样；后两样是复核队列查阅面
// （票 acceptance-review-read-face/01）要如实呈现的「停在哪、复核录了没」——WaitingOn
// 零值即缺席（决定已形成或任务已完成），复核留痕四字段只在 ReviewCompleted 时在场。
//
// 最近一次处理记录读自处理尝试实际落库的那一处，即这一版任务最近落下的一条（ADR-0383 决定四）。续办方单列一格
// （LastAttemptResumePath）：谁来动手要照记下的那一格交，读的一侧从原因名或续办引用推，就是第二处定义。结算原因与
// 服务产品可缺，缺即那一轮没有（ADR-0383 决定三）。
type AcceptanceTaskViewRecord struct {
	State                       domain.AcceptanceTaskState
	HasAttempt                  bool
	LastAttemptReason           string
	LastAttemptResumePath       domain.ResumePath
	LastAttemptContinuation     string
	LastAttemptedAt             time.Time
	LastAttemptSettlementReason string
	LastAttemptServiceProduct   string
	// LastAttemptEstimateGapCodes 是那一轮计价点名的缺项码原样、去重（ADR-0381 决定四），只在申报不全分出的
	// 两路等待上有，缺即那一轮没有。
	LastAttemptEstimateGapCodes []string
	WaitingOn                   domain.ResumePath
	ReviewCompleted             bool
	ReviewAuthority             string
	ReviewReviewer              string
	ReviewEvidence              string
	ReviewCompletedAt           time.Time
	// SupplementGaps 是停在等待受控补充时缺的各项（ADR-0376 决定一），不在等补充时为空。
	SupplementGaps []SupplementGapViewRecord
	// Disposition 是付款检查没过时有权的人定下的去向，没定过为 nil。「上次处理」那几格照旧停在「等授权处置」：处置不是一次处理
	// 尝试，只看那几格会以为还在等人定。
	Disposition *TaskDispositionViewRecord
}

// TaskDispositionViewRecord 是任务上那一份授权处置：去向取领域的原词。
type TaskDispositionViewRecord struct {
	Choice     string
	Disposer   string
	Reason     string
	DisposedAt time.Time
}

// SupplementGapViewRecord 是一项受控补充缺口：判组与原因取领域的原词，包裹为空即委托级。
type SupplementGapViewRecord struct {
	Group  domain.AcceptanceCheckGroup
	Parcel string
	Reason string
}

// ShipmentRequestDetailRecord 是单份委托的查阅详情。
type ShipmentRequestDetailRecord struct {
	ShipmentRequestSummaryRecord
	BatchID           domain.SubmissionBatchID
	OccurredAt        time.Time
	ReceivedAt        time.Time
	DeclaredParcels   []DeclaredParcelViewRecord
	PriorVersionCount int
	Task              AcceptanceTaskViewRecord
	HasDecision       bool
	Decision          AcceptanceDecisionViewRecord
	// Goods 是此刻在用的货物明细（domain.GoodsDetailsInEffect）：货物明细范围上有已采用的资料修订就是那一版，没有就是当前
	// 提交版本上的那一份；GoodsStanding 说出自哪里——`待复核`时 Goods 为零值，不是没报。PlatformShipment 是委托上的平台货件
	// （ADR-0373、ADR-0374），零值即没报。
	Goods            domain.GoodsDetails
	GoodsStanding    domain.GoodsDetailsStanding
	PlatformShipment domain.PlatformShipmentDeclaration
	// FinancialControl 是当前提交版本上最近一次受理判断记下的接受前财务控制结论（ADR-0379 决定三），与 RecordedJudgments 的那一格
	// 同一份读法、同一个约定：零值即没判过。只在详情上，列表行不带——目录一页几十份委托，每份多一次读判断表换来的是列表不显示的一格。
	FinancialControl domain.FinancialControlResult
	// Origin 与 Destination 是当前提交版本上申报的寄件、收件地址要素。每格都空即这一段没申报；早于封闭集扩到人与街道的
	// 快照只有邮编与国家 / 地区码两格，其余如实答空。
	Origin      AddressPlaceViewRecord
	Destination AddressPlaceViewRecord
	// RequestedServiceProduct 是当前提交版本上客户声明的服务产品，原样；没声明即空。它是客户的话，不是商业依据解析采用的那一版。
	RequestedServiceProduct string
	// OnBehalf 是这份委托上的运单代录留痕（dox/decisions.md「运单代录」），按记下的先后：哪一种命令、指的哪一件、谁代录的、
	// 凭的哪份原件。客户自己经客户渠道办的没有留痕，这里为空。
	OnBehalf []OnBehalfRecord
	// 下面三格只在已接受的委托上可能非空，都只是引用、不含内容：运单详情拿它们预填手工建派送任务与按映射择优出面单。
	// CommercialResolution 是接受决定上固定的商业解析回指（CommercialResolutionReferenceFor 的答案）。
	CommercialResolution string
	// CommercialScope 是这份委托接受时用的那一版解析键上的商业范围：那份闭包按它解析，账户后来登的新版不改它。没登为空。
	CommercialScope string
	// DeliveryPlace 是收件地点引用的规范串（DeliveryPlaceReferenceFor 的答案）；收件资料两条修订分叉待复核时为空。
	DeliveryPlace string
}

// AddressPlaceViewRecord 是一段地址要素。每格都空即没申报。
type AddressPlaceViewRecord struct {
	PostalCode   string
	CountryCode  string
	Region       string
	City         string
	AddressLine  string
	ContactName  string
	ContactPhone string
	// AddressNature 是地址性质原词（COMMERCIAL / RESIDENTIAL），没报为空。
	AddressNature string
}

// Empty 表示这一段没有申报任何要素。
func (place AddressPlaceViewRecord) Empty() bool {
	return place == AddressPlaceViewRecord{}
}

// ShipmentRequestViews 是委托查阅的读口（CONTEXT「授权查询作用域」）。
//
// 两个方法都以完整作用域为键：过滤在键上而不在结果后处理上，读口因此答不出作用域外
// 的行。FindVisibleByID 的否定结果不区分「不存在」「属其他租户或客户账户」——那正是
// CONTEXT`统一不可见结果`在读口上的形状，拆开就是造跨作用域存在性预言机（ADR-0029）。
//
// Limit 必须为正；每页多大由接入面按渠道契约裁决，读口只拒绝无意义的取值。ListVisible 照 ADR-0144 翻页（票
// catalogue-read-pagination-rollout/02）：查询对象由端点按 ShipmentRequestViewPages 解出，键集与筛选落在作用域之内。
type ShipmentRequestViews interface {
	ListVisible(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ShipmentRequestSummaryRecord], error)
	FindVisibleByID(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		requestID domain.ShipmentRequestID,
	) (ShipmentRequestDetailRecord, bool, error)
	// ListVisibleByDocumentNumber 按单据号（界面上的运单号）在作用域内找委托，逐字比对（ADR-0355 决定十一「可按单据号检索」）。
	// 交回列表而不是单份：调用方要分得出「没有」与「不止一份」，而后者由（租户，单据号）唯一约束担保不出现、不由本签名担保。
	ListVisibleByDocumentNumber(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		number domain.ShipmentDocumentNumber,
	) ([]ShipmentRequestSummaryRecord, error)
	// ListVisibleByIDs 按一组委托标识在作用域内取回概要：别的上下文的页面上出现委托标识时，管理台经它取回运单号
	// （ADR-0355 决定十一）——委托与它的单据号归本上下文，引用方的读模型不复制。作用域外的与查无此标识的同样不出现，
	// 交回的行因此不说明缺的那几份是哪一种。
	ListVisibleByIDs(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		requestIDs []domain.ShipmentRequestID,
	) ([]ShipmentRequestSummaryRecord, error)
}

// AcceptanceReviewQueueRecord 是复核队列上的一行：一份当前停在「等待人工复核」的
// 委托（票 acceptance-review-read-face/01）。概要之外带两样队列要看的东西——最近
// 一次没能推进的处理记录（这份委托此前卡在哪）与复核完成留痕（复核已录完成但还没
// 续办的行照列并标示，出队靠下一轮判断清等待态，不靠读侧折叠）。「停等起点」刻意
// 缺席：未决的一轮不落决定时刻，读面没有它就不上列。
type AcceptanceReviewQueueRecord struct {
	ShipmentRequestSummaryRecord
	HasAttempt              bool
	LastAttemptReason       string
	LastAttemptContinuation string
	LastAttemptedAt         time.Time
	ReviewCompleted         bool
	ReviewAuthority         string
	ReviewReviewer          string
	ReviewEvidence          string
	ReviewCompletedAt       time.Time
}

// AcceptanceReviewQueue 是复核队列查阅的读口。队列的定义就是任务文档上的
// `waitingOn = MANUAL_REVIEW`——那由 Decide 看过全部校验后写下（三个终态转移各自
// 清零），读口照登记过滤，不在读侧重推域判断。
//
// FindVisibleByID 与 ShipmentRequestViews 同签名不是巧合：复核详情复用委托查阅详情
// （审的就是这份委托登记过什么），不另造第二种详情。同一真库适配器同时满足两口。
//
// 排序与列表读口相反：老的在前（先来先审），同刻按委托标识正序；照 ADR-0144 翻页，查询对象由端点按
// AcceptanceReviewQueuePages 解出。
type AcceptanceReviewQueue interface {
	ListAwaitingManualReview(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[AcceptanceReviewQueueRecord], error)
	FindVisibleByID(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		requestID domain.ShipmentRequestID,
	) (ShipmentRequestDetailRecord, bool, error)
}

// CustomerSupplementQueueRecord 是「等待受控补充」队列上的一行：一份当前停在`等待受控补充`
// 的`已提交`委托（ADR-0106 Consequences「等客户补件的都有谁」）。概要之外只带最近一次没能
// 推进的处理记录——这份委托此前卡在哪、续办引用是什么，是运营催客户补件时要看的东西。
// 没有复核完成那组字段：这一格的续办方是客户，续办动作是新提交版本，形成之后任务换代、
// 等待态随之清零，出队靠下一轮判断不靠读侧折叠（与复核队列同一条纪律）。
type CustomerSupplementQueueRecord struct {
	ShipmentRequestSummaryRecord
	HasAttempt              bool
	LastAttemptReason       string
	LastAttemptContinuation string
	LastAttemptedAt         time.Time
}

// CustomerSupplementQueue 是受控补充队列查阅的读口。队列的定义就是投影列上的
// `waitingOn = CUSTOMER_SUPPLEMENT` 且 `state = SUBMITTED`——由 Decide 看过全部校验后写下、
// 由形成新版本与各终态转移改写或清零，读口照登记过滤，不在读侧重推域判断。
//
// 以授权查询作用域为键而不是租户：这一口是查阅读面（客户或运营看「谁在等补件」），与复核
// 队列同属 CONTEXT「授权查询作用域」管辖，作用域外的行答不出——登记续办门那种按租户整批
// 重驱的口不在这里，受控补充的续办由每份委托自己的「新提交版本已形成」信封驱动，不需要
// 扫队列。只有列表一口：详情本就是委托查阅详情（ShipmentRequestViews.FindVisibleByID），
// 接查阅端点的那笔工作要哪几口由它自己拼，这里不预先替它并进来。
//
// 排序与列表读口相反：老的在前（先停的先催），同刻按委托标识正序保证分页可重复。
type CustomerSupplementQueue interface {
	ListWaitingOnCustomerSupplement(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		limit int,
	) ([]CustomerSupplementQueueRecord, error)
}

// RestrictedControlItemRecord 是授权处置队列行上的一项受限控制：种类、判断顺序、受限原因，以及正文登记
// 的失败处置与责任引用（受限项上的采用引用，ADR-0132 决定三、四）。处置角色据责任引用知道这次不通过的
// 责任在谁；本上下文只透出，不据它裁任何事。
type RestrictedControlItemRecord struct {
	Kind               domain.ControlItemKind
	Order              uint32
	Basis              domain.ControlBasisReference
	FailureDisposition domain.ControlFailureDisposition
	Responsibility     domain.ControlResponsibilityReference
}

// AuthorizedDispositionQueueRecord 是「等待授权处置」队列上的一行：一份当前停在`等待授权处置`的`已提交`
// 委托（ADR-0132 决定二「读面照各自的队列开一格」）。概要与最近一次处理记录之外带控制结果标识与逐项受限
// 控制——处置角色选去向要看的正是「哪几项没成立、正文说去向归谁、责任在谁」。没有处置留痕那组字段：
// 处置一记下等待态就转走或清零，这份委托随之出队，出队靠等待态不靠读侧折叠（与另几个队列同一条纪律）。
type AuthorizedDispositionQueueRecord struct {
	ShipmentRequestSummaryRecord
	HasAttempt              bool
	LastAttemptReason       string
	LastAttemptContinuation string
	LastAttemptedAt         time.Time
	ControlResultID         domain.FinancialControlResultID
	RestrictedItems         []RestrictedControlItemRecord
}

// AuthorizedDispositionQueue 是授权处置队列查阅的读口。队列的定义就是投影列上的
// `waitingOn = AUTHORIZED_DISPOSITION` 且 `state = SUBMITTED`（迁移 0021 的部分索引逐字吻合）——由 Decide
// 看过全部校验后写下、由处置命令与各终态转移改写或清零，读口照登记过滤，不在读侧重推域判断。
//
// 受限项取自本版当前采用的那一次控制结果的逐项（与形成决定那一步读的是同一批行），不重读策略正文：
// 处置与责任引用是当时采用的那一版正文说的，正文换版不改队列上已停等的委托看到的东西。
//
// 排序同其余队列：老的在前（先停的先处置），同刻按委托标识正序；照 ADR-0144 翻页，查询对象由端点按
// AuthorizedDispositionQueuePages 解出。Limit 必须为正。
type AuthorizedDispositionQueue interface {
	ListAwaitingAuthorizedDisposition(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[AuthorizedDispositionQueueRecord], error)
}

// OperatorRegistrationQueueRecord 是「等待运营登记」队列上的一行：一份在决定形成之前停在
// `等待运营登记`的`已提交`委托，带的正是重驱接受判断链要的那几样（AdvanceAcceptanceChainCommand
// 的输入）。它不是查阅读面：没有概要、没有处理记录——那些归 ShipmentRequestViews；这里只给续办
// 消费门一份「该重驱谁」的名单（ADR-0094 Decision 四）。
type OperatorRegistrationQueueRecord struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
	DeclaredParcelIDs []domain.DeclaredParcelID
	SubmittedAt       time.Time
}

// Position 是这一行在队列上的位置，下一页从它之后取。
func (record OperatorRegistrationQueueRecord) Position() OperatorRegistrationQueuePosition {
	return OperatorRegistrationQueuePosition{SubmittedAt: record.SubmittedAt, ShipmentRequestID: record.ShipmentRequestID}
}

// OperatorRegistrationQueuePosition 是队列上的一个位置，与排序同列：（提交时刻、委托标识）。零值即从队首取。
//
// 翻页按位置往后取，不每页重读队首：自 ADR-0383 起，「被重驱、仍停着」是常态——一次登记只解得开它管的那几份，其余照旧
// 等。每页重读队首时，比满一页还多的旧委托停着，后面的委托就永远轮不到，哪怕这次登记正是它们等的那一份。
type OperatorRegistrationQueuePosition struct {
	SubmittedAt       time.Time
	ShipmentRequestID domain.ShipmentRequestID
}

// OperatorRegistrationQueue 按租户列出当前停在`等待运营登记`的`已提交`委托，老的在前，同刻按
// 委托标识正序保证分页可重复（ADR-0094 Decision 五）。
//
// 以租户为键而不是授权查询作用域：调用方是「参数已登记」信封的消费门，它代表登记那一侧的运营
// 企业，一次登记解开的是该租户下所有等这份参数的委托，不是某几个客户账户的。作用域读口
// （AcceptanceReviewQueue）那套统一不可见纪律守的是跨作用域存在性泄露，而这一口不出进程。
//
// 队列的定义就是投影列上的 `waitingOn = OPERATOR_REGISTRATION` 且 `state = SUBMITTED`（迁移 0013
// 的部分索引逐字吻合）。等待态由 AwaitOperatorRegistration 在决定之前写下，由 Decide 与各终态
// 转移改写或清零；读口照登记过滤，不在读侧重推。after 之后（不含）取至多 limit 行；Limit 必须为正，判据同
// ShipmentRequestViews。
type OperatorRegistrationQueue interface {
	ListWaitingOnOperatorRegistration(
		ctx context.Context,
		tenant domain.TenantID,
		after OperatorRegistrationQueuePosition,
		limit int,
	) ([]OperatorRegistrationQueueRecord, error)
}

// LabelTransactionInsertOutcome 与 LabelTransactionSaveOutcome 是面单交易写入的两套代数，
// 与委托那两套同形同理（ADR-0031）：`已存在`要回去按重放规则重答，`版本冲突`要重读再重放，
// 两者的恢复动作不同，因此不共用一个集合，也都不译成 error。
//
// 它们与 ShipmentRequest 那两套**不复用同一个类型**：面单交易是独立聚合（ADR-0084 决定一），
// 共用类型会让某天其中一侧多一格取值时另一侧被迫接受一个它答不出的答案。
type LabelTransactionInsertOutcome uint8

const (
	LabelTransactionInsertOutcomeInvalid LabelTransactionInsertOutcome = iota
	LabelTransactionInserted
	LabelTransactionAlreadyExists
)

func (outcome LabelTransactionInsertOutcome) String() string {
	switch outcome {
	case LabelTransactionInserted:
		return "INSERTED"
	case LabelTransactionAlreadyExists:
		return "ALREADY_EXISTS"
	default:
		return ""
	}
}

type LabelTransactionSaveOutcome uint8

const (
	LabelTransactionSaveOutcomeInvalid LabelTransactionSaveOutcome = iota
	LabelTransactionSaved
	LabelTransactionRevisionConflict
)

func (outcome LabelTransactionSaveOutcome) String() string {
	switch outcome {
	case LabelTransactionSaved:
		return "SAVED"
	case LabelTransactionRevisionConflict:
		return "REVISION_CONFLICT"
	default:
		return ""
	}
}

// LabelTransactionSaveResult 是 Save 的答复：结果格连同**落库后的版本**（票 lc/35 收 lc/26 评审 Standards 那条）。
// 聚合本体上的版本是读出时那一代，转移不动它；写回落成哪一代由仓储在写那一刻定——写后动作（判断意图入队）
// 要引用的正是落成的那一代，所以由仓储说出来，不让应用层拿「+1」复述一条只在仓储头注里承诺过的约定。
// Revision 只在 LabelTransactionSaved 那一格有意义；版本冲突时手上那份已经陈旧，没有落成的版本可交。
type LabelTransactionSaveResult struct {
	Outcome  LabelTransactionSaveOutcome
	Revision int64
}

// LabelTransactionRepository 以（租户 + 面单交易标识）为键存储面单交易聚合。
//
// 键不含来源身份，也不含委托：覆盖包裹可以跨委托（ADR-0084 决定一），拿委托的来源身份作键
// 会让一笔跨委托交易无处安放。Insert 与 Save 分开的理由同委托仓储：建立只发生一次，结果与
// 后续动作是在既有交易上推进。Save 的预期版本由聚合自己携带（`transaction.Revision()`），落成的版本由
// Save 的答复带回（LabelTransactionSaveResult）。
//
// **本口今天没有生产写入方，这是设计而不是欠账**：写入方是渠道适配器，而首发基线明写「独立
// 面单渠道服务不进入首发生产」。机制先立起来，墙降那天写编排对着的不是一张裸表。
type LabelTransactionRepository interface {
	FindByID(
		ctx context.Context,
		tenant domain.TenantID,
		transactionID domain.LabelTransactionID,
	) (domain.LabelTransaction, bool, error)
	Insert(ctx context.Context, transaction domain.LabelTransaction) (LabelTransactionInsertOutcome, error)
	Save(ctx context.Context, transaction domain.LabelTransaction) (LabelTransactionSaveResult, error)
}

// LabelTransactionsByParcelView 按包裹取回其**全部**相关面单交易——首笔、重试、替代、换单，以及
// 违反截断边界的边界后交易，一笔不筛（CONTEXT：「任何已经实际形成且归属该包裹的面单结果都必须
// 参与终局判断」）。它是包裹终局跨交易判断（JudgeLabelServiceFinal）的读口：按交易标识取一笔的
// FindByID 答不出「这个包裹还关联着哪些交易」。空切片是诚实答案——没有过任何交易。
//
// 与 LabelTransactionRepository 分名：读方拿到的是聚合本体（判断要读结果、定案与后续动作），但不
// 该拿到 Insert/Save。
type LabelTransactionsByParcelView interface {
	ListByCoveredParcel(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.DeclaredParcelID,
	) ([]domain.LabelTransaction, error)
}

// LabelValidityRuleView 按「接受时固定的有效期规则」判一笔交易上该包裹的成功面单结果是否已
// 不可逆失效（CONTEXT：「自然失效必须来自渠道确认或接受时固定的有效期规则」；关闭路径的
// 终局服务结果要求「已有成功结果均已成功作废或依据接受时固定的规则不可逆失效」）。
//
// 第二个返回值为 false 即规则未配置——那是实例半边：没有规则就没有失效，那笔成功照常阻止终局，
// 不按墙钟推算过期。依赖调不通作为错误返回。
type LabelValidityRuleView interface {
	JudgeLabelLapsed(
		ctx context.Context,
		tenant domain.TenantID,
		transaction domain.LabelTransaction,
		parcel domain.DeclaredParcelID,
		asOf time.Time,
	) (bool, bool, error)
}

// LabelTransactionParcelRow 是读面上「交易 × 包裹」那一行（ADR-0084 决定七：页面行粒度在
// 读侧由快照摊开）。每件覆盖包裹恒有一行，结果未回时也在——覆盖范围是建立即固定的事实，
// 结果回来与否不改变「这笔交易覆盖了它」。
//
// HasResult 因此必须与 Accepted 分开：结果未回的一行 Accepted 为零值，而零值读作「未受理」
// 就是把「还没有结果」当成失败处理，与 CONTEXT 禁止的「结果不确定按失败处理」是同一个错，
// 只是错在读面这一侧。两层结果照搬不折算，也不互推——CONTEXT 明写「部分成功、部分失败或
// 不同作废范围不得压缩成一个无法解释的通用状态」。
type LabelTransactionParcelRow struct {
	Parcel     domain.DeclaredParcelID
	HasResult  bool
	Accepted   bool
	Identifier string
	Reason     string
	// FollowUpKinds 是作用到本件包裹的后续动作种类，按追加顺序；整笔范围的动作作用于每一件，
	// 因此也出现在这里。它与 Accepted 并列而不改写它：渠道作废与「当初有没有被受理」是两件事。
	FollowUpKinds []domain.FollowUpActionKind
	// ContinuedAttemptOpen 是**包裹级**继续尝试判断，按 CONTEXT「只由有效的关闭、重开决定
	// 及当前有效终局结果派生」由登记册聚合的 Judge 现算，不是存下来的状态。读面把它与
	// ContinuedAttemptDecided 并列交出：「开放」既可能是有人作过决定后重开，也可能是根本没有人
	// 作过决定——两者在这一个布尔上长得一样，读的人要分得开。
	ContinuedAttemptOpen bool
	// ContinuedAttemptDecided 说这件包裹的继续尝试决定登记册里**有没有任何决定**（CONTEXT
	// 「没有人作过决定」那一句的载体）。为假时 ContinuedAttemptOpen 的开放只来自「无生效关闭且无
	// 当前有效终局」，不来自任何人的判断。
	ContinuedAttemptDecided bool
	// Shipment 是这一件所在的那票已接受的委托；不在任何一票里即 HasShipment 为假。
	Shipment    ParcelShipment
	HasShipment bool
	// Manifest 是列着这张面单、没被拒绝的那张交接清单，没列过即空。Manifestable 说它还能不能列进一张清单：受理了没作废没被替代、
	// 没列在别的清单上，这一件也还在走。
	Manifest     string
	Manifestable bool
}

// LabelTransactionRecord 是面单交易查阅的一笔。
type LabelTransactionRecord struct {
	TransactionID          domain.LabelTransactionID
	State                  domain.LabelTransactionState
	Finalized              bool
	ChannelAccount         string
	AccountHolder          string
	ServiceProvider        string
	SettlementCounterparty string
	Contract               string
	Rate                   string
	ResponsibilityBasis    string
	EstablishedAt          time.Time
	SubmittedAt            time.Time
	ResultObservedAt       time.Time
	PriorTransactionID     string
	PriorLinkKind          domain.LabelTransactionLinkKind
	Parcels                []LabelTransactionParcelRow
	// Documents 挂在交易级而不是包裹行上（ADR-0092 决定一）：一份批粒度件覆盖多件包裹，
	// 挂到包裹行就等于把它复制成 N 行，而那正是端口形状当初拒绝的「拆成假的逐件」——复制
	// 之后没有任何东西说得出这 N 行其实是同一张纸。要按包裹看，从每一行自带的覆盖范围过滤。
	Documents []LabelTransactionDocumentRow
	// ManualEntries 是这笔交易上由人经手的那两步的留痕，按录入时刻排；择优建立与连接器交来的结果没有这一条。
	ManualEntries []ManualLabelEntry
}

// LabelTransactionDocumentRow 是读面上的一条载荷记录。
//
// 顺序即追加顺序，**不要取最后一条**：重打产生的新件与被替换的旧件在时间上相邻而在业务上
// 不同，要哪一份得按业务规则挑（ADR-0092 决定三）。
//
// 这里没有定位符。读面回答的是「有没有这份件、它是什么、本体拿不拿得到」；本体在哪是存放
// 端口的事，把存放地址摊到查阅面上，等于让查阅面替存放方作证。
type LabelTransactionDocumentRow struct {
	Role           string
	Format         string
	Granularity    domain.LabelDocumentGranularity
	CoveredParcels []domain.DeclaredParcelID
	Digest         string
	// BodyStored 派生自定位符在不在，不是存下来的一格。为真时本体在 LabelDocumentStore 里、按 Digest 取得回；
	// 为假是「收到过、没处放」——两者是两件事，读面不把前者画成后者。
	BodyStored bool
	ObservedAt time.Time
}

// LabelTransactionViews 是面单交易查阅的读口。
//
// 签名收读作用域：客户账户不是交易的维度——覆盖包裹可以跨委托，把一笔跨客户的交易归给其中一个客户是错的（ADR-0084
// 决定七）——所以作用域按客户账户收窄时按件切：有看得见的件的交易才列出来，每笔只带看得见的件（ADR-0385）。租户维照
// ADR-0003 的隔离边界照常在。
//
// 翻页、排序与筛选照 ADR-0144（票 catalogue-read-pagination-rollout/02）：查询对象由端点按 LabelTransactionPages 解出，
// 读口答「本页交易 + 下一游标 + 总数」。
type LabelTransactionViews interface {
	ListLabelTransactions(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[LabelTransactionRecord], error)
}

// AcceptanceJudgmentRecorder 把一个已采用的判断记到它所推进的那份委托的接受判断任务上。
//
// RecordProcessingAttempt 记的是没能推进的那一轮。用例要求任务「追加判断与处理尝试」两样
// 都留：只留成功的判断，一份卡了十轮的委托看起来会和刚建单的一模一样。
// 四个方法都收租户，理由与 RecordedJudgmentReader 同一条：委托标识的唯一性按租户圈定。
//
// 两类判断还收提交版本：判断是对某一版内容作出的，任务随版本重立（ADR-0045），记下它属于哪一版，
// 读口才能只把当前版本的判断交给形成决定那一步。处理尝试同样收版本：尝试不参与决定，但委托详情的
// 「上次处理」读的是当前这一版任务最近的一条（ADR-0383 决定四），续办引用的派生虽含版本，却是摘要、
// 读不回来。采用解析不收——每轮按版本重解、后写覆盖。
type AcceptanceJudgmentRecorder interface {
	RecordReachabilityJudgment(
		ctx context.Context,
		tenant domain.TenantID,
		requestID domain.ShipmentRequestID,
		version domain.SubmissionVersionID,
		judgment domain.ReachabilityJudgment,
	) error
	// ReplaceReachabilityJudgment 把形成决定那一步重判得来的判断记到任务上，顶替 superseded 那一份。
	// 重判与原判同版本、同成员、同时点、同解析，追加会撞上「权威重放保留先到者」，被推翻的那一份就
	// 一直留在读口上。已顶替过的再来一次是重放，不报错；那一行已被别的判断顶替则报错。
	ReplaceReachabilityJudgment(
		ctx context.Context,
		tenant domain.TenantID,
		requestID domain.ShipmentRequestID,
		version domain.SubmissionVersionID,
		superseded domain.ReachabilityJudgmentID,
		judgment domain.ReachabilityJudgment,
	) error
	RecordFinancialControlResult(
		ctx context.Context,
		tenant domain.TenantID,
		requestID domain.ShipmentRequestID,
		version domain.SubmissionVersionID,
		result domain.FinancialControlResult,
	) error
	RecordProcessingAttempt(
		ctx context.Context,
		tenant domain.TenantID,
		requestID domain.ShipmentRequestID,
		version domain.SubmissionVersionID,
		attempt domain.ProcessingAttempt,
	) error
	// RecordAdoptedCommercialResolution 记下本轮采用的那次商业解析，供提交决定前按它重解。
	//
	// 它与三个判断记录方法分开：解析在任何一项判断之前就被采用，两类判断也共用同一次解析，
	// 挂到某一个判断的记录上会让另一类判断的轮次看起来没有采用过依据。重复记录同一标识是
	// 幂等的——一份委托的多轮判断本就该采用同一次解析。
	//
	// 记入不同标识时以后写的为准。决定期的提交前重解会采用新的一次解析并再记一次，若不覆盖，
	// 下一轮读回的就是已被取代的那次，重校会对着陈旧依据做。
	RecordAdoptedCommercialResolution(
		ctx context.Context,
		tenant domain.TenantID,
		requestID domain.ShipmentRequestID,
		resolution domain.CommercialResolutionID,
	) error
}

// ContinuedAttemptRegisterInsertOutcome 与 ContinuedAttemptRegisterSaveOutcome 是`面单继续尝试
// 决定`登记册写入的两套代数，形照面单交易那一对（ADR-0031）：`已存在`要回去读那一册再重放，
// `版本冲突`要重读再重放，恢复动作不同，因此不共用一个集合，也都不译成 error。
//
// 不复用 LabelTransaction 那两个类型，理由与那一对不复用委托的相同：登记册是另一个聚合（键为
// 租户 + 包裹），共用类型会让某天其中一侧多一格取值时另一侧被迫接受一个它答不出的答案。
type ContinuedAttemptRegisterInsertOutcome uint8

const (
	ContinuedAttemptRegisterInsertOutcomeInvalid ContinuedAttemptRegisterInsertOutcome = iota
	ContinuedAttemptRegisterInserted
	ContinuedAttemptRegisterAlreadyExists
)

func (outcome ContinuedAttemptRegisterInsertOutcome) String() string {
	switch outcome {
	case ContinuedAttemptRegisterInserted:
		return "INSERTED"
	case ContinuedAttemptRegisterAlreadyExists:
		return "ALREADY_EXISTS"
	default:
		return ""
	}
}

type ContinuedAttemptRegisterSaveOutcome uint8

const (
	ContinuedAttemptRegisterSaveOutcomeInvalid ContinuedAttemptRegisterSaveOutcome = iota
	ContinuedAttemptRegisterSaved
	ContinuedAttemptRegisterRevisionConflict
)

func (outcome ContinuedAttemptRegisterSaveOutcome) String() string {
	switch outcome {
	case ContinuedAttemptRegisterSaved:
		return "SAVED"
	case ContinuedAttemptRegisterRevisionConflict:
		return "REVISION_CONFLICT"
	default:
		return ""
	}
}

// ContinuedAttemptRegisterRepository 以（租户 + 包裹）为键存储`面单继续尝试决定`登记册。
//
// 键是包裹而不是面单交易：CONTEXT 把决定定义为「针对明确包裹当前完整面单服务范围形成」，一个
// 包裹可关联多笔重试、替代、作废或换单交易，挂在交易上会让同一个包裹在不同交易下各有一套关闭
// 状态。键也不含委托：覆盖包裹可以跨委托（ADR-0084 决定一）。
//
// Insert 与 Save 分开，理由同面单交易仓储：开册只发生一次，决定是在既有册上追加。Save 的预期
// 版本由聚合自己携带（`register.Revision()`）。否定的 FindByParcel 只回 false，不区分「没开过册」
// 与「属于另一个租户」——区分它们等于泄露其他租户下是否存在该包裹。
//
// 生产写入方是 FormContinuedAttemptDecisionHandler（票 label-channel/30）：形成关闭或重开决定的命令口先过
// party-commercial 的授权规则校验（CONTEXT「形成关闭或重开决定时仍须重新校验当前角色与客户授权」，
// 经 ContinuedAttemptDecisionAuthorizer），再开册或读回、Append、Insert / Save。票 label-channel/10 立的是册、
// 端口、持久化与读面派生四层，写面落地那天对着的不是一张裸表。
type ContinuedAttemptRegisterRepository interface {
	FindByParcel(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.DeclaredParcelID,
	) (domain.ContinuedAttemptRegister, bool, error)
	Insert(ctx context.Context, register domain.ContinuedAttemptRegister) (ContinuedAttemptRegisterInsertOutcome, error)
	Save(ctx context.Context, register domain.ContinuedAttemptRegister) (ContinuedAttemptRegisterSaveOutcome, error)
}

// ContinuedAttemptRegisterView 是登记册的只读半边：包裹终局的跨交易判断要读它派生`受控关闭`
// 与作为证据的那份生效关闭，但不该拿到开册与追加的写口。同一个适配器两个接口都满足。
type ContinuedAttemptRegisterView interface {
	FindByParcel(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.DeclaredParcelID,
	) (domain.ContinuedAttemptRegister, bool, error)
}
