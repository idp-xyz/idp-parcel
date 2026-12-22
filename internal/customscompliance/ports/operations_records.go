package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// 关务运营查阅的四本记录读面（演示票 demo-2026-10-30/01）：案件与申报单元、提交版本与发送事实、外部监管结果
// 与放行结果、动作准入判断册。它们转述各自册里**已经存在的事实**，不触发判断、决定或披露，也不折叠任何结论——
// 技术回执、监管接收、业务受理、放行是分层保存的外部结果，读面逐层原样上列，任何一层都不推导下一层。
//
// 行类型用纯字符串与时间，不重建领域对象：这些册由各自的写口经领域构造入库，读面只做转述；
// 重建一遍只会让「绕过写口改过的坏数据」在查阅面上抛错而不是被看见，而查阅面本来就不该替写口把关。
//
// 翻页、排序与筛选照 ADR-0144（票 catalogue-read-pagination-rollout/09）：查询对象由端点按各册声明（CustomsCasePages 等）
// 解出，读口答「本页 + 下一游标 + 总数」。

// CaseParcelRecord 是案件关联的一个包裹。
type CaseParcelRecord struct {
	Parcel    string
	Customer  string
	SourceRef string
}

// CaseRoleRecord 是案件角色快照里的一项。
type CaseRoleRecord struct {
	Role      string
	Party     string
	Authority string
}

// DeclarationUnitRecord 是案件下的一个申报单元。
type DeclarationUnitRecord struct {
	Unit      string
	Procedure string
	Members   []string
	FormedAt  time.Time
	// ReplacesUnit 空即不替代任何单元。
	ReplacesUnit string
	// Handling 空即还没写由谁报关；Charge 空即还没判过报关费。
	Handling *UnitHandlingRecord
	Charge   *UnitChargeRecord
}

// UnitHandlingRecord 是一个申报单元此刻由谁报关（最近一条陈述）。Agreement 只在委托报关行时有。
type UnitHandlingRecord struct {
	Kind      string
	Agreement string
	Reason    string
	StatedBy  string
	StatedAt  time.Time
}

// UnitChargeRecord 是最近一次判这个单元报关费的答复。Agreement 是判的时候用的那一版协议；Released 说那时已经全部放行没有。
type UnitChargeRecord struct {
	Standing  string
	Agreement string
	Released  bool
	JudgedAt  time.Time
}

// CaseClosureRecord 是案件的关闭记录；ClosedAt 为零表示案件未关闭（本结构不会被构造）。
type CaseClosureRecord struct {
	DecidedBy   string
	CutoffAt    time.Time
	VerifiedAt  time.Time
	ClosedAt    time.Time
	ItemCount   int
	ReopenCount int
}

// CustomsCaseRecord 是一个关务案件连同其申报单元与关闭记录（如有）。DocumentNumber 与 DocumentNumberAbsence 恰有
// 一格非空：有号答号；没有号答 domain.DocumentNumberAbsence 的码（上线前开立，或建案时单据编号时区未配置）。
type CustomsCaseRecord struct {
	Case                  string
	DocumentNumber        string
	DocumentNumberAbsence string
	Jurisdiction          string
	Direction             string
	Procedure             string
	Obligation            string
	EstablishedAt         time.Time
	Parcels               []CaseParcelRecord
	Roles                 []CaseRoleRecord
	Units                 []DeclarationUnitRecord
	Closure               *CaseClosureRecord
}

// CustomsCaseRecordRead 按租户上列案件。单份读回是按 case 筛选维收窄（CustomsCasePages）。
type CustomsCaseRecordRead interface {
	ListCustomsCases(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[CustomsCaseRecord], error)
}

// TechnicalReceiptRecord 是一份技术回执。
type TechnicalReceiptRecord struct {
	Source     string
	Outcome    string
	OccurredAt time.Time
	ReceivedAt time.Time
}

// SendFactRecord 是越过发送边界后记下的发送事实。
type SendFactRecord struct {
	SentAt         time.Time
	Outcome        string
	ChannelMessage string
	ResponseRef    string
	// ManualLodgement 只在这份发送事实是人工递交登记形成的时在场：缺席即发送口发出去的。
	ManualLodgement *ManualLodgementRecord
}

// ManualLodgementRecord 是人工递交的留痕：谁登记的、凭哪份原件、对方给的受理号（可缺）。
type ManualLodgementRecord struct {
	LodgedBy   string
	Original   string
	Reference  string
	RecordedAt time.Time
}

// SubmissionAttemptRecord 是一次提交尝试连同发送事实与技术回执。SentAt 为零即尚未越过发送边界（已登记待发送）。
type SubmissionAttemptRecord struct {
	Sequence   int
	Target     string
	Result     string
	SafeResend string
	SentAt     time.Time
	SendFact   *SendFactRecord
	Receipts   []TechnicalReceiptRecord
}

// SubmissionVersionRecord 是一个提交版本连同全部尝试。
type SubmissionVersionRecord struct {
	Version        string
	Unit           string
	Procedure      string
	ContentDigest  string
	Members        []string
	Dossier        string
	Roles          string
	ReadinessBasis string
	Authority      string
	FixedAt        time.Time
	IsCurrent      bool
	CorrectedFrom  string
	Attempts       []SubmissionAttemptRecord
	// MemberWeights 是成版时记下的实测毛重。空表示这一版没有称到。
	MemberWeights []MemberMeasuredWeightRecord
	// MeasurementsNow 只在当前版由查阅口填上，比较的是此刻与成版时是否还是同一条。非当前版保持 nil。
	MeasurementsNow []MemberMeasurementNowRecord
}

// MemberMeasuredWeightRecord 是提交版本上一条成员实测毛重的查阅形状。
type MemberMeasuredWeightRecord struct {
	Parcel            string
	GrossWeight       string
	GrossWeightUnit   string
	MeasurementSource string
	MeasuredAt        time.Time
}

// MemberMeasurementNowRecord 是一件成员此刻的对照。HasReading 为真时重量四格才是此刻那一条。
type MemberMeasurementNowRecord struct {
	Parcel            string
	State             string
	GrossWeight       string
	GrossWeightUnit   string
	MeasurementSource string
	MeasuredAt        time.Time
	HasReading        bool
}

// SubmissionRecordRead 按租户上列提交版本。单份读回是按 version 筛选维收窄（SubmissionVersionPages）。
type SubmissionRecordRead interface {
	ListSubmissionVersions(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[SubmissionVersionRecord], error)
}

// ExternalResultReleaseRecord 是放行层结果带出的放行事实。
type ExternalResultReleaseRecord struct {
	Kind      string
	Authority string
	Scope     string
	Condition string
}

// ExternalResultViewRecord 是一份已接收的外部监管结果。Unattributable 为真即归属不上任何提交版本：
// 留存原始语义，不猜版本、不补造层次。
type ExternalResultViewRecord struct {
	Source            string
	Layer             string
	Role              string
	RawSemantics      string
	Rule              string
	SubmissionVersion string
	ClaimedVersion    string
	Scope             string
	Unattributable    bool
	LayerConflict     bool
	CorrectsSource    string
	CorrectionInForce bool
	OccurredAt        time.Time
	ReceivedAt        time.Time
	RecordedAt        time.Time
	Release           *ExternalResultReleaseRecord
	// EnteredBy 与 Original 成对：都空即接口送来的，都在即人工录入的（谁录的、凭哪份原件）。
	EnteredBy string
	Original  string
}

// ExternalResultViewRead 按租户上列外部监管结果；version 非空时只答归属于该提交版本的。version 是册子选择器的取值
// （ExternalResultPages），由端点读出交来，查询对象里不再有它。
type ExternalResultViewRead interface {
	ListExternalResults(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		version string,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ExternalResultViewRecord], error)
}

// AdmissionBasisRecord 是一项答复的依据。
type AdmissionBasisRecord struct {
	Cause     string
	Scope     string
	Procedure string
	Sources   []string
}

// AdmissionFindingRecord 是对一个受守护动作的逐动作答复。
type AdmissionFindingRecord struct {
	Action string
	Answer string
	Bases  []AdmissionBasisRecord
}

// AdmissionZoneRecord 是判断时读到的节点区域读数。
type AdmissionZoneRecord struct {
	Node       string
	Zone       string
	Registered bool
}

// ActionAdmissionJudgementRecord 是判断册里的一次判断。
type ActionAdmissionJudgementRecord struct {
	Judgement  string
	Object     string
	Intent     string
	Node       string
	OnwardNode string
	ActionAt   time.Time
	CrossZone  string
	Answer     string
	Zones      []AdmissionZoneRecord
	Findings   []AdmissionFindingRecord
	JudgedAt   time.Time
	// Closure 为 nil 即没有人了结过这一份。
	Closure *domain.ActionAdmissionClosure
}

// ActionAdmissionJudgementRead 按租户上列判断册，缺省最近的在前；按对象（包裹或申报单元）收窄是 object 筛选维
// （AdmissionJudgementPages）。
type ActionAdmissionJudgementRead interface {
	ListActionAdmissionJudgements(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ActionAdmissionJudgementRecord], error)
}

// UnadmittedObjects 是「卡关」那一问的答案：每个对象只看动作时点最晚的那一刻，那一刻上每一次请求取它当前的答复（同一请求重判过的
// 取最晚那份），其中只要有一份不让动作过门（domain.AdmissionAnswer.Admits 为假），这个对象就卡在关务门禁上、等人处理，只计一次。来源变化不后台重算，放行到了而没人
// 再过门的对象仍在这里——过门要人再问一次，这正是它还在等的那件事。人了结过的那一份（ActionAdmissionClosureStore）不再算进来；
// 之后同一对象另有不过门的新判断，照样回到这里。
//
// Count 是这样的对象的全部件数——整个队列的积压，不受页大小截断，也不随筛选与 q 变（该票 spec「已带计数与 truncated 的待办队列保留这两格」）；Result 是按查询取的
// 一页，每个对象一份（最晚那一刻上不过门的当前答复里最重的那份），它的 Total 才是同一组条件下的件数。首页只拿件数，列表页
// 拿这一页；件数若由调用方数这一页，过了页大小就会少报。
type UnadmittedObjects struct {
	cataloguepage.Result[ActionAdmissionJudgementRecord]
	Count int
}

// UnadmittedObjectRead 按租户上列卡在关务门禁上的对象，缺省卡得最久的在前（UnadmittedObjectPages）。
type UnadmittedObjectRead interface {
	ListUnadmittedObjects(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (UnadmittedObjects, error)
}

// ExternalManifestReferenceRecord 是外部监管舱单引用查阅的一行：一份舱单在册的那一版。
type ExternalManifestReferenceRecord struct {
	Carrier         string
	Manifest        string
	Version         string
	Procedure       string
	Direction       string
	Scope           string
	SourceFact      string
	AcceptedAt      time.Time
	PriorVersion    string
	AssociationUnit string
	// EnteredBy 与 Original 成对：都空即承运方系统声明的，都在即在册的这一版是人工录入的（谁录的、凭哪份原件）。
	EnteredBy string
	Original  string
	// Superseded 是最近一份被承运方系统的声明取代的人工录入；没有被取代过的即 nil。
	Superseded *SupersededManifestEntry
}

// SupersededManifestEntry 是一份被取代的人工录入：谁凭哪份原件录的、当时录的是什么、何时被取代。
type SupersededManifestEntry struct {
	EnteredBy    string    `json:"enteredBy"`
	Original     string    `json:"original"`
	Version      string    `json:"version"`
	Procedure    string    `json:"procedure"`
	Direction    string    `json:"direction"`
	Scope        string    `json:"scope"`
	SupersededAt time.Time `json:"supersededAt"`
}

// ExternalManifestReferenceRead 按租户上列外部监管舱单引用。
type ExternalManifestReferenceRead interface {
	ListExternalManifestReferences(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ExternalManifestReferenceRecord], error)
}
