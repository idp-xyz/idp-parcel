// 本目录 fetch 出口:网络目录运营查阅(GET /network-catalog,ADR-0077、票
// master-data-wiring/03)。七族按 ?family= 分派;管理台网络目录页只请求六族,
// 服务区域族由服务区域页固定 family=service-area 请求(MCP-4 终表与 MCP-3 裁决)。
// 读口已迁到 ADR-0144(票 catalogue-read-pagination/03):翻页走游标,检索与各族筛选维下推。
// 传输与五格判读收敛在共享 catalogue-api,本文件只保留本上下文的类型与查询函数。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CatalogueFacets, type CataloguePage } from '../catalogue-query';
import type { RegistrationResponseBody } from '../../components/registration';

export type { ApiResult } from '../catalogue-api';

/** 与登记口 kind / 查询参数 family 封闭集同词。 */
export type NetworkCatalogFamily =
  | 'node'
  | 'connection'
  | 'line'
  | 'service-area'
  | 'service-calendar'
  | 'availability-adjustment'
  | 'route-strategy';

export type NetworkCatalogOutcome =
  | 'NODE_VERSIONS_LISTED'
  | 'CONNECTION_VERSIONS_LISTED'
  | 'LINE_VERSIONS_LISTED'
  | 'SERVICE_AREA_VERSIONS_LISTED'
  | 'SERVICE_CALENDAR_VERSIONS_LISTED'
  | 'AVAILABILITY_ADJUSTMENTS_LISTED'
  | 'ROUTE_STRATEGY_VERSIONS_LISTED';

/** 服务区域覆盖：一个国家，可带邮编前缀与揽收（始发）、派送（目的）网点。 */
export interface ServiceAreaCoverage {
  country: string;
  postalPrefixes?: string[];
  originNodes?: string[];
  destinationNodes?: string[];
}

export interface NetworkVersionRecord {
  code?: string;
  version: number;
  /** 网点（物流节点）这一版的显示名称（ADR-0353）；没登即缺席，照旧以 code 称呼。只有网点族带这一格。 */
  displayName?: string;
  businessTimezone?: string;
  effectiveFrom?: string;
  effectiveTo?: string;
  fromNode?: string;
  toNode?: string;
  segments?: string[];
  /** 不经运输连接的线路指名的唯一网点；与 segments 互斥。 */
  soleNode?: string;
  /** 线路与路线策略的适用范围：每项是一种服务形态（这一形态的全部产品）或一个服务产品编码。 */
  applicableScopes?: string[];
  /** 路线策略的排序形态；登记方没声明即缺席。 */
  rankingForm?: string;
  /** 路线策略的冻结方式；没登即缺席，那时复核都停在「没登冻结方式」。 */
  freezeForm?: string;
  freezeRemainingSegments?: number;
  /** 路线策略的自动改路：方式与门槛（比较币种的最小单位）同在同缺，没声明即缺席。 */
  autoRerouteForm?: string;
  autoRerouteImprovementThresholdMinor?: number;
  /** 路线策略的比较币种：各段价卡币种不齐时换算到它再比；没登即缺席，那时取数侧停下不比。 */
  comparisonCurrency?: string;
  /** 服务区域的地理覆盖；没登覆盖即缺席。 */
  coverage?: ServiceAreaCoverage;
  targetKind?: string;
  targetCode?: string;
  /** 服务日历的内容格：没登的格缺席，登了 0 照出 0。两个「当日分钟」按适用对象的业务时区计。 */
  cutoffLocalMinute?: number;
  processingMinutes?: number;
  bufferMinutes?: number;
  deliveryMinutes?: number;
  deliveryDepartureLocalMinute?: number;
  kind?: string;
  source?: string;
  effectiveAt?: string;
  liftedAt?: string;
  /** 线路这一版逐段挂的成本依据；只有线路族带，没登是空数组。 */
  costBases?: LineCostBasisRecord[];
  /** 线路这一版逐段登的计价区域（ADR-0189）；只有线路族带，没登是空数组。 */
  legPricingZones?: LegPricingZoneRecord[];
}

/** 线路一段挂的成本依据。段号是 segments 的下标，段链之后那一位是交付段。 */
export interface LineCostBasisRecord {
  segmentIndex: number;
  kind: string;
  reference: string;
}

/** 线路一段登的计价区域：这一段所引的价卡没绑分区目录时，计价按这个区计。段号口径同成本依据。 */
export interface LegPricingZoneRecord {
  segmentIndex: number;
  zone: string;
  basis: string;
}

export interface NetworkCatalogListResponseBody {
  outcome: NetworkCatalogOutcome;
  versions: NetworkVersionRecord[];
  page: CataloguePage;
}

/**
 * 网络目录一问的条件。family 是册子选择器(ADR-0144 决定四):保持原义、不兼作筛选维,但与检索、筛选、排序并在同一组条件里——
 * 游标摘要覆盖它,页面的条件签名也就覆盖它,换族即回第一页。各族点名的可排维与筛选维各不相同,以读口的声明为准,这里不抄一份。
 */
export type NetworkCatalogConditions = CatalogueConditions & {
  readonly selectors: { readonly family: NetworkCatalogFamily };
};

export function networkCatalogConditions(
  family: NetworkCatalogFamily,
  conditions: Omit<CatalogueConditions, 'selectors'> = {},
): NetworkCatalogConditions {
  return { ...conditions, selectors: { family } };
}

/**
 * 「下一版叫什么」的答复（GET /network-catalog/version-numbering）。版本号由系统排、不由人起：登记表单不摆可填的版本一格，照
 * `nextVersion` 送。排法只在服务端一处——目录是分页读的，页面自己数会把页外已有的号再排一次。
 */
export interface CatalogVersionNumberingBody {
  outcome: 'NETWORK_CATALOG_VERSION_NUMBERING_READ';
  family: NetworkCatalogFamily;
  code: string;
  targetKind?: string;
  nextVersion: number;
  /** 已占住的号，升序；截止了的旧版照样占着。 */
  takenVersions: number[];
}

export function readCatalogVersionNumbering(
  family: NetworkCatalogFamily,
  subject: { code: string; targetKind?: string },
): Promise<ApiResult<CatalogVersionNumberingBody>> {
  const params = new URLSearchParams({ family, code: subject.code });
  if (subject.targetKind !== undefined) params.append('targetKind', subject.targetKind);
  return exchangeMasterData<CatalogVersionNumberingBody>(`/network-catalog/version-numbering?${params.toString()}`);
}

/** 游标缺即第一页。 */
export function listNetworkCatalog(
  conditions: NetworkCatalogConditions,
  after: string | null = null,
): Promise<ApiResult<NetworkCatalogListResponseBody>> {
  return exchangeMasterData<NetworkCatalogListResponseBody>(
    catalogueRequestPath('/network-catalog', conditions, after),
  );
}

// ---- 目录登记写面（ADR-0085，票 admin-write-faces/02 切片 02a）----
//
// 登记端点与其余命令面同挂字面量 `UnconfiguredIntake{}`：写准入不另立形，隔离读准入
// （ADR-0078）换得了读行换不了写行。因此**墙降之前提交必然答 403
// ACCESS_CHANNEL_NOT_CONFIGURED**，那是诚实答案不是接线缺陷；登记参数（PAR-INT-01，
// 实例半边）到位后由装配点换真 Intake 即点亮，本文件一行不用改。
//
// 请求体是登记快照本体，与受控登记口 `parcel-network-register -kind <族> -file` 吃的同一份形状（只差 tenant_id）。
// 形状由产品定，页面的逐格表单照它装（registration-forms.ts），JSON 原文框收的也是它。

/**
 * 逐族登记端点。路径由读口 `/network-catalog` 的册名与该族原词构成，族词与查询参数
 * `?family=`、登记口 `-kind` 逐字同一个——同一本册在读口、写口与 CLI 不换词。
 */
export const networkRegistrationEndpoints: Record<NetworkCatalogFamily, string> = {
  node: '/network-catalog-node-registrations',
  connection: '/network-catalog-connection-registrations',
  line: '/network-catalog-line-registrations',
  'service-area': '/network-catalog-service-area-registrations',
  'service-calendar': '/network-catalog-service-calendar-registrations',
  'availability-adjustment': '/network-catalog-availability-adjustment-registrations',
  'route-strategy': '/network-catalog-route-strategy-registrations',
};

/**
 * 一族一个端点，本函数按族取路径而不是按族分裂成一串同形包装。
 *
 * 传输层那边逐族各立一个端点构造函数，为的是让「把一族的译装接到另一族的端点上」在
 * 编译期就红；那条保护在这里没有落点——快照本体在前端是未翻译的 JSON，分不分函数都
 * 一样送得出去。所以这里与读口同形：族是封闭集里的一个参数（读口经 `networkCatalogConditions` 带上）。
 */
export function registerNetworkCatalogVersion(
  family: NetworkCatalogFamily,
  snapshot: unknown,
): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(
    networkRegistrationEndpoints[family],
    snapshot,
  );
}

/** 段计价区域的登记口：区域挂在线路版本的段上，不是一族版本，所以不在 networkRegistrationEndpoints 里。 */
export const legPricingZoneRegistrationEndpoint = '/network-catalog-leg-pricing-zone-registrations';

export interface LegPricingZoneRegistration {
  line_code: string;
  version: number;
  zones: { segment_index: number; zone: string; basis: string }[];
}

export function registerLegPricingZones(request: LegPricingZoneRegistration): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(legPricingZoneRegistrationEndpoint, request);
}

/**
 * 登记答案代数（`application.RegisterCatalogOutcome` 原名），逐格中文。
 *
 * `ALREADY_REGISTERED` 是同一身份的同一版再交：一行没动，登记 CLI 答的是同一格。它不说内容与在册那一版相同——版本号
 * 撞上就停，要变内容得另起版本号。三格之外的一切都不是登记册的判断。
 */
export const registrationOutcomeLabels: Record<string, string> = {
  REGISTERED: '已保存',
  REFUSED: '没有保存：内容缺了或填错了一项（见下方原因），改好后重新提交；已有的版本不受影响',
  ALREADY_REGISTERED: '这一版早已在册，这一笔没有改动：同一份再交不会重复登记；内容要变请另起一个版本号',
};

/**
 * 受理门拒绝理由（`application.CatalogRefusalReason` 原名），逐格中文。
 *
 * 逐格分开呈现而不折成一句「内容不合法」：各格的续办动作不同——缺时区要去补时区，两端
 * 相同要改端点，段链缺环要重给顺序，折成一格会让登记方去补错东西。每句先说哪里错、再说怎么改。
 */
export const registrationRefusalReasonLabels: Record<string, string> = {
  TENANT_MISSING: '没写本公司的编号；补上后重新提交',
  IDENTITY_MISSING: '没写编码，看不出登的是哪一个；补上编码',
  VERSION_MISSING: '没写版本号；第一次登填 1，以后每改一次加 1',
  TIMEZONE_MISSING: '没写时区；网点、运输和线路都要写所在时区，如 Asia/Shanghai',
  ENDPOINT_MISSING: '运输缺出发网点或到达网点；两端都要写',
  ENDPOINTS_NOT_DISTINCT: '出发网点和到达网点是同一个；改成两个不同的网点',
  CONNECTION_CODE_CARRIES_BASIS_SEPARATOR: '连接编码里带了「+」；换一个不带「+」的编码',
  SEGMENTS_MISSING: '线路没写由哪些运输组成；按先后顺序列出，只有一个派送网点、不经运输的线路改填 sole_node',
  SEGMENT_BLANK: '线路的运输里有一项是空的；补上或删掉那一项',
  SOLE_NODE_WITH_SEGMENTS: '线路既列了运输又填了 sole_node；二选一，经运输的线路删掉 sole_node',
  APPLICABLE_SCOPE_MISSING: '没写适用服务；补上这一版管哪类服务',
  APPLICABLE_SCOPE_DUPLICATED: '适用服务里同一项填了两次；删掉重复的那一项',
  EFFECTIVE_TIME_MISSING: '没写生效时间；补上从何时起生效',
  EFFECTIVE_RANGE_REVERSED: '截止时间不晚于生效时间；把截止时间改到生效时间之后，或不填截止时间',
  TARGET_KIND_UNKNOWN: '适用对象类别写错了；只能填 NODE（网点）、CONNECTION（运输）或 LINE（线路）',
  ADJUSTMENT_KIND_UNKNOWN:
    '调整种类写错了；只能填 SUSPENSION（临时停运）、CLOSURE（关闭）、RESUMPTION（恢复）或 SCOPE_ADJUSTMENT（范围调整）',
  SOURCE_MISSING: '停运或恢复没写消息来源；补上是谁通知的',
  RANKING_FORM_UNKNOWN: '排序方式写错了；填 COST_SINGLE_DIMENSION（成本最低优先），或不填',
  COVERAGE_MALFORMED: '覆盖范围写法不对：国家要用两位代码，邮编前缀要配国家一起写；改覆盖那一项',
  COVERAGE_COUNTRY_NOT_IN_CATALOGUE: '覆盖国家不在国家和地区目录里；换成目录里的两位代码，目录可在“基础数据”页查看',
  COVERAGE_COUNTRY_NOT_ENABLED: '覆盖国家本公司还没有启用，或已经停用；先到“基础数据”页启用这个国家或地区，再登记这一版区域',
  NODE_ROLE_BLANK: '揽收或派送网点里有一项是空的；补上网点编码',
  NODE_ROLE_DUPLICATED: '同一个网点在揽收或派送里写了两次；删掉重复的那一个',
  NODE_ROLES_WITHOUT_COVERAGE: '没写覆盖国家就写了揽收或派送网点；先写覆盖国家',
  CALENDAR_CONTENT_OUT_OF_RANGE: '日历里有数不对：截单与派送出车时刻要在当天之内，处理、运输和派送时长不能是负数；改那个数',
  CALENDAR_FIELD_NOT_FOR_TARGET:
    '作业时间里有一格放错了对象：网点只登截单、处理时长、派送时长与派送出车时刻，运输只登运输时长（JSON 里是 buffer_minutes）；删掉放错的那一格',
  CALENDAR_REQUIRED_FIELD_MISSING: '作业时间缺了必填的那一格：网点要登处理时长，运输要登运输时长；补上再提交',
  CALENDAR_TARGET_NOT_TIMED: '线路不登作业时间：线路的时刻由它经过的网点与运输决定，改到那些网点和连接上登',
  COST_BASIS_MALFORMED: '逐段成本写法不对：段号要在线路之内、同一段只写一条、种类与引用都要填；改那一行',
  LEG_ZONE_MALFORMED: '段计价区域写法不对：段号不能为负、同一段只写一次、区域与依据都要填，区域前后不能带空格；改那一行',
  LEG_ZONE_ALREADY_REGISTERED: '这一段已经登过计价区域；登过的不能改，要换区域就登一个新的线路版本，在新版上登',
  LEG_ZONE_WITHOUT_COST_BASIS: '给一段写了计价区域，但这一段没挂成本，或线路版本还没登；先给这一段挂上成本',
};

// ——以下为路由判断两册的检索列面(GET /route-plans,票 admin-skeleton-closure-batch/03)。
// 两册按 ?register= 分派;计划本体、无路可走判断与改路决定住在判断快照(jsonb)内,
// 属各判断口的权威读法,端点不透出,这里也不虚构。
//
// 路线规划各册的读口(这两册与下面的改路建议、成本并列)已迁到 ADR-0144:翻页走游标,检索、筛选维与排序下推。各册点名了
// 哪几维以读口的声明为准(internal/networkrouting/ports 的 catalogue_pages.go),这里不抄一份;页面怎样拼条件在 route-standing.ts。

/** 路线规划一册一问的条件。register 是册子选择器,由两册各自的读口函数带上,页面只给检索、筛选与排序。 */
export type RouteRegisterConditions = Omit<CatalogueConditions, 'selectors'>;

/** 计划适用性组;仅计划版本已有适用性登记时在场。basis/successor 逐态在场。 */
export interface RoutePlanApplicability {
  /** 封闭四态原词:CURRENTLY_EFFECTIVE/SUPERSEDED/LAPSED/CONCLUDED。 */
  state: string;
  transitionedAt: string;
  basis?: string;
  successor?: string;
}

/**
 * 成计划行上的一段（端点 plannedLegBody，ADR-0217）。kind 取 network-routing `domain.PlannedLegKind` 的原词（BETWEEN_NODES /
 * DELIVERY）；交付段的 to 是交付范围（服务区域版本引用），不是网点。各格都是字符串，时刻是 UTC 文本。
 */
export interface PlannedLegRecord {
  reference: string;
  kind: string;
  from: string;
  to: string;
  responsible: string;
  earliest: string;
  latest: string;
  windowBasis: string;
  /** 选路时这一段的成本出处：按哪张卡（方案/版本）。这一段没有出处时 cost* 一组整体缺席。 */
  costPlan?: string;
  /** 内部段的价格政策引用；外包段缺席。 */
  costPolicy?: string;
  /** 全精度比较金额，十进制串，未取整。 */
  costAmount?: string;
  costCurrency?: string;
  /** 包裹事实依据（ParcelFactsBasis 原词）。 */
  costFactsBasis?: string;
  /** 那一次试算评价的标识。 */
  costEvaluation?: string;
}

export interface InitialRouteRecord {
  customerAccountId: string;
  shipmentRequestId: string;
  acceptanceBaseline: string;
  declaredParcelId: string;
  servicePurpose: string;
  /** 判断当时委托申报的服务产品——候选线路与路由策略按它圈；委托没带产品即缺席。 */
  serviceProduct?: string;
  /** 封闭两格原词:ROUTE_FORMED/NO_CURRENT_ROUTE。 */
  conclusion: string;
  /** 仅成计划行在场。 */
  planVersion?: string;
  /** 选中的线路版本，「线路编码@版本」；仅成计划行在场。 */
  selectedLine?: string;
  /** 排序所用的路由策略版本，「策略编码@版本」；仅成计划行在场。 */
  routeStrategy?: string;
  /** 计划各段，按计划顺序；仅成计划行在场，无路可走行缺席。 */
  legs?: PlannedLegRecord[];
  applicability?: RoutePlanApplicability;
  recordedAt: string;
}

export interface InitialRouteListResponseBody {
  outcome: 'INITIAL_ROUTES_LISTED';
  judgments: InitialRouteRecord[];
  page: CataloguePage;
}

export interface RouteReassessmentRecord {
  correlationId: string;
  customerAccountId: string;
  shipmentRequestId: string;
  acceptanceBaseline: string;
  declaredParcelId: string;
  servicePurpose: string;
  /** 封闭四格原词:STILL_APPLICABLE/PLAN_LAPSED/FIRST_PLAN_FORMED/REROUTED。 */
  conclusion: string;
  reviewedPlan?: string;
  lapseBasis?: string;
  /** 封闭三态原词;缺席即本走向不评估。 */
  candidateState?: string;
  /** 封闭三态原词;缺席即未评估改路。 */
  rerouteState?: string;
  reassessedAt: string;
  recordedAt: string;
}

export interface RouteReassessmentListResponseBody {
  outcome: 'ROUTE_REASSESSMENTS_LISTED';
  reassessments: RouteReassessmentRecord[];
  page: CataloguePage;
}

/** 游标缺即第一页;不带条件即该册的缺省序第一页。 */
export function listInitialRoutes(
  conditions: RouteRegisterConditions = {},
  after: string | null = null,
): Promise<ApiResult<InitialRouteListResponseBody>> {
  return exchangeMasterData<InitialRouteListResponseBody>(
    catalogueRequestPath('/route-plans', { ...conditions, selectors: { register: 'initial-route' } }, after),
  );
}

export function listRouteReassessments(
  conditions: RouteRegisterConditions = {},
  after: string | null = null,
): Promise<ApiResult<RouteReassessmentListResponseBody>> {
  return exchangeMasterData<RouteReassessmentListResponseBody>(
    catalogueRequestPath('/route-plans', { ...conditions, selectors: { register: 'reassessment' } }, after),
  );
}

// ——以下为改路建议读面与授权改路决定口（ADR-0284 决定一、六；票 docs-consistency/code/29）。形状以
// internal/networkrouting/adapters/http 的 query_reroute_suggestions.go 与 decide_reroute.go 为准，此处只做镜像不虚构。
// 写行走 postMasterData：它挂操作者渠道「运营决定」能力面的授权改路一种，与查阅那一行不是同一个准入。

/** 建议里的一条候选：结局与依据是建议形成那一刻的评估，不是此刻的。 */
export interface RerouteSuggestionCandidate {
  id: string;
  /** 封闭三格原词：QUALIFIED / ELIMINATED / EVIDENCE_UNKNOWN。 */
  outcome: string;
  reason?: string;
}

export interface RerouteSuggestionDecision {
  candidate: string;
  newPlanVersion: string;
  decidedBy: string;
  basis: string;
  decidedAt: string;
}

export interface RerouteSuggestionRecord {
  correlationId: string;
  customerAccountId: string;
  shipmentRequestId: string;
  acceptanceBaseline: string;
  declaredParcelId: string;
  servicePurpose: string;
  reviewedPlan?: string;
  lapseBasis?: string;
  blockers: string[];
  candidates: RerouteSuggestionCandidate[];
  suggestedAt: string;
  triggerOccurredAt?: string;
  /** 建议所在那次复核落册的时刻：读口按它排（缺省最新在前），不是建议形成的时刻 suggestedAt。 */
  recordedAt: string;
  /** 封闭三格原词：PENDING / DECIDED / SUPERSEDED。 */
  state: string;
  decision?: RerouteSuggestionDecision;
}

export interface RerouteSuggestionListResponseBody {
  outcome: 'REROUTE_SUGGESTIONS_LISTED';
  suggestions: RerouteSuggestionRecord[];
  page: CataloguePage;
}

/** 游标缺即第一页。 */
export function listRerouteSuggestions(
  conditions: RouteRegisterConditions = {},
  after: string | null = null,
): Promise<ApiResult<RerouteSuggestionListResponseBody>> {
  return exchangeMasterData<RerouteSuggestionListResponseBody>(
    catalogueRequestPath('/route-reroute-suggestions', conditions, after),
  );
}

/** 一次授权改路决定的载荷。**没有租户、没有决定方**——身份从操作者信封来，服务端对载荷里出现的身份键一律按未知键拒。 */
export interface RerouteDecisionRequest {
  declaredParcelId: string;
  suggestion: string;
  candidate: string;
  basis: string;
}

export interface RerouteDecisionBody {
  suggestion: string;
  declaredParcelId: string;
  candidate: string;
  /** 原先就没有路的那件头一次定，没有哪份计划被替代，不带。 */
  originalPlan?: string;
  newPlanVersion: string;
  effectiveFromNode: string;
  effectiveFrom: string;
  mode: string;
  decidedBy: string;
  basis: string;
  decidedAt: string;
}

/** 决定口的封闭响应形状：decision 随成立与已决定出现；candidateReason 只随此刻重判不成立的三格；undecidedReason 只随未决。 */
export interface RerouteDecisionResponseBody {
  outcome: string;
  candidateReason?: string;
  undecidedReason?: string;
  continuationReference?: string;
  decision?: RerouteDecisionBody;
}

export function decideReroute(request: RerouteDecisionRequest): Promise<ApiResult<RerouteDecisionResponseBody>> {
  return postMasterData<RerouteDecisionResponseBody>('/route-reroute-decisions', request);
}

// ——以下为并列读面与并列裁决口（ADR-0309 决定二、六；票 docs-consistency/code/97）。形状以 internal/networkrouting/adapters/http 的
// decide_initial_route.go 为准，此处只做镜像不虚构。裁决口与授权改路同属操作者渠道「运营决定」能力面的授权改路一种授予。

/** 并列的一家与它打平的金额与币种。 */
export interface InitialRouteTieCost {
  candidate: string;
  amountMinor: number;
  currency: string;
}

export interface InitialRouteTieDecision {
  candidate: string;
  planVersion: string;
  decidedBy: string;
  basis: string;
  decidedAt: string;
}

export interface InitialRouteTieRecord {
  customerAccountId: string;
  shipmentRequestId: string;
  acceptanceBaseline: string;
  declaredParcelId: string;
  servicePurpose: string;
  /** 入账那一刻的评估，不是此刻的。 */
  candidates: RerouteSuggestionCandidate[];
  tied: InitialRouteTieCost[];
  acceptedAt: string;
  settledAt: string;
  /** 封闭三格原词：PENDING / DECIDED / FORMED_OTHERWISE。 */
  state: string;
  decision?: InitialRouteTieDecision;
}

export interface InitialRouteTieListResponseBody {
  outcome: 'INITIAL_ROUTE_TIES_LISTED';
  ties: InitialRouteTieRecord[];
  page: CataloguePage;
}

/** 游标缺即第一页。 */
export function listInitialRouteTies(
  conditions: RouteRegisterConditions = {},
  after: string | null = null,
): Promise<ApiResult<InitialRouteTieListResponseBody>> {
  return exchangeMasterData<InitialRouteTieListResponseBody>(
    catalogueRequestPath('/route-initial-route-ties', conditions, after),
  );
}

/** 「复核没判成」一行：一次控制触发没判成，之后也没有不早于它的复核判成。 */
export interface ReassessmentNotJudgedRecord {
  correlationId: string;
  customerAccountId: string;
  shipmentRequestId: string;
  acceptanceBaseline: string;
  declaredParcelId: string;
  servicePurpose: string;
  /** 未判原因原词（封闭词表见 reassessment-not-judged.ts）。 */
  reason: string;
  evidenceGap?: string;
  reassessCondition?: string;
  triggerOccurredAt: string;
  settledAt: string;
}

export interface ReassessmentNotJudgedListResponseBody {
  outcome: 'REASSESSMENTS_NOT_JUDGED_LISTED';
  notJudged: ReassessmentNotJudgedRecord[];
  page: CataloguePage;
}

/** 游标缺即第一页。 */
export function listReassessmentsNotJudged(
  conditions: RouteRegisterConditions = {},
  after: string | null = null,
): Promise<ApiResult<ReassessmentNotJudgedListResponseBody>> {
  return exchangeMasterData<ReassessmentNotJudgedListResponseBody>(catalogueRequestPath('/route-reassessments-not-judged', conditions, after));
}

/** 待判断候选的头一处缺口：哪一段、哪一种缺（封闭词表见 initial-route-not-formed.ts）、引用的那张卡或那版政策、计价侧交回的问题码。 */
export interface CandidateLegCostPending {
  candidate: string;
  ordinal: number;
  cause: string;
  plan?: string;
  issues?: string[];
}

/** 候选证据缺口：缺什么、影响哪几条候选、什么条件再判。 */
export interface InitialRouteEvidenceGap {
  reference: string;
  scope: string;
  affected?: string[];
  reassessment: string;
}

/** 一次并列裁决的载荷。**没有租户、没有决定方**——身份从操作者信封来，服务端对载荷里出现的身份键一律按未知键拒。 */
export interface InitialRouteTieDecisionRequest {
  declaredParcelId: string;
  candidate: string;
  basis: string;
}

/** 裁决口的封闭响应形状：plan 只随成立；existing 随已有结果；registeredReason 只随没有并列登记且登记行存在。 */
export interface InitialRouteTieDecisionResponseBody {
  outcome: string;
  registeredReason?: string;
  candidateReason?: string;
  undecidedReason?: string;
  continuationReference?: string;
  plan?: { version: string; candidate: string; effectiveFrom: string; judgedAt: string };
  existing?: { conclusion: string; planVersion?: string };
}

export function decideInitialRouteTie(
  request: InitialRouteTieDecisionRequest,
): Promise<ApiResult<InitialRouteTieDecisionResponseBody>> {
  return postMasterData<InitialRouteTieDecisionResponseBody>('/route-initial-route-decisions', request);
}

// ——以下为「每件包裹现在走哪条路」读面（GET /route-parcel-standings），形状以 internal/networkrouting/adapters/http 的
// parcel_route_standing.go 为准。

/** 一份计划连同它此刻的适用性；没有当前有效的，给的是最近形成过的那一份，leftAt 与 leftBasis 说它从何时起、凭什么不再走。 */
export interface ParcelRoutePlan {
  version: string;
  /** 封闭三格原词：INITIAL_ROUTE / REASSESSMENT / AUTHORIZED_REROUTE。 */
  source: string;
  selectedLine?: string;
  routeStrategy: string;
  effectiveFrom: string;
  /** 这份之前还走过别的路；头一次定出来的那条，哪怕是后来复核才定的，也不算改过路。 */
  rerouted: boolean;
  /** 封闭四态原词，同 RoutePlanApplicability.state。 */
  applicability: string;
  leftAt?: string;
  leftBasis?: string;
  legs: PlannedLegRecord[];
}

export interface ParcelRouteNotFormed {
  reason: string;
  /** 只随 CANDIDATES_TIED。 */
  tiedCandidates?: string[];
  pendingCosts?: CandidateLegCostPending[];
  gaps?: InitialRouteEvidenceGap[];
}

export interface ParcelRouteStanding {
  customerAccountId: string;
  shipmentRequestId: string;
  acceptanceBaseline: string;
  declaredParcelId: string;
  servicePurpose: string;
  serviceProduct?: string;
  /** 封闭六格原词，见 route-standing.ts 的 standingPills。 */
  standing: string;
  judgedAt: string;
  /** 从什么时候起没有路：原来那条走不了的那一刻，一条都没走过的是停住的时刻。 */
  waitingSince: string;
  /** 最近一次选线比了哪几条；结局是当时的评估，不是此刻的。 */
  candidates?: RerouteSuggestionCandidate[];
  /** 本次服务已经了结：FINAL 办完了，CANCELLED 取消了。在场时 standing 恒为 CONCLUDED。 */
  ended?: { by: string; at: string };
  /** 只随 CHOICE_PENDING 与 NOT_FORMED。 */
  notFormed?: ParcelRouteNotFormed;
  /** 一份计划都没形成过时缺席。 */
  plan?: ParcelRoutePlan;
  /** 最近一次没判成、之后也没补上的复核；原来的计划不因它变。 */
  recheck?: { reason: string; triggerOccurredAt: string; settledAt: string };
  /** 最近一次复核比出来有没有别的路，只随 NO_CURRENT_ROUTE；没复核过时缺席。candidateState 同 RouteReassessmentRecord。 */
  review?: { candidateState: string; reviewedAt: string };
}

export interface ParcelRouteStandingListResponseBody {
  outcome: 'PARCEL_ROUTE_STANDINGS_LISTED';
  standings: ParcelRouteStanding[];
  page: CataloguePage;
  facets?: CatalogueFacets;
}

/** 游标缺即第一页。 */
export function listParcelRouteStandings(conditions: RouteRegisterConditions = {}, after: string | null = null): Promise<ApiResult<ParcelRouteStandingListResponseBody>> {
  return exchangeMasterData<ParcelRouteStandingListResponseBody>(catalogueRequestPath('/route-parcel-standings', conditions, after));
}
