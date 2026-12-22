// Package ports 定义 transport-fulfillment 应用层与外界的边界。领域包不依赖 HTTP/pgx
// 的纪律与其余上下文一致。
package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

type Clock interface {
	Now() time.Time
}

// PickupAttemptKey 是一次尝试来源提交的幂等键：同一来源身份和内容返回已有处理结果
// （UC-TF-002「同一尝试来源身份和内容返回已有结果；同一身份不同内容形成冲突」）。
type PickupAttemptKey struct {
	TenantID domain.TenantID
	SourceID string
}

// PickupAttemptRecord 是一次尝试提交越过提交边界留下的东西：尝试本体、逐对象结果与
// 成功对象的场外揽收。失败与拒收对象只出现在 Results 里——Pickups 只收真正取得控制的
// 对象，「失败结果不制造实际履约段」在记录形状上就成立。
type PickupAttemptRecord struct {
	Key           PickupAttemptKey
	ContentDigest string
	Attempt       domain.FulfillmentAttempt
	Results       []domain.AttemptObjectResult
	Pickups       []domain.OffsitePickup
	RecordedAt    time.Time
}

type PickupSaveOutcome uint8

const (
	PickupSaveOutcomeInvalid PickupSaveOutcome = iota
	PickupSaved
	PickupAlreadyRecorded
)

// PickupAttemptStore 按幂等键找回并保存尝试提交（写入代数同 ADR-0031：并发落败读回
// 赢家，不覆盖）。
type PickupAttemptStore interface {
	FindByKey(ctx context.Context, key PickupAttemptKey) (PickupAttemptRecord, bool, error)
	Save(ctx context.Context, record PickupAttemptRecord) (PickupSaveOutcome, error)
}

// PickupIdentityFactory 签发揽收结果版本。逐成功对象签发：来源更正形成新版本不覆盖
// 本版，parcel-shipment 的采用判断按版本幂等。
type PickupIdentityFactory interface {
	NextPickupResultVersion(ctx context.Context) (domain.PickupResultVersion, error)
}

// OffsitePickupHandoffIntent 把已提交的对象级揽收交给 parcel-shipment 判断有效网络
// 收寄（UC-TF-002 步骤 6A）。意图由幂等键认领，重放重发同一份（ADR-0043 同款纪律）；
// 没有成功对象的记录没有可交的东西，不产生意图。
type OffsitePickupHandoffIntent struct {
	Record PickupAttemptRecord
}

// OffsitePickupHandoff 由 OutboxOffsitePickupHandoff 实现：意图与尝试提交同一事务入队。
type OffsitePickupHandoff interface {
	HandOffOffsitePickup(ctx context.Context, intent OffsitePickupHandoffIntent) error
}

// DeliveryAttemptView 按（尝试、对象）取回派送尝试与该对象**当前有效**的结果供交付生效、交付门禁读数与失败尝试费引用：
// 待确认那一格若已凭同一次上门的后补来源更正成确定结果，读到的是更正出来的那一格，没更正的仍是首次提交的那一格。
// found=false 表示指名的尝试/对象结果不存在——指错是提交矛盾，不是等谁。
type DeliveryAttemptView interface {
	LoadDeliveryResult(
		ctx context.Context,
		tenant domain.TenantID,
		attempt domain.AttemptReference,
		object domain.CarriedObjectReference,
	) (domain.FulfillmentAttempt, domain.DeliveryAttemptResult, bool, error)
}

// EffectiveDeliveryKey 是交付生效的幂等键：同一（租户+对象+尝试）的生效交付只登
// 一次，重放返回原版本；POD 更正走更正入口换版本，不在首登处顶替。
type EffectiveDeliveryKey struct {
	TenantID domain.TenantID
	Object   domain.CarriedObjectReference
	Attempt  domain.AttemptReference
}

// EffectiveDeliveryRecord 是一次交付生效越过提交边界留下的东西。更正后记录携带新
// 版本，版本链在 EffectiveDelivery 本体上（Corrects 回指前版）。
type EffectiveDeliveryRecord struct {
	Key           EffectiveDeliveryKey
	ContentDigest string
	Delivery      domain.EffectiveDelivery
	RecordedAt    time.Time
	// Revocation 在场即这份签收已撤销：不再算作有效交付，也不能再更正。
	Revocation *DeliveryRevocation
}

type DeliverySaveOutcome uint8

const (
	DeliverySaveOutcomeInvalid DeliverySaveOutcome = iota
	DeliverySaved
	DeliveryAlreadyRegistered
)

// EffectiveDeliveryStore 按幂等键找回并保存交付生效（写入代数同 ADR-0031）。
// Supersede 只在记录指名的前版仍是当前版时落更正版本：false 表示它此刻已不是当前版（含没有任何登记）。
type EffectiveDeliveryStore interface {
	FindByKey(ctx context.Context, key EffectiveDeliveryKey) (EffectiveDeliveryRecord, bool, error)
	// FindByKeyAndVersion 取回指名的那一代，不问它是不是当前版。POD 更正只把旧行翻成
	// 历史、不删除，因此按版本读得回；消费方每份信封代表一代，按当前版读会让更正之前
	// 入队的那一份也读成更正后那一代。
	FindByKeyAndVersion(
		ctx context.Context,
		key EffectiveDeliveryKey,
		version domain.DeliveryResultVersion,
	) (EffectiveDeliveryRecord, bool, error)
	Save(ctx context.Context, record EffectiveDeliveryRecord) (DeliverySaveOutcome, error)
	Supersede(ctx context.Context, record EffectiveDeliveryRecord) (bool, error)
}

// DeliveryIdentityFactory 签发交付结果版本。首登与更正各签新版：更正版本回指前版，
// 原版本不删。
type DeliveryIdentityFactory interface {
	NextDeliveryResultVersion(ctx context.Context) (domain.DeliveryResultVersion, error)
}

// EffectiveDeliveryHandoffIntent 把交付生效交给 parcel-shipment 终局判断消费（既有
// DeliveryOutcomeAdapter 的上游）。意图由幂等键认领，重放重发同一份（ADR-0043）。
type EffectiveDeliveryHandoffIntent struct {
	Record EffectiveDeliveryRecord
}

// EffectiveDeliveryHandoff 由 OutboxEffectiveDeliveryHandoff 实现：意图与交付登记同一
// 事务入队。
type EffectiveDeliveryHandoff interface {
	HandOffEffectiveDelivery(ctx context.Context, intent EffectiveDeliveryHandoffIntent) error
}

// OffsitePickupKey 是揽收登记的幂等键：同一（租户+对象+尝试）的揽收只登一次，重放
// 返回原版本；来源更正走新版本，不在首登处顶替。
type OffsitePickupKey struct {
	TenantID domain.TenantID
	Object   domain.CarriedObjectReference
	Attempt  domain.AttemptReference
}

// OffsitePickupRecord 是一次揽收登记越过提交边界留下的东西。
type OffsitePickupRecord struct {
	Key           OffsitePickupKey
	ContentDigest string
	Pickup        domain.OffsitePickup
	RecordedAt    time.Time
}

type OffsitePickupSaveOutcome uint8

const (
	OffsitePickupSaveOutcomeInvalid OffsitePickupSaveOutcome = iota
	OffsitePickupSaved
	OffsitePickupAlreadyRegistered
)

// OffsitePickupRegistry 按幂等键找回并保存对象级揽收（写入代数同 ADR-0031）。
type OffsitePickupRegistry interface {
	FindByKey(ctx context.Context, key OffsitePickupKey) (OffsitePickupRecord, bool, error)
	Save(ctx context.Context, record OffsitePickupRecord) (OffsitePickupSaveOutcome, error)
}

// OffsitePickupRegistrationIntent 把对象级揽收交给 parcel-shipment 采认（既有
// OffsitePickupAdapter 的上游，UC-PS-003 揽收源链）。意图由幂等键认领，重放重发
// 同一份（ADR-0043）。
type OffsitePickupRegistrationIntent struct {
	Record OffsitePickupRecord
}

// OffsitePickupRegistrationHandoff 由 OutboxOffsitePickupRegistrationHandoff 实现：意图
// 与揽收登记同一事务入队。
type OffsitePickupRegistrationHandoff interface {
	HandOffOffsitePickupRegistration(ctx context.Context, intent OffsitePickupRegistrationIntent) error
}

// TransportHandoverKey 是交接判断登记的幂等键：判断版本由裁决过程指名，同一
// （租户+对象+范围+版本）只登一次；更正是新版本新登记，版本链在本体上回指。
type TransportHandoverKey struct {
	TenantID domain.TenantID
	Object   domain.CarriedObjectReference
	Scope    domain.HandoverScopeReference
	Version  domain.HandoverResultVersion
}

// TransportHandoverRecord 是一次交接判断登记越过提交边界留下的东西。
type TransportHandoverRecord struct {
	Key           TransportHandoverKey
	ContentDigest string
	Handover      domain.TransportHandover
	RecordedAt    time.Time
	// SegmentDeclaration 是登记方随这一版声明的进段去处（ADR-0307 决定二）。它不是交接内容：不进摘要、不比对，同键重放
	// 换了声明照答重放，在册的仍是先到的那一份。更正照前版承继，命令里没有这三格。
	SegmentDeclaration HandoverSegmentDeclaration
}

// HandoverSegmentDeclaration 是首登命令里段、计划段与段服务动作三格的原样留存，空串即没有声明。
//
// 存原串而不是领域值：进段那道门（enterFulfillmentSegment）对坏串、未知服务动作词各有答法，前版没转出控制、日后由更正
// 带对象进段时，要与首登即为`已交接`时同一道门、同一份输入、同一个答复（ADR-0307 决定一）。只有带 NUL 的串存不下，
// 登记时就答未受理。
type HandoverSegmentDeclaration struct {
	Segment        string
	PlannedSegment string
	ServiceAction  string
}

type HandoverSaveOutcome uint8

const (
	HandoverSaveOutcomeInvalid HandoverSaveOutcome = iota
	HandoverSaved
	HandoverAlreadyRegistered
)

// TransportHandoverRegistry 按幂等键找回并保存交接判断（写入代数同 ADR-0031）。
//
// 更正链线性，一版最多被更正一次（票 tf-face-algebra/07）：FindSuccessor 按前版的键交回回指它的那一版；Save 撞上
// 「前版已有后继」与撞上主键同答已登记。
type TransportHandoverRegistry interface {
	FindByKey(ctx context.Context, key TransportHandoverKey) (TransportHandoverRecord, bool, error)
	FindSuccessor(ctx context.Context, predecessor TransportHandoverKey) (TransportHandoverRecord, bool, error)
	Save(ctx context.Context, record TransportHandoverRecord) (HandoverSaveOutcome, error)
}

// HandoverScopeView 列出一个交接范围内已登记的交接判断，供汇总派生。
//
// 与 TransportHandoverRegistry 分开而不是给它加一个方法：那个口是写侧的幂等存取，
// 这里要的是按范围的只读列举，两者的实现者可以是同一个类型但契约不同。分开还有一个
// 现实理由——往既有接口加方法会打断所有实现者，属「会让旧调用点对不上」的那一类。
//
// 空范围答空列表且不报错：「这个范围还没有交接」与「读不回来」是两种答案，调用方据以
// 选择的恢复动作不同，合并成一个就把它们的区别交给了调用方去猜。汇总本身不在这里派生
// ——那是 domain.SummarizeHandovers 的事，本口只交回成员。
type HandoverScopeView interface {
	ListByScope(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		scope domain.HandoverScopeReference,
	) ([]TransportHandoverRecord, error)
}

// TransportHandoverRegistrationIntent 把交接判断交给下游消费：一份意图，消费方自分
// ——node-operations 的控制转移只认得出 TransferOutBasis 的已交接，network-routing
// 以 TransportHandoverControl 证据种类触发重判；拒收与待确认同样是它们要看的事实。
type TransportHandoverRegistrationIntent struct {
	Record TransportHandoverRecord
}

// TransportHandoverRegistrationHandoff 由 OutboxTransportHandoverRegistrationHandoff
// 实现：意图与交接登记同一事务入队。
type TransportHandoverRegistrationHandoff interface {
	HandOffTransportHandover(ctx context.Context, intent TransportHandoverRegistrationIntent) error
}

// TransportCommissionKey 是运输委托的幂等键：同一委托标识只提交一次，重放返回原委托。
type TransportCommissionKey struct {
	TenantID   domain.TenantID
	Commission domain.TransportCommissionReference
}

// TransportCommissionRecord 是一次委托提交越过提交边界留下的东西。取消与开始改变
// 状态时以 Replace 换值——历史动作都在本体上（Cancelled/TransportStarted）。
//
// SubmittedBy 是经运营决定口提交这份委托的操作者（ADR-0303）：操作证据，与登记时刻同属出处，不进内容摘要也不进委托
// 本体——重放与冲突只比 ContentDigest，协议核对与取消、开始的门都读不到它。Replace 不改它：取消与开始各是另一种决定。
// 可缺：规则生效之前提交的委托没有它。
type TransportCommissionRecord struct {
	Key           TransportCommissionKey
	ContentDigest string
	Commission    domain.TransportCommission
	RecordedAt    time.Time
	SubmittedBy   domain.RegistrantReference
	// CancelledBy 是经运营决定口取消这份委托的操作者（ADR-0303 复核记录）：与 SubmittedBy 同一待遇，只进审计。取消那一次
	// Replace 才写它；开始是段采用带出的转换，不是一位操作者的决定，Replace 开始时不碰它。可缺。
	CancelledBy domain.RegistrantReference
	// DocumentNumber 是委托进入已提交时取得的单据号，或没有号的原因（ADR-0355）。不进内容摘要，Save 不写它——号在委托
	// 落库之后、同一事务里经 TransportCommissionNumbers 记下；Replace 也不碰它，换版、取消、开始都不换号。
	DocumentNumber domain.DocumentNumbering
}

type CommissionSaveOutcome uint8

const (
	CommissionSaveOutcomeInvalid CommissionSaveOutcome = iota
	CommissionSaved
	CommissionAlreadyRegistered
)

// TransportCommissionStore 按幂等键找回并保存运输委托（写入代数同 ADR-0031）。
// Replace 只在已有登记上落状态转换（取消/开始）：found=false 表示没有可转换的委托。
type TransportCommissionStore interface {
	FindByKey(ctx context.Context, key TransportCommissionKey) (TransportCommissionRecord, bool, error)
	Save(ctx context.Context, record TransportCommissionRecord) (CommissionSaveOutcome, error)
	Replace(ctx context.Context, record TransportCommissionRecord) (bool, error)
}

// BookingKey 是订舱申请的幂等键。
type BookingKey struct {
	TenantID domain.TenantID
	Booking  domain.BookingReference
}

// BookingRecord 是一次订舱申请越过提交边界留下的东西。
//
// SubmittedBy 与 CancelledBy 是经运营决定口提交、取消这次订舱的操作者（ADR-0303 复核记录）：操作证据，与登记时刻同属出处，
// 不进内容摘要也不进订舱本体——重放与冲突只比 ContentDigest，取消的各道门读不到它们。可缺：规则生效之前落下的订舱没有。
type BookingRecord struct {
	Key           BookingKey
	ContentDigest string
	Booking       domain.BookingRequest
	RecordedAt    time.Time
	SubmittedBy   domain.RegistrantReference
	CancelledBy   domain.RegistrantReference
	// DocumentNumber 是订舱申请登记时取得的单据号，或没有号的原因（ADR-0355），待遇同委托那一格：Save 不写它，订舱落库
	// 之后同一事务里经 BookingNumbers 记下，取消不碰它。
	DocumentNumber domain.DocumentNumbering
}

type BookingSaveOutcome uint8

const (
	BookingSaveOutcomeInvalid BookingSaveOutcome = iota
	BookingSaved
	BookingAlreadyRegistered
)

// BookingStore 按幂等键找回并保存订舱申请（写入代数同 ADR-0031）。
type BookingStore interface {
	FindByKey(ctx context.Context, key BookingKey) (BookingRecord, bool, error)
	Save(ctx context.Context, record BookingRecord) (BookingSaveOutcome, error)
}

// BookingAnswerRecord 是承运方对订舱的一份答复。一次订舱至多一份定局答复，定局之前可以有一份候补（BookingAnswerLedger）；
// 答复不可覆盖——已接受的订舱不能再被拒绝，定局之后连撤回也不接；要变只能由运营取消订舱再新订（订舱已被运输开始消耗的取消不了，ADR-0204 决定三）。
type BookingAnswerRecord struct {
	Key           BookingKey
	ContentDigest string
	Acceptance    domain.CarrierAcceptance
	RecordedAt    time.Time
}

type BookingAnswerSaveOutcome uint8

const (
	BookingAnswerSaveOutcomeInvalid BookingAnswerSaveOutcome = iota
	BookingAnswerSaved
	BookingAlreadyAnswered
)

// BookingAnswerStore 按订舱键找回并保存承运应答（写入代数同 ADR-0031）。FindByKey 交这次订舱当前的那一份，选法见
// domain.CurrentCarrierAcceptance；名下答复凑不成一段答复史时答包着 domain.ErrBookingAnswersInconsistent 的错误。
type BookingAnswerStore interface {
	FindByKey(ctx context.Context, key BookingKey) (BookingAnswerRecord, bool, error)
	Save(ctx context.Context, record BookingAnswerRecord) (BookingAnswerSaveOutcome, error)
}

// TransportCommissionIntent 是「委托已提交」的发布意图，信封只带（租户+委托）引用。今天没有
// 消费者（ADR-0066 缓接，ADR-0202 决定六）；供应商成本的来源是运输收费发生项，不是委托。意图由
// 幂等键认领，重放重发同一份。
type TransportCommissionIntent struct {
	Record TransportCommissionRecord
}

// TransportCommissionHandoff 由 OutboxTransportCommissionHandoff 实现：意图与委托提交
// 同一事务入队。
type TransportCommissionHandoff interface {
	HandOffTransportCommission(ctx context.Context, intent TransportCommissionIntent) error
}

// AlternateJourneyKey 是替代/退运旅程的幂等键：同一（原旅程+目的+处置依据）只开一条
// 新旅程——同一处置决定不开两条替代旅程。
type AlternateJourneyKey struct {
	TenantID domain.TenantID
	Original domain.JourneyReference
	Purpose  domain.JourneyPurpose
	Basis    domain.DispositionBasisReference
}

// AlternateJourneyRecord 是一次旅程启动越过提交边界留下的东西。
type AlternateJourneyRecord struct {
	Key           AlternateJourneyKey
	ContentDigest string
	Journey       domain.AlternateJourney
	RecordedAt    time.Time
	// StartedBy 是经运营决定口启动这条旅程的操作者（ADR-0303 的待遇）：操作证据，与登记时刻同属出处，
	// 不进内容摘要，重放与冲突比对、任何门都不读它。派发进程等不经该口形成的行留空。
	StartedBy domain.RegistrantReference
}

type AlternateJourneySaveOutcome uint8

const (
	AlternateJourneySaveOutcomeInvalid AlternateJourneySaveOutcome = iota
	AlternateJourneySaved
	AlternateJourneyAlreadyStarted
)

// AlternateJourneyStore 按幂等键找回并保存替代/退运旅程（写入代数同 ADR-0031）。
type AlternateJourneyStore interface {
	FindByKey(ctx context.Context, key AlternateJourneyKey) (AlternateJourneyRecord, bool, error)
	Save(ctx context.Context, record AlternateJourneyRecord) (AlternateJourneySaveOutcome, error)
}

// AlternateJourneyIntent 是旅程启动的发布意图。重放重发同一份（ADR-0043）。
type AlternateJourneyIntent struct {
	Record AlternateJourneyRecord
}

// DispositionExecutionHandoff 把监管来路的旅程交给 customs-compliance 作处置执行
// 事实源（CC 处置执行核对的上游）。只有 RegulatoryOrigin 的旅程走这条链。
type DispositionExecutionHandoff interface {
	HandOffDispositionExecution(ctx context.Context, intent AlternateJourneyIntent) error
}

// ExceptionJourneyHandoff 把旅程启动交给 visibility-exception 异常链——监管与非监管
// 来路都要让异常侧看见。
type ExceptionJourneyHandoff interface {
	HandOffExceptionJourney(ctx context.Context, intent AlternateJourneyIntent) error
}

// ScheduleKey 是班次的幂等键：同一班次标识只建一次。
type ScheduleKey struct {
	TenantID domain.TenantID
	Schedule domain.ScheduleReference
}

// ScheduleRecord 是一次班次建立越过提交边界留下的东西。
type ScheduleRecord struct {
	Key           ScheduleKey
	ContentDigest string
	Schedule      domain.TransportSchedule
	RecordedAt    time.Time
}

type ScheduleSaveOutcome uint8

const (
	ScheduleSaveOutcomeInvalid ScheduleSaveOutcome = iota
	ScheduleSaved
	ScheduleAlreadyEstablished
)

// TransportScheduleStore 按幂等键找回并保存班次（写入代数同 ADR-0031）。
type TransportScheduleStore interface {
	FindByKey(ctx context.Context, key ScheduleKey) (ScheduleRecord, bool, error)
	Save(ctx context.Context, record ScheduleRecord) (ScheduleSaveOutcome, error)
}

// CapacityPoolKey 是容量池的幂等键。
type CapacityPoolKey struct {
	TenantID domain.TenantID
	Pool     domain.CapacityPoolReference
}

// CapacityPoolRecord 是容量池及其全部预占的当前值。预占/释放/消耗以 Replace 换值
// ——三量守恒在 CapacityPool 本体上。
//
// ReservedBy 与 ReleasedBy 是经运营决定口作出各份预占、各次释放的操作者（ADR-0303 复核记录），按引用挂在池旁边而不在池本体
// 上：池按值换存，明细整组删了再插回，证据要随这条记录来回才不丢；领域的守恒与有效区间判断在结构上读不到它们。读回时池上
// 有证据的才有键，缺键读作「没记下是谁」；编排新作一份预占或一次释放时只给那一份加键，已有的键原样带回去，不顶替。
type CapacityPoolRecord struct {
	Key           CapacityPoolKey
	ContentDigest string
	Pool          domain.CapacityPool
	RecordedAt    time.Time
	ReservedBy    map[domain.CapacityReservationReference]domain.RegistrantReference
	ReleasedBy    map[domain.CapacityReleaseReference]domain.RegistrantReference
}

type PoolSaveOutcome uint8

const (
	PoolSaveOutcomeInvalid PoolSaveOutcome = iota
	PoolSaved
	PoolAlreadyEstablished
)

// CapacityPoolStore 按幂等键找回并保存容量池（写入代数同 ADR-0031）。Replace 只在
// 已有池上落转换：found=false 表示没有可转换的池。
type CapacityPoolStore interface {
	FindByKey(ctx context.Context, key CapacityPoolKey) (CapacityPoolRecord, bool, error)
	Save(ctx context.Context, record CapacityPoolRecord) (PoolSaveOutcome, error)
	Replace(ctx context.Context, record CapacityPoolRecord) (bool, error)
}

// CapacityConsumptionIntent 把容量消耗交给装载分配链——消耗以装载分配确认为依据，
// LoadAssignment 侧引用同一 LoadAssignmentReference。重放重发同一份（ADR-0043）。
type CapacityConsumptionIntent struct {
	Pool        CapacityPoolRecord
	Reservation domain.CapacityReservationReference
	Assignment  domain.LoadAssignmentReference
	Quantity    int64
}

// CapacityConsumptionHandoff 由 OutboxCapacityConsumptionHandoff 实现：意图与容量消耗
// 同一事务入队。
type CapacityConsumptionHandoff interface {
	HandOffCapacityConsumption(ctx context.Context, intent CapacityConsumptionIntent) error
}

// DispositionAcceptanceKey 是承接决定的幂等键：租户+协作事项——一事项一决定，改
// 决定走事项方的更正/替代，不经承接入口顶替。
type DispositionAcceptanceKey struct {
	Tenant domain.TenantID
	Item   domain.CollaborationItemReference
}

// DispositionAcceptanceRecord 是一份已保存的承接决定及其内容指纹（同键异内容是冒名
// 冲突不是重放）。
type DispositionAcceptanceRecord struct {
	Key           DispositionAcceptanceKey
	ContentDigest string
	Decision      domain.RegulatoryTransportDisposition
	// DecidedBy 是经运营决定口作出这份承接决定的操作者（ADR-0303 的待遇），只进审计。
	DecidedBy domain.RegistrantReference
}

type DispositionAcceptanceSaveOutcome uint8

const (
	DispositionAcceptanceSaveOutcomeInvalid DispositionAcceptanceSaveOutcome = iota
	DispositionAcceptanceSaved
	DispositionAcceptanceAlreadyRecorded
)

// DispositionAcceptanceStore 按幂等键找回并保存承接决定（写入代数同 ADR-0031）。
type DispositionAcceptanceStore interface {
	FindByKey(ctx context.Context, key DispositionAcceptanceKey) (DispositionAcceptanceRecord, bool, error)
	Save(ctx context.Context, record DispositionAcceptanceRecord) (DispositionAcceptanceSaveOutcome, error)
}

// RegulatoryAcceptanceHandoffIntent 把承接决定回执给关务协作链（`UC-CC-008` 据以更新
// 事项交接结果）。意图由幂等键认领，重放重发同一份（ADR-0043）。
type RegulatoryAcceptanceHandoffIntent struct {
	Record DispositionAcceptanceRecord
}

// RegulatoryAcceptanceHandoff 由 OutboxRegulatoryAcceptanceHandoff 实现：意图与承接
// 决定同一事务入队。
type RegulatoryAcceptanceHandoff interface {
	HandOffRegulatoryAcceptance(ctx context.Context, intent RegulatoryAcceptanceHandoffIntent) error
}
