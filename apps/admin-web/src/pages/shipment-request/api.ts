// 本目录唯一的 fetch 出口:UC-PS-001 提交、UC-PS-005 决定前撤回、UC-PS-006 接受后
// 取消,以及委托查阅(GET /shipment-request-views,列表与单份共用一个端点、按
// shipmentRequestId 分派)。
//
// 响应判读按 ADR-0022:HTTP 状态码只回答「服务端有没有形成答案」,业务判别一律在
// 响应体的 `outcome`,取应用结果枚举的原字符串,传输层不合并、不改名。因此这里把
// 一次调用分格交给页面,每格的下一步动作不同:
//   outcome        —— 2xx,答案已形成,按 outcome 呈现给操作员(201 表示新建成立);
//   unconfigured   —— 403 + ACCESS_CHANNEL_NOT_CONFIGURED,接入渠道未配置,改请求
//                     或重试都不会好,要去提供渠道参数(ADR-0055 的「未配置即拒」格);
//   loginRequired / notGranted —— 401 + OPERATOR_CREDENTIAL_REJECTED 要重新登录、403 +
//                     OPERATOR_NOT_GRANTED 要登记授予(ADR-0100 决定四;与上一格同在
//                     auth/access-refusal.ts 判);
//   callerProblem  —— 其余 4xx,调用方的错,重发同样内容不会改变结果;服务端随答一句理由散文时
//                     带上 detail;
//   noAnswer       —— 5xx,服务端没形成答案,可退避重试;
//   transport      —— fetch 未通或响应不是 JSON:parcel-api 一律写 JSON,非 JSON
//                     说明请求根本没到它(前缀/代理未通),与 5xx 分开,恢复动作不同。
//
// 单份查阅多一枚要认的 4xx code:SHIPMENT_REQUEST_NOT_VISIBLE(404)。它是终局业务
// 答案而不是故障——「统一不可见结果」不区分「不存在」与「越权/他租户对象」,页面按
// callerProblem 里的这枚 code 专门呈现,不得当错误重试,也不得替它补出第二种说法。
//
// 各 list* 列表读口按 ADR-0144 翻页:游标、排序、筛选维与 `q` 经 catalogueRequestPath 拼进查询串,答复多一格
// page;不带参数即裸路径。每册收哪些键以 internal/parcelshipment/ports 的 catalogue_pages.go 为准——集外的键
// 答 400,这里不自造。按运单号、按一组标识、按标识取单份、按包裹读回是有界查找,不翻页,照旧。

import { exchangeJson, postJson, exchangeMasterDataFile, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CataloguePage } from '../catalogue-query';

// 路径前缀已裁决:前端统一带 /api 发起,开发代理剥前缀转发;由装配侧在 bootstrap
// 调 configureShipmentRequestApi({ basePrefix: '/api' }) 注入。默认空串只是未装配
// 时的中性起点,不是第二套前缀约定;本目录其余代码不感知前缀。
let apiBase = '';

export function configureShipmentRequestApi(options: { basePrefix: string }): void {
  apiBase = options.basePrefix;
}

// ---- 响应形状(与 internal/parcelshipment/adapters/http 的封闭响应一一对应) ----

export type SubmitOutcome =
  | 'SUBMITTED'
  | 'EXISTING_RESULT'
  | 'INGRESS_CONFLICT'
  | 'INPUT_NOT_ACCEPTED'
  | 'OTHER_PRODUCTION_AUTHORITY'
  | 'OWNERSHIP_UNRESOLVED'
  | 'ADMISSION_PAUSED'
  | 'PRIOR_REQUEST_NOT_FOUND'
  | 'LINK_INELIGIBLE'
  | 'NUMBERING_RULE_COLLISION'
  | 'DOCUMENT_NUMBER_TOO_LONG';

// 归属决定本身而不只是结论字符串:非本产品归属要报当前权威方与交接结果,归属未决
// 要报缺口与安全续办引用,少了它们调用方不知道该找治理还是找客户。
export interface ProductionOwnershipView {
  decisionId: string;
  authority: string;
  admissionControl: string;
  ruleVersion: string;
  revision: string;
  otherAuthority?: string;
  handoffReference?: string;
  unresolvedReason?: string;
  continuationReference?: string;
  handoffConfirmationReference?: string;
  suspensionReference?: string;
}

/**
 * 委托没有单据号时记下的那一种情形(ADR-0355 决定七):单据号上线之前建的,或建单时租户的单据编号时区未配置。
 * 读口只在没有单据号时带它;两种都事后不补号。
 */
export type DocumentNumberAbsence = 'ISSUED_BEFORE_NUMBERING' | 'NUMBERING_TIME_ZONE_NOT_CONFIGURED';

export interface SubmitResponseBody {
  outcome: SubmitOutcome;
  shipmentRequestId?: string;
  /** 委托的单据号,屏上叫运单号;指名委托且有号时在场,没有号时整键不出现、改带 documentNumberAbsence。 */
  documentNumber?: string;
  documentNumberAbsence?: DocumentNumberAbsence;
  productionOwnership?: ProductionOwnershipView;
  gateBlockReasons?: string[];
}

export type WithdrawalOutcome =
  | 'FORMED'
  | 'NOT_AUTHORIZED'
  | 'DECISION_ALREADY_FORMED'
  | 'UNDECIDED'
  | 'SOURCE_CONFLICT';

export interface WithdrawalResponseBody {
  outcome: WithdrawalOutcome;
  requestState?: string;
  withdrawalId?: string;
  decisionKind?: 'ACCEPTED' | 'REJECTED';
  pendingReason?: string;
  continuationReference?: string;
  compensationReference?: string;
  /** 随附释放有一笔结算确定不受理、已记进释放未受理册待人处理(ADR-0282 决定二);与补偿引用分开——那一笔重放推不动。 */
  controlReleaseNotAccepted?: boolean;
}

// 运单代录的补充(POST /shipment-request-supplements-on-behalf)。答复形状与客户渠道的受控补充同一份;立下新版本答 201,
// 其余各格都是 200 的业务答案。认不得的结果码照原码显示,所以 outcome 留成 string。
export interface SupplementResponseBody {
  outcome: string;
  submissionVersionId?: string;
  decisionKind?: 'ACCEPTED' | 'REJECTED';
  pendingReason?: string;
  continuationReference?: string;
}

// UC-PS-006 接受后取消(POST /shipment-requests/parcel-cancellations)。词取
// application.CancelParcelOutcome 的原字符串:三种已提交走向(取消成立、待处置、
// 拒绝)加未决、重复、冲突、不受理,以及包裹已有终局时交回既有终局那一格。
// 目标委托不是已接受时,已撤回、已拒绝答 REQUEST_ENDED,只是已提交答 REQUEST_AWAITING_DECISION,
// 都是确定的业务答复(HTTP 200),不落取消记录。
// REQUEST_NOT_ACCEPTED 只说字段缺、请求立不起来;委托或包裹在当前客户范围内查不到是统一
// 不可见结果(AT-PS-090),答 404 SHIPMENT_REQUEST_NOT_VISIBLE、不带 outcome(ADR-0022)。
export type CancellationOutcome =
  | 'PARCEL_CANCELLED'
  | 'DISPOSITION_PENDING'
  | 'CANCELLATION_REFUSED'
  | 'CANCELLATION_UNDECIDED'
  | 'EXISTING_RESULT'
  | 'REQUEST_CONFLICT'
  | 'REQUEST_NOT_ACCEPTED'
  | 'REQUEST_ENDED'
  | 'REQUEST_AWAITING_DECISION'
  | 'FINAL_OUTCOME_STANDS';

// 与 adapters/http 的 cancellationResponse 一一对应:三种已提交走向各带自己的凭据
// ——取消成立带取消决定标识、待处置带越过的收寄版本(调用方要知道输给了哪次收寄)、
// 拒绝带规则依据;既有终局带指名那份终局的引用;未决带原因与续办引用;取消成立而
// 发布意图未交出时带重发引用(重放同一请求会重发同一份意图,决定本身不受影响)。
export interface CancellationResponseBody {
  outcome: CancellationOutcome;
  cancellationId?: string;
  intakeVersion?: string;
  refusalBasis?: string;
  standingFinal?: string;
  decidedAt?: string;
  pendingReason?: string;
  continuationReference?: string;
  handoffReference?: string;
}

// ---- 委托查阅响应形状(与 internal/parcelshipment/adapters/http 的封闭响应一一对应) ----
//
// 这是已落地的查询契约的镜像,不再是页面侧草案:字段跟着服务端读模型走,读模型没有
// 的东西(客户委托参考、服务产品、寄收件关系等)这里不虚构。作用域与页大小由服务端
// 接入面从认证与授权结果裁决(CONTEXT「授权查询作用域」),本目录不送任何自报身份参数。

/** 统一不可见结果的传输层 code(单份查阅 404 携带,终局业务答案)。 */
export const REQUEST_NOT_VISIBLE_CODE = 'SHIPMENT_REQUEST_NOT_VISIBLE';

export interface ShipmentRequestSummary {
  shipmentRequestId: string;
  /** 委托的单据号,屏上叫运单号(ADR-0355 决定十一)。没有号时整键不出现,不拿委托标识顶。 */
  documentNumber?: string;
  documentNumberAbsence?: DocumentNumberAbsence;
  customerAccountId: string;
  source: string;
  sourceRequestKey: string;
  state: string;
  submissionVersionId: string;
  declaredParcelCount: number;
  submittedAt: string;
  /** 已受理的运单按包裹结果派生的完成度;没受理的整键缺席。 */
  completion?: ShipmentCompletion;
  /** 还没受理的停在等谁(ResumePath 原词)、从何时起等、最近一次停在哪;有 waitingSince 而没有 waitingOn 的是没有人在被等。 */
  waitingOn?: string;
  waitingSince?: string;
  lastAttemptReason?: string;
  lastAttemptSettlementReason?: string;
}

/** 按包裹排的几支队列在行上带的那票运单;对不上运单的整组缺席。 */
export interface ParcelShipmentRef {
  shipmentRequestId?: string;
  documentNumber?: string;
  documentNumberAbsence?: DocumentNumberAbsence;
  customerAccountId?: string;
}

/**
 * 运单完成度(domain.ShipmentCompletionSummary 的镜像)。state 封闭三值 NONE / PARTIAL / COMPLETE;finalized 是已有结果的
 * 件数,取消也算;cancelled 与 delivered 是其中取消的与签收的件数;total 是这一票的件数。
 */
export interface ShipmentCompletion {
  state: string;
  finalized: number;
  cancelled: number;
  delivered: number;
  total: number;
}

export interface ParcelDimensions {
  length: string;
  width: string;
  height: string;
  unit: string;
}

/** 声明包裹(读模型粒度:内部包裹标识 + 声明测量;值原样保全,不规范化)。 */
export interface DeclaredParcelRecord {
  parcelId: string;
  declaredWeightValue?: string;
  declaredWeightUnit?: string;
  dimensions?: ParcelDimensions;
  /** 客户件号(客户为这一件给的号)与平台箱标号(ADR-0374 决定四),没报整键缺席。 */
  customerParcelNumber?: string;
  platformBoxLabel?: string;
  /** 跟踪号:此刻仍适用的渠道包裹件号,按形成先后;还没打面单时缺席(ADR-0374 决定六)。 */
  trackingNumbers?: string[];
  /** 这一箱装了货物明细的哪几行各多少;整票清单时缺席。 */
  packing?: PackingDraft[];
  /** 这一件此刻算已取消时才有（有有效取消、没有终局），是取消决定的时刻。完成度只说取消了几件，这一格说是哪几件。 */
  cancelledAt?: string;
  /** 客户在这一件收寄之后申请取消、转成待处置的时刻；没有这样的申请时缺席。 */
  stopRequestedAt?: string;
  /** 这一件当前那一份收寄后处置决定（去向是 PostIntakeDirection 的码）；没决定过时缺席。 */
  disposition?: { direction: string; version: number; decidedAt: string };
}

/**
 * 一次运单代录的留痕（dox/decisions.md「运单代录」）：kind 是 SUBMISSION、SUPPLEMENT、WITHDRAWAL 或 PARCEL_CANCELLATION，只有取消
 * 指名包裹；
 * recordedBy 是代录的操作者（发行方#sub），original 是所凭的客户指令原件。
 */
export interface OnBehalfRecordView {
  kind: string;
  parcelId?: string;
  recordedBy: string;
  original: string;
  recordedAt: string;
}

/** 详情里的一格申报内容:值原样;mark 说这一格是谁说的(THIS_DECLARATION 本单申报 / BOX_LIST 箱单 / COMMODITY_DECLARATION 商品申报资料)。 */
export interface GoodsCellView {
  value: string;
  mark: string;
}

export interface GoodsLineView {
  line: number;
  descriptions?: { lang: string; text: GoodsCellView }[];
  quantity?: GoodsCellView;
  unit?: GoodsCellView;
  unitValue?: GoodsCellView;
  lineValue?: GoodsCellView;
  currency?: GoodsCellView;
  netWeight?: GoodsCellView;
  netWeightUnit?: GoodsCellView;
  commodityCodes?: { side: string; code: GoodsCellView }[];
  originCountry?: GoodsCellView;
  sku?: GoodsCellView;
  salesOrder?: { platform?: GoodsCellView; orderNumber?: GoodsCellView; orderLine?: GoodsCellView };
}

/** 委托当前版本的货物明细(ADR-0373),形状同提交草案,每格多带来源标记。 */
export interface GoodsView {
  contentCategory?: string;
  contentCategoryMark?: string;
  contentCategoryNote?: GoodsCellView;
  lines: GoodsLineView[];
}

export interface PlatformShipmentView {
  platform: string;
  shipmentId: string;
  referenceId?: string;
}

/** 接受判断任务查阅面:任务阶段 + 最近一次没能推进的处理记录(有过才在场)。 */
export interface AcceptanceTaskRecord {
  state: string;
  lastAttemptReason?: string;
  lastAttemptContinuation?: string;
  lastAttemptedAt?: string;
  /**
   * 同一次尝试落库的续办方,取领域 ResumePath 原词(OPERATOR_REGISTRATION 等)。lastAttemptContinuation 是续办引用(派生出的
   * `CONT-…` 串),说不出续办方,谁来续办只读这一格。
   */
  lastAttemptResumePath?: string;
  /**
   * 最近一次处理尝试上记的结算未形成原因(ADR-0383 决定三,票 declared-goods-lines/23):结算的 NotFormedReason 原词,不带
   * `SA-` 前缀。只在财务控制那一步停下、且这次尝试落了库时在场。
   */
  lastAttemptSettlementReason?: string;
  /** 同一次尝试判的那一版申报的服务产品;没申报不带。 */
  lastAttemptServiceProduct?: string;
  /**
   * 申报不全那一轮计价点名的缺项码原样、去重(ADR-0381 决定四,票 declared-goods-lines/26):MEASUREMENT、ZONE 等计价原词。
   * 只在申报不全分出的两路等待(等受控补充、等运营登记)上在场。
   */
  lastAttemptEstimateGapCodes?: string[];
  /** 受理停在等客户补充时缺的各项(ADR-0376 决定一);不在等补充时缺席。 */
  supplementGaps?: SupplementGapRecord[];
  /** 付款检查没过时有权的人定下的去向;没定过、旧后端都缺席。「上次处理」那几格不跟着变,照旧停在等人定。 */
  disposition?: TaskDispositionRecord;
}

export interface TaskDispositionRecord {
  choice: AuthorizedDispositionChoice;
  disposer: string;
  reason: string;
  disposedAt: string;
}

/** 一项受控补充缺口:判组与原因取服务端原词,包裹号缺席即委托级。 */
export interface SupplementGapRecord {
  group: string;
  parcelId?: string;
  reason: string;
}

/** 已形成的接受/拒绝决定(kind 词汇与撤回端点的 decisionKind 同一套)。 */
export interface DecisionRecord {
  decisionId: string;
  kind: 'ACCEPTED' | 'REJECTED';
  decidedAt: string;
  /** 只在拒绝上可能在场：没过的检查。group 是接受规则包的检查组词；parcel 缺席即整份委托的检查；reason 可缺。 */
  failedChecks?: { group: string; parcel?: string; reason?: string }[];
  /** 只在主动拒绝（含处置「拒绝」）上在场：拒绝方给的原因，原样。 */
  activeRejectionReason?: string;
}

export interface ShipmentRequestDetail extends ShipmentRequestSummary {
  batchId: string;
  occurredAt: string;
  receivedAt: string;
  declaredParcels: DeclaredParcelRecord[];
  priorVersionCount: number;
  acceptanceTask: AcceptanceTaskRecord;
  decision?: DecisionRecord;
  goods?: GoodsView;
  /**
   * goods 出自哪里(票 declared-goods-lines/06):ON_SUBMISSION 提交时报的、ON_ADOPTED_VERSION 资料修订后采用的那一版、
   * UNDETERMINED 两条修订分叉待复核(此时不交 goods)。提交时没报、也没修订过的委托不带这一格。
   */
  goodsStanding?: string;
  platformShipment?: PlatformShipmentView;
  /**
   * 最近一次受理判断记下的接受前财务控制结论（ADR-0379 决定三，票 declared-goods-lines/20）：与复核队列 recordedJudgments.financialControl
   * 同一形状、同一个编码函数。没判过即不带；不带任何金额，金额在结算的受理前估价读口。
   */
  financialControl?: ReviewFinancialControlRecord;
  /** 当前提交版本申报的寄件、收件地址要素。没申报即不带;哪一格没报,那一格缺席。 */
  origin?: AddressPlaceRecord;
  destination?: AddressPlaceRecord;
  /** 客户在当前提交版本上声明的服务产品，原样；没声明即不带。 */
  requestedServiceProduct?: string;
  /** 这份委托上的运单代录留痕，按记下的先后；没有代录过即不带。 */
  onBehalf?: OnBehalfRecordView[];
  /**
   * 下面三格只在已接受的委托上可能在场，都只是引用：接受时固定的商业解析回指（`CLO-…`）、客户账户接单依据上的商业范围、收件地点
   * 引用的规范串（`DPR-1:…`）。运单详情拿它们预填手工建派送任务与按映射择优出面单；屏上用话说，原串收在技术详情里。
   */
  commercialResolution?: string;
  commercialScope?: string;
  deliveryPlace?: string;
}

export interface AddressPlaceRecord {
  postalCode?: string;
  countryCode?: string;
  region?: string;
  city?: string;
  addressLine?: string;
  contactName?: string;
  contactPhone?: string;
  /** 地址性质原词:COMMERCIAL 商业 / RESIDENTIAL 住宅;没报即缺席。 */
  addressNature?: string;
}

/** 列表:空结果仍是 LISTED + 空数组(空列表不泄露任何存在性,是正常业务答案)。 */
export interface ViewsListResponseBody {
  outcome: 'LISTED';
  requests: ShipmentRequestSummary[];
}

/** 列表那一支翻页,多一格 page;按运单号、按一组标识的有界查找答的是上面那一形,不带它。 */
export interface ViewsPageResponseBody extends ViewsListResponseBody {
  page: CataloguePage;
}

export interface ViewDetailResponseBody {
  outcome: 'REQUEST_VIEW';
  request: ShipmentRequestDetail;
}

// ---- 复核队列响应形状(票 admin-skeleton-closure-batch/09) ----
//
// 队列是委托查阅面的子集视图,复用同一套作用域与页大小裁决,因此这里只加复核语境
// 特有的那几格:任务停在哪、复核留痕录了没、判断表上已记录的权威判断说了什么。
// 委托本身的字段一律复用上面的 ShipmentRequestSummary / ShipmentRequestDetail,
// 不另抄一份——抄第二份就得在两处约定哪一份是准的。

/** 队列一行:委托摘要 + 最近一次未推进的处理记录 + 复核留痕(录了才在场)。 */
export interface AcceptanceReviewQueueEntry extends ShipmentRequestSummary {
  lastAttemptReason?: string;
  lastAttemptContinuation?: string;
  lastAttemptedAt?: string;
  /** 复核已录完成但尚未续办的行照列不出队——出队与否由下一轮判断决定,不由读面折叠。 */
  reviewCompleted: boolean;
  reviewAuthority?: string;
  reviewReviewer?: string;
  reviewEvidence?: string;
  reviewCompletedAt?: string;
}

export interface AcceptanceReviewQueueListResponseBody {
  outcome: 'REVIEW_QUEUE_LISTED';
  entries: AcceptanceReviewQueueEntry[];
  page: CataloguePage;
}

/**
 * 任务文档上的等待与留痕。waitingOn 取 ResumePath 原词(MANUAL_REVIEW 等),缺席即
 * 决定已形成或任务已完结——详情不按它过滤,深链一份已续办的委托如实呈现当前状态。
 */
export interface ReviewStatusRecord {
  waitingOn?: string;
  completed: boolean;
  authority?: string;
  reviewer?: string;
  evidence?: string;
  completedAt?: string;
}

/** 可达性判断一行。`不适用`带依据说明这个问题为什么不该问,其余三值带判断标识。 */
export interface ReviewReachabilityRecord {
  parcelId: string;
  value: string;
  judgmentId?: string;
  basis?: string;
  asOfAt?: string;
  asOfSemantics?: string;
  asOfPolicyVersion?: string;
}

/**
 * 已记录的接受前财务控制里的一项控制。后两格是受限项上的采用引用(ADR-0132 决定三、四):
 * 策略正文登记的失败处置与责任引用,只在受限项采用过时在场——成立项与采用之前记下的受限项两格
 * 缺席,服务端照实透出不补造,页面同样不写「无」冒充登记过。
 */
export interface ReviewControlItemRecord {
  kind: string;
  order: number;
  conclusion: string;
  basis?: string;
  failureDisposition?: string;
  responsibility?: string;
}

export interface ReviewFinancialControlRecord {
  outcome: string;
  resultId?: string;
  basis?: string;
  asOfAt?: string;
  asOfSemantics?: string;
  asOfPolicyVersion?: string;
  /** 按哪个共同通过条件推出的结论(ALL_CONTROLS_PASS);`明确无控制`没有条件,缺席。 */
  jointPassCondition?: string;
  /** 有没有占着钱;结论受限时第一项仍可能占着,不能从 outcome 读出来。 */
  occupationFormed?: boolean;
  /** 逐项控制项结果,空数组而不是缺席;`明确无控制`没有项,照实为空。 */
  items: ReviewControlItemRecord[];
}

/** 财务控制与采用解析尚未形成时整格缺席——不造「空结果」冒充判断过。 */
export interface RecordedJudgmentsRecord {
  reachability: ReviewReachabilityRecord[];
  financialControl?: ReviewFinancialControlRecord;
  adoptedResolutionId?: string;
}

export interface AcceptanceReviewCaseResponseBody {
  outcome: 'REVIEW_CASE';
  request: ShipmentRequestDetail;
  review: ReviewStatusRecord;
  recordedJudgments: RecordedJudgmentsRecord;
}

// ---- 授权处置队列与处置命令的响应形状(票 sa-preacceptance-policy-view/05;ADR-0132) ----
//
// 队列列的是「当前停在`等待授权处置`」的委托:等待态由 Decide 看过全部校验后写在任务文档上,
// 读面照登记过滤。只有列表——单份详情复用复核队列的 `?shipmentRequestId=` 分支(那里透出的
// 判断三组正是处置角色要审的),页面不另请求第二份详情。

/** 一项受限控制:种类、判断顺序、受限原因,以及正文登记的失败处置与责任引用(采用过才在场)。 */
export interface RestrictedControlItemRecord {
  kind: string;
  order: number;
  basis?: string;
  failureDisposition?: string;
  responsibility?: string;
}

/**
 * 队列一行:委托摘要 + 最近一次未推进的处理记录(有过才在场)+ 控制结果标识 + 受限项。
 * restrictedItems 是空数组而不是缺席:一份停在等处置的委托不该没有受限项,读到空数组是坏数据的
 * 可观察征兆,页面要把它标出来而不是当成「没有受限项」。
 */
export interface AuthorizedDispositionQueueEntry extends ShipmentRequestSummary {
  lastAttemptReason?: string;
  lastAttemptContinuation?: string;
  lastAttemptedAt?: string;
  controlResultId?: string;
  restrictedItems: RestrictedControlItemRecord[];
}

/** 列表:空队列仍是 DISPOSITION_QUEUE_LISTED + 空数组(空队列是答案不是错误)。 */
export interface AuthorizedDispositionQueueListResponseBody {
  outcome: 'DISPOSITION_QUEUE_LISTED';
  entries: AuthorizedDispositionQueueEntry[];
  page: CataloguePage;
}

/**
 * 授权处置的去向,封闭两值(domain.AuthorizedDispositionChoice 的原字符串;ADR-0132 决定一)。
 * 「放行」不在集内——硬句「人工处理不得绕过硬规则或把缺少的权威结果改成通过」;这个类型就是页面
 * 上不可能长出第三个按钮的原因。
 */
export type AuthorizedDispositionChoice = 'REJECT' | 'CUSTOMER_SUPPLEMENT';

/** 处置命令的封闭结果(application.DisposeShipmentRequestOutcome 的原字符串)。 */
export type AuthorizedDispositionOutcome =
  | 'RECORDED'
  | 'ALREADY_DISPOSED'
  | 'TASK_ALREADY_CLOSED'
  | 'VERSION_SUPERSEDED'
  | 'NOT_WAITING_ON_DISPOSITION'
  | 'REVISION_CONFLICT'
  | 'NOT_AUTHORIZED'
  | 'AUTHORITY_RULES_NOT_CONFIGURED';

/**
 * 与 adapters/http 的 authorizedDispositionResponse 一一对应:`已记录`带去向与之后的委托状态;
 * 撞上既有处置时带先到那一份的去向;`任务已完结`带既有决定——处置人要知道输给了什么,决定带
 * 主动拒绝留痕时再带实际决定方与结构化原因;`版本已换代`带当前版本供重读队列;处置成立而随附释放
 * 未确定完成时带补偿续办引用;随附释放有一笔结算确定不受理、已记进释放未受理册待人处理时带
 * controlReleaseNotAccepted(ADR-0282 决定二)。
 */
export interface AuthorizedDispositionResponseBody {
  outcome: AuthorizedDispositionOutcome;
  requestState?: string;
  dispositionChoice?: AuthorizedDispositionChoice;
  decisionKind?: 'ACCEPTED' | 'REJECTED';
  decider?: string;
  rejectionReason?: string;
  currentVersion?: string;
  compensationReference?: string;
  controlReleaseNotAccepted?: boolean;
}

// ---- 释放未受理册查阅与处理响应形状(票 docs-consistency/code/95,ADR-0293) ----
//
// 册上是撤回、拒绝、处置、停进等待受控补充各路遇到结算确定不受理的释放时记下的占用(ADR-0282 决定二)。
// 查阅按租户列还没被处理的行并计数;处理有两种动作:核对后在结算侧释放(提供方答已收口才算处理)与
// 标记已处理(资金已在本产品之外处置,只留痕)。处理同笔让接受链重驱那份委托的当前版本。

/** 册上一行被拒收的占用。occupationScope 缺席即施加时还不存作用域的存量行(scopeRecorded=false)。 */
export interface ControlReleaseRefusalRow {
  shipmentRequestId: string;
  /** 行所指委托的单据号(运单号);没有号或读不到那份委托时整键不出现。 */
  documentNumber?: string;
  documentNumberAbsence?: DocumentNumberAbsence;
  submissionVersionId: string;
  controlResultId: string;
  customerAccountId: string;
  scopeRecorded: boolean;
  occupationScope?: { legalEntity: string; settlementAccount: string; currency: string };
  reason: string;
  recordedAt: string;
}

/**
 * unhandledCount 是未处理的全部行数,不随筛选、检索与翻页变;truncated 与 page.next 不为 null 同义(后面还有),
 * 页面看 page。
 */
export interface ControlReleaseRefusalListResponseBody {
  outcome: 'CONTROL_RELEASE_REFUSALS_LISTED';
  unhandledCount: number;
  truncated: boolean;
  refusals: ControlReleaseRefusalRow[];
  page: CataloguePage;
}

export type ControlReleaseRefusalAction = 'RELEASE_AT_SETTLEMENT' | 'MARK_HANDLED';

/** 处理命令的封闭结果,词取 application.ControlReleaseRefusalHandlingOutcome 的原字符串。 */
export type ControlReleaseRefusalHandlingOutcome =
  | 'HANDLED'
  | 'ALREADY_HANDLED'
  | 'RELEASE_NOT_SETTLED'
  | 'RELEASE_REFUSED_AGAIN';

/**
 * 已处理(201)与已被处理(200)带做法与处理时刻(后者是先到那一份的);释放再被拒收带原因;
 * 回执不回显处理人:调用方就是处理人,谁处理的在留痕里(`control_release_refusal_handling` 表,格式 `发行方#sub`)。
 */
export interface ControlReleaseRefusalHandlingResponseBody {
  outcome: ControlReleaseRefusalHandlingOutcome;
  handlingKind?: 'RELEASED_AT_SETTLEMENT' | 'MARKED_HANDLED';
  handledAt?: string;
  reason?: string;
}

// ---- 面单交易查阅响应形状(票 admin-skeleton-closure-batch/08,ADR-0084 决定七) ----
//
// 行粒度是交易 × 包裹:一笔交易覆盖几件包裹就摊几行,摊开在服务端读侧完成,页面不再
// 二次组装。作用域只有租户维——覆盖包裹可以跨委托,按客户账户过滤会把一笔跨客户的交易
// 归给其中一个客户,所以这是运营查阅面而不是客户面。

/**
 * 面单交易查阅的一行。
 *
 * hasParcelResult 与 parcelAccepted 是两格不是一格:结果未回时 parcelAccepted 为
 * false,而把它读成「未受理」就是把 CONTEXT 禁止的「结果不确定按失败处理」搬到页面上。
 * 呈现时必须先看 hasParcelResult。
 */
export interface LabelTransactionRow {
  transactionId: string;
  parcelId: string;
  channelAccount: string;
  /** 渠道账号持有人。与渠道服务方、合同与结算相对方是三个独立角色,不合并。 */
  accountHolder: string;
  channelServicer: string;
  settlementCounterparty: string;
  contract: string;
  rate: string;
  responsibilityBasis: string;
  /** 交易级结果(状态枚举原词)。交易级失败不能推导包裹失败。 */
  transactionResult: string;
  /** 面单交易定案:交易级结果已落在成功/部分成功/失败之一,派生而非存储列。 */
  finalized: boolean;
  hasParcelResult: boolean;
  parcelAccepted: boolean;
  parcelIdentifier?: string;
  parcelResultReason?: string;
  /** 作用到本件包裹的后续动作种类(渠道作废/退款/替代),追加式,不改写原结果。 */
  followUpKinds: string[];
  /** 包裹级继续尝试判断:开放 / 受控关闭。派生依据见 continuedAttemptBasis。 */
  continuedAttemptOpen: boolean;
  /**
   * 这件包裹的继续尝试决定登记册里有没有任何决定。与 continuedAttemptOpen 并列而不折进去:
   * 「开放」既可能来自「没有人作过决定」,也可能来自「关过又重开」——判断值只有两格
   * (CONTEXT 原词,不加第三格),两种来源的现场处置却相反,页面靠这一格分开说。
   */
  continuedAttemptDecided: boolean;
  establishedAt: string;
  submittedAt?: string;
  resultObservedAt?: string;
  priorTransactionId?: string;
  priorLinkKind?: string;
  /** 覆盖到本件包裹的面单文件记录;bodyStored 为真的那条拿 digest 去 /label-documents 取本体。 */
  labelDocuments: LabelDocumentRow[];
  /** 这笔交易上由人经手的那两步的留痕(交易级)。空即建立与结果都不是人录的(择优建立、连接器交来的结果)。 */
  manualEntries?: LabelManualEntryRow[];
  /** 这件包裹属于哪一票、谁家的;认不出是哪一票的缺席。 */
  shipmentRequestId?: string;
  documentNumber?: string;
  documentNumberAbsence?: string;
  customerAccountId?: string;
  /** 这一张列在哪张没被拒绝的交接清单上。 */
  manifest?: string;
  /** 这一张还能不能列进交接清单。 */
  manifestable?: boolean;
}

/** 一条留痕:哪一步(ESTABLISHMENT 建立 / CHANNEL_RESULT 渠道结果)、谁、凭哪份原件、何时。手工建立可以没有原件。 */
export interface LabelManualEntryRow {
  step: 'ESTABLISHMENT' | 'CHANNEL_RESULT' | string;
  enteredBy: string;
  original?: string;
  enteredAt: string;
}

/** 一条面单文件记录:渠道叫它什么(role)、什么格式、覆盖一件还是一批、摘要、本体在不在、渠道交出它的时刻。 */
export interface LabelDocumentRow {
  role: string;
  format: string;
  granularity: 'PER_PARCEL' | 'PER_BATCH' | string;
  digest: string;
  bodyStored: boolean;
  observedAt: string;
}

/**
 * 列表:空册仍是 LISTED + 空数组。渠道墙未降前登记零行是设计,不是缺陷。
 *
 * continuedAttemptBasis 是「继续尝试判断」那一列的派生依据代码,页头要如实转述它——
 * 这一列是按 CONTEXT 规则由决定登记册与当前有效终局现算出来的,不是存下来的状态,
 * 不写明就会被读成「有人逐件核对过」。
 *
 * 翻页按交易翻:page 的页大小与总数数的是交易,一页交易摊开后的行数比它多。
 */
export interface LabelTransactionsListResponseBody {
  outcome: 'LABEL_TRANSACTIONS_LISTED';
  continuedAttemptBasis: string;
  rows: LabelTransactionRow[];
  page: CataloguePage;
}

/** 继续尝试判断由决定登记册与当前有效终局现算时服务端交回的依据代码。 */
export const CONTINUED_ATTEMPT_BASIS_REGISTER_AND_CURRENT_FINAL =
  'DERIVED_FROM_DECISION_REGISTER_AND_CURRENT_FINAL';

/**
 * 复核完成命令的封闭结果,取值照 Go 侧 ManualReviewCompletionOutcome.String() 的原词,词表以那一处为准。
 * `已有完成`带先到那份的留痕:操作员要知道签的是谁;`版本已换代`带当前版本:草案指名的那一份已不再是判断对象。
 */
export type ManualReviewCompletionOutcome =
  | 'RECORDED'
  | 'ALREADY_COMPLETED'
  | 'TASK_ALREADY_CLOSED'
  | 'VERSION_SUPERSEDED'
  | 'REVISION_CONFLICT'
  | 'NOT_AUTHORIZED'
  | 'AUTHORITY_RULES_NOT_CONFIGURED';

export interface ManualReviewCompletionResponseBody {
  outcome: ManualReviewCompletionOutcome;
  requestState?: string;
  reviewer?: string;
  authority?: string;
  evidence?: string;
  completedAt?: string;
  decisionKind?: 'ACCEPTED' | 'REJECTED';
  currentVersion?: string;
}

/**
 * 主动拒绝命令的封闭结果。撞上既有决定时答 TASK_ALREADY_CLOSED 并交回先到那一个,可能是接受;决定带
 * 主动拒绝留痕时再带实际决定方与结构化原因,后到者凭它们自己比出是重放还是输给了别人。
 */
export interface ActiveRejectionResponseBody {
  outcome: string;
  requestState?: string;
  decisionKind?: 'ACCEPTED' | 'REJECTED';
  decider?: string;
  rejectionReason?: string;
  pendingReason?: string;
  continuationReference?: string;
  compensationReference?: string;
  controlReleaseNotAccepted?: boolean;
}

// ---- 请求草案形状 ----
//
// 运营决定各口(复核完成、主动拒绝、授权处置)挂在操作者真渠道上,服务端 Intake 按这里的键名
// 封闭解码,两边的格必须一致:多一格、少一个必填格都答 400。其余动作端点默认仍挂「未配置即拒」
// Intake,不读请求体;渠道字段格式、枚举与必填条件属 PAR-INT-01 待登记。那几份草案只承载各用例
// 输入语义契约里「客户可声明」的各组,键名是页面侧暂定,真渠道接线时以渠道契约为准重谈,
// 不得反过来把它们当成已发布的渠道 Schema。

export interface DeclaredParcelDraft {
  /** 客户侧包裹引用。 */
  customerParcelReference: string;
  /** 声明测量:毛重必备,数值原样保全("1.50" 不规范化),单位是客户引用、无默认。 */
  declaredWeightValue: string;
  declaredWeightUnit: string;
  /** 外廓可整体缺席,但不可半截(长宽高与单位要么齐全要么全空)。 */
  declaredLength?: string;
  declaredWidth?: string;
  declaredHeight?: string;
  declaredDimensionsUnit?: string;
  /** 货物和服务资料的补充说明。 */
  serviceNotes?: string;
  /** 这一箱的平台箱标号(如亚马逊 FBA 箱标,ADR-0374 决定四)。 */
  platformBoxLabel?: string;
  /** 这一箱装了货物明细的哪几行各多少(ADR-0373 决定三);要么各箱都报、要么都不报。 */
  packing?: PackingDraft[];
}

/** 装箱分配的一条:行号从 1 起,与 goods.lines 的次序对应;数量随该行的计量单位。 */
export interface PackingDraft {
  line: number;
  quantity: string;
}

/**
 * 委托的货物明细(ADR-0373):货物明细行相当于商业发票的行,一种货的值只写一处。各格原样交给服务端,只认形状、
 * 不核对;具体必填字段由真实产品和关务区域决定,页面不发明必填。
 */
export interface GoodsDraft {
  /** 内件性质,UPU CN23 六格:GIFT / DOCUMENTS / COMMERCIAL_SAMPLE / RETURNED_GOODS / SALE_OF_GOODS / OTHER。 */
  contentCategory?: string;
  /** 只随 OTHER 说明一句是什么。 */
  contentCategoryNote?: string;
  lines: GoodsLineDraft[];
}

export interface GoodsLineDraft {
  /** 品名,同一语言至多一条;lang 原样交,不知道语言时记 und。 */
  descriptions?: { lang: string; text: string }[];
  quantity?: string;
  unit?: string;
  /** 单价与行总价可只报一格,两格同用 currency。 */
  unitValue?: string;
  lineValue?: string;
  currency?: string;
  /** 整行的净重。 */
  netWeight?: string;
  netWeightUnit?: string;
  /** 申报商品编码,口径 EXPORT / IMPORT 各至多一条。 */
  commodityCodes?: { side: string; code: string }[];
  originCountry?: string;
  /** 货主自己的商品编码。 */
  sku?: string;
  /** 这一行货出自哪张销售订单;只是引用,服务端不核对。 */
  salesOrder?: { platform?: string; orderNumber?: string; orderLine?: string };
}

/** 平台货件(ADR-0374):一个平台货件一份委托。 */
export interface PlatformShipmentDraft {
  platform: string;
  shipmentId: string;
  referenceId?: string;
}

export interface ShipmentRequestDraft {
  /** 客户委托参考。 */
  customerShipmentReference: string;
  /** 请求的服务产品。代录页从这个客户接得了的产品里选(ServiceProductField);没有得选时照客户的说法填,在不在册由商业解析答。 */
  requestedServiceProduct: string;
  /**
   * 客户请求生效时间(requestEffectiveAt)。缺失与显式存在本身进入内容摘要,
   * 因此留空时必须整个键缺席,不能送空串冒充「填了」。
   */
  requestEffectiveAt?: string;
  senderRelation: string;
  senderAddress: string;
  recipientRelation: string;
  recipientAddress: string;
  /**
   * 寄件与收件的联系人、电话、城市、省州、邮编与国家或地区码。都可以不带:哪几格必须报由服务产品采用的提交条件说,
   * 缺了运单停在待受理、等补齐,提交口不拒。留空时整个键缺席。
   */
  senderName?: string;
  senderPhone?: string;
  senderCity?: string;
  senderRegion?: string;
  senderPostalCode?: string;
  senderCountryCode?: string;
  recipientName?: string;
  recipientPhone?: string;
  recipientCity?: string;
  recipientRegion?: string;
  recipientPostalCode?: string;
  recipientCountryCode?: string;
  /**
   * 收件地址性质:COMMERCIAL 商业 / RESIDENTIAL 住宅。可以不带;不带时价卡上按住宅与否加收的那类规则算不出价,
   * 按待判断处理,不替客户猜。带了词表外的值服务端拒。
   */
  recipientAddressNature?: 'COMMERCIAL' | 'RESIDENTIAL';
  /** 目的服务范围。 */
  destinationServiceScope: string;
  parcels: DeclaredParcelDraft[];
  goods?: GoodsDraft;
  platformShipment?: PlatformShipmentDraft;
}

/**
 * 代录提交的线格式（dox/decisions.md「运单代录」）：运单草案，加替哪个客户录、凭的是哪一份原件、这一次录入的请求标识。
 * accessRequestId 是判重的键：同一客户下同一标识再录一次是重放，内容不同是冲突；页面用客户单号填它。
 */
export interface OnBehalfShipmentRequestDraft extends ShipmentRequestDraft {
  accessRequestId: string;
  customerAccountId: string;
  original: string;
}

// 撤回与取消两份草案是运单代录的线格式（dox/decisions.md「运单代录」）：运营照客户的指令原件替客户办。租户与代录人
// 由服务端按登录身份记下，页面不送；委托只凭委托标识指名，服务端在整个租户里找。original 是客户那份指令的原件引用
// （邮件、工单、通话记录的编号），必填——「凭什么算数」这一格不能空着。
export interface WithdrawalDraft {
  /** 委托标识(运单号在提交前解析成它)。 */
  shipmentRequestId: string;
  /** 撤回原因。 */
  reason: string;
  /** 客户撤回指令的原件引用。 */
  original: string;
}

// 取消草案一次只指名一件包裹:端点一次受理一件的取消请求,批量只归组、不拥有共同
// 状态(UC-PS-006 步骤 1),逐件分发归页面,部分成功由逐件请求自然表达。requestedAt 是客户提出取消的时刻:
// 它进取消的内容摘要,同一件重发要带同一个时刻,所以页面在确认那一刻定下、逐件共用。
/** 代录补充里寄件或收件一段要补的地址要素。没填的格整键缺席,缺席即不改。 */
export interface OnBehalfPlacePatch {
  name?: string;
  phone?: string;
  address?: string;
  city?: string;
  region?: string;
  postalCode?: string;
  countryCode?: string;
  addressNature?: 'COMMERCIAL' | 'RESIDENTIAL';
}

/** 代录补充里一件包裹要补的格。毛重两格、外廓四格各是一组,服务端按组整换;装箱分配只随货物明细整段重报。 */
export interface OnBehalfParcelPatch {
  parcelId: string;
  declaredWeightValue?: string;
  declaredWeightUnit?: string;
  declaredLength?: string;
  declaredWidth?: string;
  declaredHeight?: string;
  declaredDimensionsUnit?: string;
  platformBoxLabel?: string;
  packing?: PackingDraft[];
}

/**
 * 代录补充的草案（dox/decisions.md「运单代录」）：只带客户这次补的那几格，其余由服务端照当前提交版本原样带过来。
 * basisSubmissionVersionId 是代录的人看着补的那一版；货物明细与平台货件带了就整段换。
 */
export interface OnBehalfSupplementDraft {
  shipmentRequestId: string;
  basisSubmissionVersionId: string;
  /** 客户补充指令的原件引用。 */
  original: string;
  requestedServiceProduct?: string;
  sender?: OnBehalfPlacePatch;
  recipient?: OnBehalfPlacePatch;
  parcels?: OnBehalfParcelPatch[];
  goods?: GoodsDraft;
  platformShipment?: { platform: string; shipmentId: string; referenceId?: string };
}

export interface CancellationDraft {
  /** 委托标识(运单号在提交前解析成它)。 */
  shipmentRequestId: string;
  /** 目标包裹标识(委托当前提交版本的成员)。 */
  parcelId: string;
  /** 取消原因。 */
  reason: string;
  /** 客户提出取消的时刻(RFC 3339)。 */
  requestedAt: string;
  /** 客户取消指令的原件引用。 */
  original: string;
}

/**
 * 复核完成草案。**故意不带任何「谁在签」的格。**
 *
 * 复核人、授权依据与证据引用不在这里:那三样是「谁在签」,由 PAR-INT-01 的接入面从
 * 已认证的操作员身份翻译出来(ManualReviewCompletionIntake 的注释:采信自报的复核人
 * 等于让任何调用方替任何角色签复核)。页面把它们填成任何值都是伪造采信身份,哪怕
 * 填的是「开发用」占位。这里送的都是页面自己手上的事实:审的是哪一份、理由是什么。
 */
export interface ManualReviewCompletionDraft {
  shipmentRequestId: string;
  /**
   * 操作员看过的那一份提交版本,取自队列行。复核挂在版本的判断任务上;不指名版本,新版本
   * 形成之后按旧页面提交,服务端就分不清这份复核签给了谁,只能把它签到新版本头上。
   */
  submissionVersionId: string;
  /** 复核理由。模板保证非空白后才提交。 */
  reason: string;
}

/** 主动拒绝草案。决定人同样不在这里,理由同上——授权由编排去问 party-commercial。 */
export interface ActiveRejectionDraft {
  shipmentRequestId: string;
  reason: string;
}

/**
 * 授权处置草案:审的是哪一份(委托 + 队列行上看到的那个提交版本)、选哪个去向、理由是什么——
 * 都是页面自己手上的事实。版本随草案送出,是因为处置挂在版本的判断任务上:处置人看的是某一份
 * 提交版本上的受限项,不指名版本就分不清签给了谁。
 * 处置人、授权依据与证据引用不在这里,理由与复核完成草案同一条:那是「谁在签」,由 PAR-INT-01
 * 的接入面从已认证的操作员身份翻译;页面填成任何值都是伪造采信身份。授权由编排去问
 * party-commercial(处置权与复核权、拒绝权互不蕴含),前端不自判。
 */
export interface AuthorizedDispositionDraft {
  shipmentRequestId: string;
  submissionVersionId: string;
  choice: AuthorizedDispositionChoice;
  reason: string;
}

/**
 * 释放拒收处理草案:册上哪一笔(委托 + 版本 + 控制关联,取自查阅行)、做哪一种动作、依据是什么。
 * 处理人不在这里:那是「谁在签」,由服务端从已认证的操作员身份翻译;页面填成任何值都是伪造采信身份。
 */
export interface ControlReleaseRefusalHandlingDraft {
  shipmentRequestId: string;
  submissionVersionId: string;
  controlResultId: string;
  action: ControlReleaseRefusalAction;
  basis: string;
}

// ---- 收寄后处置(UC-PS-006;ADR-0332、ADR-0341) ----
// 四个端点的响应形状镜像 internal/parcelshipment/adapters/http 的
// query_post_intake_disposition_requests.go、decide_post_intake_disposition.go、post_intake_manual_items.go。

export type PostIntakeDirection = 'CONTINUE' | 'INTERCEPT' | 'REDIRECT' | 'RETURN' | 'TERMINATE_SERVICE';

/** 等回应的停止请求。请求方、授权、原因与请求时间在先于保全落下的待处置记录上为空。 */
export interface PostIntakeDispositionRequestRow extends ParcelShipmentRef {
  requestKey: string;
  parcelId: string;
  origin: string;
  intakeBefore?: string;
  cancellation?: string;
  requester?: string;
  authority?: string;
  reason?: string;
  requestedAt?: string;
  recordedAt: string;
  currentVersion: number;
}

/** pendingCount 是等回应的全部票数,不随翻页变;truncated 与 page.next 不为 null 同义,页面看 page。 */
export interface PostIntakeDispositionRequestsResponseBody {
  outcome: 'POST_INTAKE_DISPOSITION_REQUESTS_LISTED';
  pendingCount: number;
  truncated: boolean;
  requests: PostIntakeDispositionRequestRow[];
  page: CataloguePage;
}

export interface PostIntakeDispositionDecisionDraft {
  parcel: string;
  supersedes: number;
  direction: PostIntakeDirection;
  requestKey?: string;
  destination?: string;
  basis: string;
}

export interface PostIntakeDispositionDecisionRecord {
  version: number;
  supersedes: number;
  direction: string;
  source: string;
  requestKey?: string;
  destination?: string;
  responsibilityStart: string;
  decidedAt: string;
  ownerRequests: { owner: string; action: string }[];
}

export interface PostIntakeDispositionDecisionResponseBody {
  outcome: string;
  finalBasis?: string;
  decision?: PostIntakeDispositionDecisionRecord;
}

export type ManualItemOutcome = 'HANDLED' | 'UNABLE';

export interface PostIntakeManualItemRow extends ParcelShipmentRef {
  parcelId: string;
  decisionVersion: number;
  owner: string;
  action: string;
  direction: string;
  destination?: string;
  decidedAt: string;
  currentVersion: number;
  supersededByLaterDecision: boolean;
  /** 登「已处理」时要报的网点是哪一种:在哪办的,或从哪起运;不用报的缺席。 */
  nodeQuestion?: 'HANDLED_AT' | 'DEPARTS_FROM';
  /** 货最近一次在哪个网点手里;leftAt 缺席即还在。空数组即网点作业没有这件货的控制记录。 */
  whereabouts: { node: string; since: string; leftAt?: string }[];
  result?: { outcome: string; note: string; node?: string; handledBy: string; handledAt: string };
}

export interface PostIntakeManualItemsResponseBody {
  outcome: 'POST_INTAKE_MANUAL_ITEMS_LISTED';
  pendingCount: number;
  truncated: boolean;
  items: PostIntakeManualItemRow[];
}

/**
 * 待登记清单那一支翻页,多一格 page;pendingCount 是全部未登记的项数,不随翻页变,truncated 与 page.next 不为
 * null 同义。按包裹读回是有界查找,答的是上面那一形,不带 page。
 */
export interface PostIntakeManualItemsPageResponseBody extends PostIntakeManualItemsResponseBody {
  page: CataloguePage;
}

export interface PostIntakeManualItemResultDraft {
  parcel: string;
  decisionVersion: number;
  owner: string;
  action: string;
  outcome: ManualItemOutcome;
  note: string;
  node?: string;
}

export interface PostIntakeManualItemResultResponseBody {
  outcome: string;
  item?: PostIntakeManualItemRow;
}

// ---- 调用结果 ----
//
// 与主数据各页同一套结果代数,不另抄一份:列表读口经 use-catalogue-cursor 翻页,那边收的就是这一形。
export type { ApiResult } from '../catalogue-api';

/** 运单代录三口的路径。页面拿同一个串去问授予自查带回的端点表对照，明确没有那一种授予时不摆表单。 */
export const onBehalfSubmissionPath = '/shipment-requests-on-behalf';
export const onBehalfWithdrawalPath = '/shipment-request-withdrawals-on-behalf';
export const onBehalfCancellationPath = '/shipment-request-parcel-cancellations-on-behalf';

export function submitShipmentRequest(
  draft: OnBehalfShipmentRequestDraft,
): Promise<ApiResult<SubmitResponseBody>> {
  return post<SubmitResponseBody>(onBehalfSubmissionPath, draft);
}

export function supplementShipmentRequest(
  draft: OnBehalfSupplementDraft,
): Promise<ApiResult<SupplementResponseBody>> {
  return post<SupplementResponseBody>('/shipment-request-supplements-on-behalf', draft);
}

export function withdrawShipmentRequest(
  draft: WithdrawalDraft,
): Promise<ApiResult<WithdrawalResponseBody>> {
  return post<WithdrawalResponseBody>(onBehalfWithdrawalPath, draft);
}

export function cancelParcel(
  draft: CancellationDraft,
): Promise<ApiResult<CancellationResponseBody>> {
  return post<CancellationResponseBody>(onBehalfCancellationPath, draft);
}

/** 运单列表,收哪些键见 ports.ShipmentRequestViewPages。 */
export function listShipmentRequestViews(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<ViewsPageResponseBody>> {
  return exchange<ViewsPageResponseBody>(catalogueRequestPath('/shipment-request-views', conditions, after), { method: 'GET' });
}

/**
 * 一个号对上的一件包裹(parcelshipment ports.ParcelNumberMatch)。kind 说这个号是什么:PARCEL_ID 包裹号、SHIPMENT_REQUEST_ID 与
 * DOCUMENT_NUMBER 代表整票货(每件各一条)、CUSTOMER_PARCEL_NUMBER / CHANNEL_PARCEL_NUMBER / PLATFORM_BOX_LABEL 是别人给的号,
 * 只在给号的那一方里唯一,一个号可能对上几件。没对上的号不在答复里。
 */
export interface ParcelNumberMatch {
  number: string;
  kind: string;
  parcel: string;
  /** 这件包裹已经取消;没取消时整键缺席。 */
  cancelled?: boolean;
  shipmentRequestId: string;
  documentNumber?: string;
  /** 那张运单的客户；旧后端不答这一格。 */
  customerAccountId?: string;
}

/** 一次最多问几个号(shipmenthttp 的上限)。 */
export const parcelNumbersPerRequest = 100;

/** 照单据上抄来的号找包裹:逐字比,只在已受理的运单里找。 */
export function lookUpParcelNumbers(numbers: readonly string[]): Promise<ApiResult<{ outcome: 'LISTED'; matches: ParcelNumberMatch[] }>> {
  return exchange(`/shipment-parcel-numbers?numbers=${numbers.map(encodeURIComponent).join(',')}`, { method: 'GET' });
}

/** 按运单号(单据号)在可见范围里找运单:逐字比,没有是空列表(ADR-0355 决定十一「可按单据号检索」)。 */
export function findShipmentRequestViewsByDocumentNumber(
  documentNumber: string,
): Promise<ApiResult<ViewsListResponseBody>> {
  return exchange<ViewsListResponseBody>(
    `/shipment-request-views?documentNumber=${encodeURIComponent(documentNumber)}`,
    { method: 'GET' },
  );
}

/**
 * 按一组委托标识在可见范围里取回运单概要(别的上下文的页面据此显运单号,ADR-0355 决定十一)。一次至多
 * SHIPMENT_IDS_PER_LOOKUP 个,多了由调用方分批;看不见的与查无的都不在答复里,读口不说是哪一种。
 */
export function findShipmentRequestViewsByIds(
  shipmentRequestIds: readonly string[],
): Promise<ApiResult<ViewsListResponseBody>> {
  // 逗号本身不编码:读口按它分段,标识里没有逗号;每个标识各自按 URI 组件编码。
  return exchange<ViewsListResponseBody>(
    `/shipment-request-views?shipmentRequestIds=${shipmentRequestIds.map(encodeURIComponent).join(',')}`,
    { method: 'GET' },
  );
}

/** 读口一次收的委托标识上限(shipmenthttp 的 maxShipmentRequestIDsPerLookup);超出是坏请求,所以分批问。 */
export const SHIPMENT_IDS_PER_LOOKUP = 100;

export function findShipmentRequestView(
  shipmentRequestId: string,
): Promise<ApiResult<ViewDetailResponseBody>> {
  return exchange<ViewDetailResponseBody>(
    `/shipment-request-views?shipmentRequestId=${encodeURIComponent(shipmentRequestId)}`,
    { method: 'GET' },
  );
}

/** 复核队列,收哪些键见 ports.AcceptanceReviewQueuePages。 */
export function listAcceptanceReviewQueue(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<AcceptanceReviewQueueListResponseBody>> {
  return exchange<AcceptanceReviewQueueListResponseBody>(
    catalogueRequestPath('/acceptance-review-queue', conditions, after),
    { method: 'GET' },
  );
}

export function findAcceptanceReviewCase(
  shipmentRequestId: string,
): Promise<ApiResult<AcceptanceReviewCaseResponseBody>> {
  return exchange<AcceptanceReviewCaseResponseBody>(
    `/acceptance-review-queue?shipmentRequestId=${encodeURIComponent(shipmentRequestId)}`,
    { method: 'GET' },
  );
}

/** 授权处置队列,收哪些键见 ports.AuthorizedDispositionQueuePages。 */
export function listAuthorizedDispositionQueue(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<AuthorizedDispositionQueueListResponseBody>> {
  return exchange<AuthorizedDispositionQueueListResponseBody>(
    catalogueRequestPath('/authorized-disposition-queue', conditions, after),
    { method: 'GET' },
  );
}

export function disposeShipmentRequest(
  draft: AuthorizedDispositionDraft,
): Promise<ApiResult<AuthorizedDispositionResponseBody>> {
  return post<AuthorizedDispositionResponseBody>('/shipment-requests/authorized-dispositions', draft);
}

/** 释放未受理册,收哪些键见 ports.ControlReleaseRefusalPages。 */
export function listControlReleaseRefusals(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<ControlReleaseRefusalListResponseBody>> {
  return exchange<ControlReleaseRefusalListResponseBody>(
    catalogueRequestPath('/control-release-refusals', conditions, after),
    { method: 'GET' },
  );
}

export function handleControlReleaseRefusal(
  draft: ControlReleaseRefusalHandlingDraft,
): Promise<ApiResult<ControlReleaseRefusalHandlingResponseBody>> {
  return post<ControlReleaseRefusalHandlingResponseBody>('/control-release-refusal-handlings', draft);
}

/** 等回应的停止请求,收哪些键见 ports.PostIntakeDispositionRequestPages。 */
export function listPostIntakeDispositionRequests(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<PostIntakeDispositionRequestsResponseBody>> {
  return exchange<PostIntakeDispositionRequestsResponseBody>(
    catalogueRequestPath('/post-intake-disposition-requests', conditions, after),
    { method: 'GET' },
  );
}

export function decidePostIntakeDisposition(
  draft: PostIntakeDispositionDecisionDraft,
): Promise<ApiResult<PostIntakeDispositionDecisionResponseBody>> {
  return post<PostIntakeDispositionDecisionResponseBody>('/post-intake-disposition-decisions', draft);
}

/** 处置决定链上的一份决定,版本小的在前;决定人是「发行方#sub」。 */
export interface PostIntakeDispositionChainEntry {
  version: number;
  supersedes: number;
  direction: string;
  source: string;
  requestKey?: string;
  destination?: string;
  decidedBy: string;
  basis: string;
  decidedAt: string;
}

export interface PostIntakeDispositionChainResponseBody {
  outcome: string;
  parcelId: string;
  decisions: PostIntakeDispositionChainEntry[];
  /** 这件包裹登过的收尾，按登记先后；更正另有一条。 */
  completions?: PostIntakeCompletionEntry[];
}

/** 处置办完之后包裹的结果：退到了、服务终止了、丢了。 */
export type PostIntakeCompletionOutcomeKind = 'RETURN_COMPLETED' | 'SERVICE_TERMINATED' | 'PARCEL_LOST';

export interface PostIntakeCompletionEntry {
  dispositionVersion: number;
  outcome: string;
  evidence: string;
  occurredAt: string;
  registeredBy: string;
  registeredAt: string;
}

export interface PostIntakeCompletionDraft {
  parcel: string;
  dispositionVersion: number;
  outcome: PostIntakeCompletionOutcomeKind;
  evidence: string;
  occurredAt: string;
}

export interface PostIntakeCompletionResponseBody {
  outcome: string;
  dispositionVersion?: number;
  final?: { version: string; outcome: string; kind: string; effectiveAt: string };
}

/** 登记处置办完了：包裹随之到终局。 */
export function completePostIntakeDisposition(draft: PostIntakeCompletionDraft): Promise<ApiResult<PostIntakeCompletionResponseBody>> {
  return post<PostIntakeCompletionResponseBody>('/post-intake-disposition-completions', draft);
}

/** 一件包裹的处置决定链:改去向前先读出当前那一份。看不见与没决定过一样答空链。 */
export function findPostIntakeDispositionChain(parcel: string): Promise<ApiResult<PostIntakeDispositionChainResponseBody>> {
  return exchange<PostIntakeDispositionChainResponseBody>(
    `/post-intake-disposition-chains?parcel=${encodeURIComponent(parcel)}`,
    { method: 'GET' },
  );
}

/** 本租户尚未登记结果的项,收哪些键见 ports.PostIntakeManualItemPages。 */
export function listPostIntakeManualItems(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<PostIntakeManualItemsPageResponseBody>> {
  return exchange<PostIntakeManualItemsPageResponseBody>(
    catalogueRequestPath('/post-intake-disposition-manual-items', conditions, after),
    { method: 'GET' },
  );
}

/** 读回这件包裹名下全部项连同结果:有界查找,不翻页,不与翻页参数同带。 */
export function findPostIntakeManualItemsOfParcel(parcel: string): Promise<ApiResult<PostIntakeManualItemsResponseBody>> {
  return exchange<PostIntakeManualItemsResponseBody>(
    `/post-intake-disposition-manual-items?parcel=${encodeURIComponent(parcel)}`,
    { method: 'GET' },
  );
}

export function registerPostIntakeManualItemResult(
  draft: PostIntakeManualItemResultDraft,
): Promise<ApiResult<PostIntakeManualItemResultResponseBody>> {
  return post<PostIntakeManualItemResultResponseBody>('/post-intake-disposition-manual-item-results', draft);
}

/** 面单交易,收哪些键见 ports.LabelTransactionPages。 */
export function listLabelTransactions(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<LabelTransactionsListResponseBody>> {
  return exchange<LabelTransactionsListResponseBody>(
    catalogueRequestPath('/label-transactions', conditions, after),
    { method: 'GET' },
  );
}

/** 还要出面单的一件:它最近那一笔面单交易与最近一次择优,都没有过即缺席。 */
export interface UnlabelledParcelRow {
  parcelId: string;
  customerParcelNumber?: string;
  /** 客户要停、还没定去向的那一刻。 */
  stopRequestedAt?: string;
  lastTransaction?: {
    transactionId: string;
    transactionResult: string;
    channelAccount: string;
    establishedAt: string;
    parcelAccepted: boolean;
    parcelIdentifier?: string;
    parcelResultReason?: string;
    followUpKinds: string[];
  };
  lastSelection?: { decisionId: string; conclusion: string; mapping: string; decidedAt: string };
}

/** 还有件要出面单的一票;parcels 只有还要出的那几件。 */
export interface UnlabelledShipmentRow extends ShipmentRequestSummary {
  acceptedAt: string;
  serviceProduct?: string;
  destinationCountry?: string;
  destinationPostalCode?: string;
  parcels: UnlabelledParcelRow[];
}

export interface UnlabelledShipmentsListResponseBody {
  outcome: 'UNLABELLED_SHIPMENTS_LISTED';
  entries: UnlabelledShipmentRow[];
  page: CataloguePage;
}

/** 已受理、还有件没有算数面单的运单,收哪些键见 ports.UnlabelledShipmentPages。 */
export function listUnlabelledShipments(conditions: CatalogueConditions = {}, after: string | null = null): Promise<ApiResult<UnlabelledShipmentsListResponseBody>> {
  return exchange<UnlabelledShipmentsListResponseBody>(catalogueRequestPath('/unlabelled-shipments', conditions, after), { method: 'GET' });
}

/** 渠道端点的一条:某个渠道账号的连接器接到哪里、凭哪个变量名取凭据。凭据的值不在答复里。 */
export interface LabelChannelEndpointRow {
  channelAccount: string;
  kind: string;
  endpoint: string;
  credentialVar: string;
  timeoutMs: number;
  settings: Record<string, string>;
  revision: number;
  registeredAt: string;
  registeredBy: string;
}

export interface LabelChannelEndpointsListResponseBody {
  outcome: string;
  rows: LabelChannelEndpointRow[];
}

/** 渠道端点查看口:每个渠道账号的最新修订,一次交回。 */
export function listLabelChannelEndpoints(): Promise<ApiResult<LabelChannelEndpointsListResponseBody>> {
  return exchange<LabelChannelEndpointsListResponseBody>('/label-channel-endpoints', { method: 'GET' });
}

/** 渠道交接清单的一张。state 取领域 LabelManifestState 原名;受理的带渠道清单号,有清单文件的带摘要。 */
export interface LabelManifestRow {
  manifest: string;
  channelAccount: string;
  serviceProvider: string;
  state: string;
  handoverDate: string;
  entryPostalCode: string;
  origin: { street: string; city: string; region: string; postalCode: string };
  entries: { transaction: string; parcel: string; identifier: string }[];
  establishedAt: string;
  submittedAt?: string;
  channelReference?: string;
  rejectionReason?: string;
  documentDigest?: string;
  documentFormat?: string;
  enteredBy?: string;
  original?: string;
  settledAt?: string;
}

export interface LabelManifestsListResponseBody {
  outcome: string;
  rows: LabelManifestRow[];
}

/** 渠道交接清单查看口:按建立时刻从新到旧,一次交回近的那些。 */
export function listLabelManifests(): Promise<ApiResult<LabelManifestsListResponseBody>> {
  return exchange<LabelManifestsListResponseBody>('/label-manifests', { method: 'GET' });
}

/** 按摘要取一份面单文件的本体(GET /label-documents?digest=…)。交回字节与文件名,或读口的 JSON 答复。 */
export function fetchLabelDocument(digest: string) {
  return exchangeMasterDataFile(`/label-documents?digest=${encodeURIComponent(digest)}`);
}

export function completeManualReview(
  draft: ManualReviewCompletionDraft,
): Promise<ApiResult<ManualReviewCompletionResponseBody>> {
  return post<ManualReviewCompletionResponseBody>(
    '/shipment-requests/manual-review-completions',
    draft,
  );
}

/** 取消与收寄(或承运商首次收件)撞了先后的一件:取消已经成立,随后到的那条事实却说货在取消之前就收了。 */
export interface CancellationOrderConflictRow extends ParcelShipmentRef {
  parcelId: string;
  boundaryKind: string;
  boundaryRef: string;
  cancellation: string;
  cancelledAt: string;
  boundaryAt: string;
  detectedAt: string;
}

export interface CancellationOrderConflictsResponseBody {
  outcome: 'CANCELLATION_ORDER_CONFLICTS_LISTED';
  unresolvedCount: number;
  truncated: boolean;
  conflicts: CancellationOrderConflictRow[];
  page: CataloguePage;
}

export type CancellationOrderDecision = 'CANCELLATION_NOT_UPHELD' | 'BOUNDARY_FACT_REFERRED';

export interface CancellationOrderDecisionResponseBody {
  outcome: string;
  decisionKind?: CancellationOrderDecision;
  decidedAt?: string;
}

export function listCancellationOrderConflicts(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<CancellationOrderConflictsResponseBody>> {
  return exchange<CancellationOrderConflictsResponseBody>(catalogueRequestPath('/cancellation-order-conflicts', conditions, after), { method: 'GET' });
}

export function decideCancellationOrderConflict(
  row: CancellationOrderConflictRow,
  decision: CancellationOrderDecision,
  basis: string,
): Promise<ApiResult<CancellationOrderDecisionResponseBody>> {
  const { parcelId: parcel, boundaryKind, boundaryRef, cancellation } = row;
  return post<CancellationOrderDecisionResponseBody>('/cancellation-order-conflict-decisions', { parcel, boundaryKind, boundaryRef, cancellation, decision, basis });
}

export function rejectShipmentRequest(
  draft: ActiveRejectionDraft,
): Promise<ApiResult<ActiveRejectionResponseBody>> {
  return post<ActiveRejectionResponseBody>('/shipment-requests/rejections', draft);
}

function post<Body>(path: string, payload: unknown): Promise<ApiResult<Body>> {
  return postJson(apiBase, path, payload);
}

function exchange<Body>(path: string, init: { method: 'GET' }): Promise<ApiResult<Body>> {
  return exchangeJson(apiBase, path, init);
}
