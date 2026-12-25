// 作业与履约两张治理查阅页的读面（GET /node-operations-records、
// GET /transport-fulfillment-records，票 admin-skeleton-closure-batch/05）。
//
// 形状以 internal/nodeoperations 与 internal/transportfulfillment 两包
// adapters/http/query_*_records.go 为准，此处只做镜像不虚构：七种册子行形状互不
// 相同，registry 是传输形状由调用方给定；响应外壳的 outcome 词与列表键已把册子
// 分开，无需回显 registry。传输与五格判读收敛在共享 catalogue-api。
//
// 页面上没有对应册子的区（节点侧的交接证据、运输侧的承运总单与
// 运输舱单）在这里也没有函数——服务端的册名封闭集刻意不含那几格（没有表就没有
// 读法，票 05 Comments），本文件不造会被 400 拒掉的查询。
//
// 两条列表读口已迁 ADR-0144（票 catalogue-read-pagination-rollout/05、06）：registry 是选册的选择器，不兼作筛选维；各册收哪些
// 排序维、筛选维与 `q` 只在 internal/*/ports/catalogue_pages.go 的声明里，答复多一格 page。

import type { ManualEntryRecord } from '../../vocabulary/provenance';
import { exchangeMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CataloguePage } from '../catalogue-query';

export type { ApiResult } from '../catalogue-api';

// ---- 节点作业查阅册（node-operations-review 页） ----

/** 册名封闭集，与传输层 ?registry= 分派同词。这一并集只收本文件 listNodeOperationsRecords 覆盖的几册。 */
export type NodeOperationsRegistry =
  | 'reception'
  | 'unidentified-item'
  | 'consolidation-unit'
  | 'consolidation-member'
  | 'measurement'
  | 'physical-control';

/**
 * 一行收寄登记。kind 是收寄判断的封闭词（INTAKE_FORMED / PENDING_IDENTIFICATION），
 * 词表在 presentation.ts；released 两键成对缺席表示实物仍在节点控制中——转出只能
 * 由权威交接引用建立，读面不代判「在库/出库」一类派生状态词。
 */
export interface ReceptionRecord {
  sourceId: string;
  kind: string;
  unit: string;
  node: string;
  deliveredBy: string;
  receivedAt: string;
  controlKind: string;
  controlEstablishedAt: string;
  controlReleasedBy?: string;
  controlReleasedAt?: string;
  serviceMarkers: string[];
  /**
   * 服务结果核对态（ADR-0186）：CHECKED（已查）/ UNREADABLE（读不动），只有 INTAKE_FORMED 行带，
   * 待识别行整键缺席。它告诉看的人 serviceMarkers 的 [] 是「查过了、没有」还是「没取得答复」。
   * 类型留 string 而不收成两值联合，同 kind：封闭集扩了、页面还没跟上时要如实露码。
   */
  serviceResultCheck?: string;
  /**
   * 身份核对态（ADR-0199 决定五）：CHECKED（已核对）/ UNCHECKED（未核对），只有 PENDING_IDENTIFICATION 行带，其余整键缺席。
   * 类型留 string，理由同 serviceResultCheck。
   */
  identityCheck?: string;
  recordedAt: string;
  /** 手工登记收寄的录入人与所凭原件，成对；设备上报与批量导入的行两键都缺席。 */
  enteredBy?: string;
  originalDocument?: string;
  /** 交付范围核对态各键（ADR-0212 决定五），与收寄答复同名同值；这一版没记时都缺席。 */
  deliveryScopeCheck?: string;
  deliveryScopeUnverifiedReason?: string;
  deliveryScopeInapplicability?: string;
  /** 这一版怎么认的：认成的包裹、扫到的号、带的补录、人的处置；旧后端不答这几格。 */
  association?: string;
  externalMark?: string;
  markSupplement?: { mark: string; recordedBy: string; basis: string };
  disposition?: IdentityDispositionRecord;
}

/**
 * 一行待识别实物登记。association 缺席说的是「登记那一刻还没有正式关联」，不是
 * 「至今没有」——身份确认由 parcel-shipment 以版本化关联形成，识别成功不回写本行。
 */
export interface UnidentifiedItemRecord {
  sourceId: string;
  unit: string;
  node: string;
  candidates: string[];
  identityConflict: boolean;
  receivedAt: string;
  association?: string;
  recordedAt: string;
  /** 这一行的判断版本，人工重核按它指名（ADR-0199 决定三）。 */
  judgmentVersion?: string;
  /**
   * 来源文档在不在。来源保全之前落下的行为 false，externalMark 随之整键缺席——那一格号码从未留存，
   * 页面写「来源未保全」，不拿空白冒充「设备没报号」。
   */
  sourcePreserved: boolean;
  /** 来源文档里的外部标识观察，原样（两端空白、Tab 照留）；设备没报号时是空串。 */
  externalMark?: string;
  /** 直接接续这一版的那一版判断版本；缺席即这一版仍是它那条链的当前有效版本。 */
  succeededBy?: string;
  /**
   * 身份核对态（ADR-0199 决定五）：UNCHECKED 那一行的 candidates 是 []，说的是没问到 parcel-shipment，不是查无此号。
   * 类型留 string，理由同收寄行的 serviceResultCheck。
   */
  identityCheck?: string;
  /**
   * 冲突来由（ADR-0211 决定一）：AMBIGUITY_ONLY / MULTIPLE_CANDIDATES / ONE_MARK_ON_TWO_UNITS，只在这一行记了身份冲突、且记了
   * 来由时出现。记冲突却整键缺席的是来由这一格落地之前的行，类型留 string，理由同上。
   */
  identityConflictCause?: string;
  /**
   * 交付范围核对态（ADR-0212 决定五）：VERIFIED / UNVERIFIED / UNCONFIGURED，未证另带原因，依据不适用再带细分；这一版没做范围推导（未核对、
   * 追加给先到那件的冲突版、处置版与这一格落地之前的行）都缺席。类型留 string，理由同 serviceResultCheck。
   */
  deliveryScopeCheck?: string;
  deliveryScopeUnverifiedReason?: string;
  deliveryScopeInapplicability?: string;
  /** 这一版来源里上报的交付范围依据引用，与收寄载荷同一个形；来源没带（或来源未保全）即缺席。 */
  deliveryScopeBasis?: { kind: string; id: string };
  /** 这件实物此刻最后归入的送站交接单；没归入过即缺席。 */
  assignedHandoverNote?: string;
  /**
   * 这一版来源里补录的号、补录人与所凭依据（补录货物上的号码），成套出现；没补录过即缺席。externalMark 照旧是送站时原样扫到的号，
   * 此刻身份核对问的是补录的号。
   */
  markSupplement?: { mark: string; recordedBy: string; basis: string };
}

/**
 * 一份身份冲突处置文档（ADR-0210 决定三；票 no-reception-identity/06）。result 是 DESIGNATED（指定一件）或 NONE_OF_CANDIDATES
 * （确认都不是）；parcel 与 coDisposedUnits 只在指定一件时出现，excluded 只在确认都不是时出现。operator 写作
 * `OPERATOR/<发行方>#<sub>`；disposedAt 是服务端的形成时刻。
 */
export interface IdentityDispositionRecord {
  disposedVersion: string;
  unit: string;
  result: string;
  parcel?: string;
  excluded?: string[];
  coDisposedUnits?: { unit: string; version: string }[];
  basis: string;
  operator: string;
  disposedAt: string;
}

/**
 * 一个集运单元实例。phase 三相封闭词（OPEN / SEALED / CLOSED）；memberCount 是
 * 当前成员数不是成员清单；latestSeal 两键成对缺席即从未封装过，sealCount 把
 * 「从未封装」与「重新封装过」分开。
 *
 * openedSourceId 与 openedBy 是开启那一次作业的来源与执行方，三相上恒在场；
 * latestSealSourceId 与 latestSealPerformedBy 是最近一次封装的同两件，与
 * latestSeal 同缺同在。来源身份要与执行方一起显示，因为**分辨一线过渡期导入
 * 进来的事实与设备扫描的事实靠的是它**——执行方在两条路上可以是同一个人。
 */
export interface ConsolidationUnitRecord {
  unitId: string;
  asset: string;
  phase: string;
  memberCount: number;
  sealCount: number;
  openedSourceId: string;
  openedBy: string;
  latestSeal?: string;
  latestSealSourceId?: string;
  latestSealPerformedBy?: string;
  latestSealedAt?: string;
  closedAt?: string;
}

/**
 * 一行实际测量：一次称重量方，毛重与长宽高恒在场，各带自己的单位，都是登记时的原数。
 * voided 恒在场：false 是仍有效。录入人与原件只在手工录入时出现。
 */
export interface ActualMeasurementRecord {
  sourceId: string;
  objectKind: string;
  objectId: string;
  weightValue: string;
  weightUnit: string;
  length: string;
  width: string;
  height: string;
  dimensionUnit: string;
  occurredAt: string;
  recordedAt: string;
  location: string;
  basis: string;
  performedBy: string;
  voided: boolean;
  enteredBy?: string;
  originalDocument?: string;
  /** 那一次作废，只在 voided 为真时在场；旧后端不答这一格。 */
  voiding?: { reason: string; performedBy: string; enteredBy?: string; recordedAt: string };
}

/** 一次装进或取出：action 是 ADD_MEMBER / REMOVE_MEMBER。 */
export interface ConsolidationMemberRecord {
  sourceId: string;
  action: string;
  unitId: string;
  member: string;
  performedBy: string;
  occurredAt: string;
  recordedAt: string;
}

/** 一版交接在一个方向上推进了网点控制没有：direction 是 OUT / IN，outcome 是 ADVANCED / NOT_ADVANCED，没推进的带原因。 */
export interface PhysicalControlTransitionRecord {
  handoverObject: string;
  handoverScope: string;
  handoverVersion: string;
  direction: string;
  outcome: string;
  reason?: string;
  unit?: string;
  node?: string;
  transferredAt?: string;
  occurredAt: string;
  recordedAt: string;
}

export type NodeOperationsListResponseBody =
  | { outcome: 'RECEPTIONS_LISTED'; receptions: ReceptionRecord[]; page: CataloguePage }
  | { outcome: 'UNIDENTIFIED_ITEMS_LISTED'; items: UnidentifiedItemRecord[]; page: CataloguePage }
  | { outcome: 'CONSOLIDATION_UNITS_LISTED'; units: ConsolidationUnitRecord[]; page: CataloguePage }
  | { outcome: 'CONSOLIDATION_MEMBERS_LISTED'; members: ConsolidationMemberRecord[]; page: CataloguePage }
  | { outcome: 'MEASUREMENTS_LISTED'; measurements: ActualMeasurementRecord[]; page: CataloguePage }
  | { outcome: 'PHYSICAL_CONTROL_TRANSITIONS_LISTED'; transitions: PhysicalControlTransitionRecord[]; page: CataloguePage };

interface NodeBodyByRegistry {
  reception: Extract<NodeOperationsListResponseBody, { outcome: 'RECEPTIONS_LISTED' }>;
  'unidentified-item': Extract<
    NodeOperationsListResponseBody,
    { outcome: 'UNIDENTIFIED_ITEMS_LISTED' }
  >;
  'consolidation-unit': Extract<
    NodeOperationsListResponseBody,
    { outcome: 'CONSOLIDATION_UNITS_LISTED' }
  >;
  'consolidation-member': Extract<NodeOperationsListResponseBody, { outcome: 'CONSOLIDATION_MEMBERS_LISTED' }>;
  measurement: Extract<NodeOperationsListResponseBody, { outcome: 'MEASUREMENTS_LISTED' }>;
  'physical-control': Extract<NodeOperationsListResponseBody, { outcome: 'PHYSICAL_CONTROL_TRANSITIONS_LISTED' }>;
}

/** 节点作业查阅一问的条件：registry 选哪本册，保持原义、不兼作筛选维（ADR-0144 决定四），但同样进游标摘要。 */
export type NodeOperationsConditions<Registry extends NodeOperationsRegistry> = CatalogueConditions & {
  readonly selectors: { readonly registry: Registry };
};

export function nodeOperationsConditions<Registry extends NodeOperationsRegistry>(
  registry: Registry,
  conditions: Omit<CatalogueConditions, 'selectors'> = {},
): NodeOperationsConditions<Registry> {
  return { ...conditions, selectors: { registry } };
}

/** 返回类型按条件里的 registry 收窄：各册行形状互不相同，页面按区择形状。收哪些键见 ports 上同名册的声明。 */
export function listNodeOperationsRecords<Registry extends NodeOperationsRegistry>(
  conditions: NodeOperationsConditions<Registry>,
  after: string | null = null,
): Promise<ApiResult<NodeBodyByRegistry[Registry]>> {
  return exchangeMasterData<NodeBodyByRegistry[Registry]>(
    catalogueRequestPath('/node-operations-records', conditions, after),
  );
}

// ---- 运输履约五册（transport-fulfillment-review 页） ----

export type TransportFulfillmentRegistry =
  | 'transport-schedule'
  | 'capacity-pool'
  | 'transport-handover'
  | 'effective-delivery'
  | 'carrier-master-document'
  | 'booking-request'
  | 'booking-answer-bounce'
  | 'transport-preparation'
  | 'delivery-dispatch-pending'
  | 'open-delivery-task'
  | 'delivered-attempt';

/**
 * 一个具体班次。没有执行准备键、也没有实际执行键——那两组在存储上没有登记格
 * （班次行只登身份、方向与出发时刻），缺席说的是「无处可登」，页面不代填
 * 「未出发」一类派生状态词。
 */
export interface TransportScheduleRecord {
  scheduleId: string;
  /** 旧读面的运行方向；今天的读面改带两端网点，这一键缺席。 */
  direction?: string;
  departsAt: string;
  recordedAt: string;
  // 以下各键是读面随班次行带出的（按模板生成的班次带模板与运行日）；缺席即这一行没有，页面显「—」不补。
  version?: number;
  connection?: string;
  fromNode?: string;
  toNode?: string;
  arrivesAt?: string;
  serviceScope?: string;
  origin?: string;
  template?: string;
  templateVersion?: number;
  runningDate?: string;
}

/**
 * 一个容量池。四量各自照实转写为十进制计数串（服务端防 2^53 取整），不互相
 * 抵扣——可用量是领域按时点算的判断，读面不代算；单位随维度引用给出，不同池
 * 之间不换算。
 */
export interface CapacityPoolRecord {
  poolId: string;
  schedule: string;
  unit: string;
  capacity: string;
  reserved: string;
  released: string;
  consumed: string;
  recordedAt: string;
}

/**
 * 一个权威交接判断版本。verdict 三值封闭词（HANDED_OVER / REFUSED /
 * PENDING_CONFIRMATION），词表在 presentation.ts；basis 只在拒收与待确认上在场；
 * corrects 两键成对缺席即首登版本——一行一版本，更正是新行指回前版。
 */
export interface TransportHandoverRecord {
  object: string;
  scope: string;
  version: string;
  releasedBy: string;
  receivedBy: string;
  verdict: string;
  basis?: string;
  correctsVersion?: string;
  correctedAt?: string;
  judgedAt: string;
  recordedAt: string;
  /** 登记方声明的交出、接收、去向节点；没声明的那格缺席。 */
  releasingNode?: string;
  receivingNode?: string;
  onwardNode?: string;
  gateReading?: string;
  /** 只在这一版是人工照交接单登记的时在场；缺席即作业设备报来的。 */
  manualEntry?: ManualEntryRecord;
}

/**
 * 一行当前版有效交付结果。proof 是交付证明引用不是证据内容——「已签收」不是可
 * 直接修改的状态，更正走新判断版本（corrects 两键在场即更正版）。
 */
export interface EffectiveDeliveryRecord {
  object: string;
  attempt: string;
  version: string;
  place: string;
  method: string;
  recipient: string;
  proof: string;
  correctsVersion?: string;
  correctedAt?: string;
  occurredAt: string;
  recordedAt: string;
  /** 只在这一版是人工照签收单登记的时在场；缺席即作业设备报来的。 */
  manualEntry?: ManualEntryRecord;
  /** 在场即这份签收已撤销，不再算数；重新派送的签收是另一次派送尝试的另一行。 */
  revocation?: { revokedAt: string; reason: string; originalDocument: string; revokedBy: string; recordedAt: string };
}

/**
 * 一行总单版本（ADR-0113）。standing 三值封闭词（IN_FORCE / REVOKED / SUPERSEDED）；
 * supersedes 与 changedAt 成对缺席即首版——一行一版本，撤销、替代、关联重述都是新行
 * 回指前版；replacedBy 只在已替代上在场；commission / booking 是可缺引用；
 * associationCount 是关联子表的行数（十进制计数串），关联本体不在列面展开。所引委托、订舱在册时各带单据号或无号原因
 * （…DocumentNumber / …DocumentNumberAbsence），引用为空或单据不在册时两键都缺席（ADR-0355 决定十一）。
 */
export interface CarrierMasterDocumentRecord {
  document: string;
  version: string;
  issuer: string;
  scope: string;
  commission?: string;
  booking?: string;
  standing: string;
  supersedes?: string;
  replacedBy?: string;
  associationCount: string;
  changedAt?: string;
  recordedAt: string;
  commissionDocumentNumber?: string;
  commissionDocumentNumberAbsence?: string;
  bookingDocumentNumber?: string;
  bookingDocumentNumberAbsence?: string;
}

/** 订舱名下的一份承运答复（bookingAnswerBody）。quantity 是接受量，只在接受上在场；basis 可缺。 */
export interface BookingAnswerRecord {
  booking: string;
  answer: string;
  outcome: string;
  quantity?: number;
  basis?: string;
  decidedAt: string;
  recordedAt: string;
  /** 只在这份答复是人工录入的时在场；缺席即承运方系统答的。 */
  manualEntry?: ManualEntryRecord;
}

/**
 * 一次订舱（bookingRequestRowBody）。standing 是读口派生的状态词，页面原词示文、不另算；取消不进 standing，
 * cancelledAt 缺席即没有取消。submittedBy / cancelledBy 没记下时整键缺席（票 180）。
 *
 * booking 与 commission 是订舱、委托的标识（登记方生成的幂等键；booking 也是承运答复认单的键）。documentNumber 是订舱的
 * 单据号，没有号时缺席、改由 documentNumberAbsence 说原因（ISSUED_BEFORE_NUMBERING / NUMBERING_TIME_ZONE_NOT_CONFIGURED）；
 * commissionDocumentNumber 是所属委托的单据号，委托没有号时缺席、改由 commissionDocumentNumberAbsence 说原因；委托行没读到时
 * 两键都缺席（ADR-0355 决定十一）。
 */
export interface BookingRequestRecord {
  booking: string;
  commission: string;
  schedule: string;
  quantity: number;
  unit: string;
  requestedAt: string;
  cancelledAt?: string;
  recordedAt: string;
  standing: string;
  currentAnswer?: BookingAnswerRecord;
  answers: BookingAnswerRecord[];
  submittedBy?: string;
  cancelledBy?: string;
  documentNumber?: string;
  documentNumberAbsence?: string;
  commissionDocumentNumber?: string;
  commissionDocumentNumberAbsence?: string;
}

/** 挡回册一行。basis 两格封闭词（BOOKING_NOT_REGISTERED / SOURCE_NOT_SERVICE_PROVIDER）；count 是十进制计数串。 */
export interface BookingAnswerBounceRecord {
  source: string;
  booking: string;
  answer: string;
  basis: string;
  firstBouncedAt: string;
  lastBouncedAt: string;
  count: string;
}

/** 一份运输准备结果。selectedSchedule 只在已准备上在场；candidates 是判断当时的候选。 */
export interface TransportPreparationRecord {
  plannedLeg: string;
  object: string;
  rule: string;
  outcome: string;
  connection: string;
  fromNode: string;
  toNode: string;
  windowStart: string;
  windowEnd: string;
  demandSource: string;
  demandAnchor?: string;
  demand: { dimension: string; amount: string; unit: string }[];
  selectedSchedule?: string;
  candidates: { schedule: string; version: number; departsAt: string; arrivesAt: string; verdict: string }[];
  judgedAt: string;
  recordedAt: string;
}

/** 派送待形成册上还没形成的一件。missing 是缺件名单的原词。 */
export interface DeliveryDispatchPendingRecord {
  segment: string;
  object: string;
  entryBasis: string;
  missing: string[];
  firstAnsweredAt: string;
  lastAnsweredAt: string;
  lastAskedAt: string;
}

/** 一项开着的末端派送任务（挑选册）：工作范围原样，货按对象升序。登派送结果时挑一行，任务、地点、窗口与货一起带进表单。 */
export interface OpenDeliveryTaskRecord {
  task: string;
  place: string;
  windowFrom: string;
  windowTo: string;
  conditions: string;
  openedAt: string;
  objects: string[];
}

/** 一次至少有一件妥投的派送尝试（挑选册）：逐件是此刻的结果，待确认后更正过的取更正那一格。登有效交付时挑一行。 */
export interface DeliveredAttemptRecord {
  attempt: string;
  task: string;
  executedBy: string;
  place: string;
  plannedFrom: string;
  arrivedAt: string;
  results: { object: string; outcome: string }[];
}

export type TransportFulfillmentListResponseBody =
  | { outcome: 'TRANSPORT_SCHEDULES_LISTED'; schedules: TransportScheduleRecord[]; page: CataloguePage }
  | { outcome: 'CAPACITY_POOLS_LISTED'; pools: CapacityPoolRecord[]; page: CataloguePage }
  | { outcome: 'TRANSPORT_HANDOVERS_LISTED'; handovers: TransportHandoverRecord[]; page: CataloguePage }
  | { outcome: 'EFFECTIVE_DELIVERIES_LISTED'; deliveries: EffectiveDeliveryRecord[]; page: CataloguePage }
  | {
      outcome: 'CARRIER_MASTER_DOCUMENTS_LISTED';
      masterDocuments: CarrierMasterDocumentRecord[];
      page: CataloguePage;
    }
  | { outcome: 'BOOKING_REQUESTS_LISTED'; bookings: BookingRequestRecord[]; page: CataloguePage }
  | { outcome: 'BOOKING_ANSWER_BOUNCES_LISTED'; bounces: BookingAnswerBounceRecord[]; page: CataloguePage }
  | { outcome: 'TRANSPORT_PREPARATIONS_LISTED'; preparations: TransportPreparationRecord[]; page: CataloguePage }
  | { outcome: 'DELIVERY_DISPATCH_PENDINGS_LISTED'; pendings: DeliveryDispatchPendingRecord[]; page: CataloguePage }
  | { outcome: 'OPEN_DELIVERY_TASKS_LISTED'; tasks: OpenDeliveryTaskRecord[]; page: CataloguePage }
  | { outcome: 'DELIVERED_ATTEMPTS_LISTED'; attempts: DeliveredAttemptRecord[]; page: CataloguePage };

interface TransportBodyByRegistry {
  'transport-schedule': Extract<
    TransportFulfillmentListResponseBody,
    { outcome: 'TRANSPORT_SCHEDULES_LISTED' }
  >;
  'capacity-pool': Extract<
    TransportFulfillmentListResponseBody,
    { outcome: 'CAPACITY_POOLS_LISTED' }
  >;
  'transport-handover': Extract<
    TransportFulfillmentListResponseBody,
    { outcome: 'TRANSPORT_HANDOVERS_LISTED' }
  >;
  'effective-delivery': Extract<
    TransportFulfillmentListResponseBody,
    { outcome: 'EFFECTIVE_DELIVERIES_LISTED' }
  >;
  'carrier-master-document': Extract<
    TransportFulfillmentListResponseBody,
    { outcome: 'CARRIER_MASTER_DOCUMENTS_LISTED' }
  >;
  'booking-request': Extract<
    TransportFulfillmentListResponseBody,
    { outcome: 'BOOKING_REQUESTS_LISTED' }
  >;
  'booking-answer-bounce': Extract<
    TransportFulfillmentListResponseBody,
    { outcome: 'BOOKING_ANSWER_BOUNCES_LISTED' }
  >;
  'transport-preparation': Extract<
    TransportFulfillmentListResponseBody,
    { outcome: 'TRANSPORT_PREPARATIONS_LISTED' }
  >;
  'delivery-dispatch-pending': Extract<
    TransportFulfillmentListResponseBody,
    { outcome: 'DELIVERY_DISPATCH_PENDINGS_LISTED' }
  >;
  'open-delivery-task': Extract<TransportFulfillmentListResponseBody, { outcome: 'OPEN_DELIVERY_TASKS_LISTED' }>;
  'delivered-attempt': Extract<TransportFulfillmentListResponseBody, { outcome: 'DELIVERED_ATTEMPTS_LISTED' }>;
}

/** 运输履约查阅一问的条件，registry 的身份同 NodeOperationsConditions。 */
export type TransportFulfillmentConditions<Registry extends TransportFulfillmentRegistry> = CatalogueConditions & {
  readonly selectors: { readonly registry: Registry };
};

export function transportFulfillmentConditions<Registry extends TransportFulfillmentRegistry>(
  registry: Registry,
  conditions: Omit<CatalogueConditions, 'selectors'> = {},
): TransportFulfillmentConditions<Registry> {
  return { ...conditions, selectors: { registry } };
}

/**
 * 返回类型按条件里的 registry 收窄，同 listNodeOperationsRecords。收哪些键见 ports.TransportSchedulePages、CapacityPoolPages、
 * TransportHandoverPages、EffectiveDeliveryPages、CarrierMasterDocumentPages、BookingRequestPages 与 BookingAnswerBouncePages。
 */
export function listTransportFulfillmentRecords<
  Registry extends TransportFulfillmentRegistry,
>(
  conditions: TransportFulfillmentConditions<Registry>,
  after: string | null = null,
): Promise<ApiResult<TransportBodyByRegistry[Registry]>> {
  return exchangeMasterData<TransportBodyByRegistry[Registry]>(
    catalogueRequestPath('/transport-fulfillment-records', conditions, after),
  );
}

// ---- 交接范围汇总（transport-fulfillment-review 页的范围汇总区） ----

/**
 * 一份交接范围汇总。三格计数按裁决分列，total 与 allHandedOver 是领域的派生问答，
 * 原样读取而不由页面三格相加再比对——CONTEXT 的交接硬句要求整批结论只能由对象级结果
 * 派生，前端自己算等于在页面上立第二个口径。
 */
export interface HandoverScopeSummary {
  scope: string;
  handedOver: number;
  refused: number;
  unconfirmed: number;
  total: number;
  allHandedOver: boolean;
}

/**
 * 四格结果代数，与应用层 SummarizeHandoverScopeOutcome 同词。
 *
 * `SCOPE_NOT_SUMMARIZABLE` 这一格**在类型上就没有 summary 键**：后端刻意不带它，
 * 而零说的是「这个范围有交接，只是这一格没有」，不成立说的是「这个范围还没有交接」，
 * 调用方要做的事不同。写成可缺席的 summary 会让页面能在不成立那格上读出三个零，把
 * 两件事又折回一处；判别联合让那种读法在编译期就不成立。
 */
export type HandoverScopeSummaryResponseBody =
  | { outcome: 'SCOPE_SUMMARIZED'; summary: HandoverScopeSummary }
  | { outcome: 'SCOPE_NOT_SUMMARIZABLE' }
  | { outcome: 'SCOPE_UNDECIDED'; reason: string; continuationReference: string }
  | { outcome: 'INPUT_NOT_ACCEPTED' };

/** 汇总按范围取，范围是必备维——缺席在服务端是 400，本函数不替调用方兜。 */
export function summarizeHandoverScope(
  scope: string,
): Promise<ApiResult<HandoverScopeSummaryResponseBody>> {
  return exchangeMasterData<HandoverScopeSummaryResponseBody>(
    `/transport-fulfillment-handover-scope-summary?scope=${encodeURIComponent(scope)}`,
  );
}
