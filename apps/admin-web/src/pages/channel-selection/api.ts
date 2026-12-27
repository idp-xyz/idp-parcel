// 渠道择优决定查阅页的读面（票 label-channel/23）：GET /channel-selection-decisions。
//
// 形状以 internal/parcelshipment/adapters/http 的 query_channel_selection_decisions.go 为准，此处只做镜像
// 不虚构。列表与单份共用一个端点，按 decisionId 分派（与 /shipment-request-views 同形）；传输与五格判读
// 收敛在共享 catalogue-api。并列的决定上已有的裁决随决定一并带出；裁决的写口在面单交易那一组里。
//
// 并列清单按 ADR-0144 翻页：view、scope、mapping 是册子选择器，与游标、`q` 同进一个查询串，答复多一格 page；
// 收哪些键见 ports.TiedChannelSelectionPages，集外的键答 400。按决定号取单份是有界查找，不翻页。

import { exchangeMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CataloguePage } from '../catalogue-query';

export type { ApiResult } from '../catalogue-api';

/**
 * 逐候选一行：候选引用、所用 BUY 评价引用（没登记价卡的候选没经过评价，缺席）、四格之一、出局因由
 * （只随 EXCLUDED 在场）、当时比的成本（出局的没有；早先的比价没记，也缺席）。
 */
export interface ChannelSelectionCandidateRecord {
  candidate: string;
  evaluation?: string;
  outcome: string;
  exclusion?: string;
  cost?: { amount: string; currency: string };
}

/**
 * 一条决定记录。selectedCandidate 只在有选中者时在场——并列冲突与无人参选两格都没有选中者，缺席就是
 * 「这一次没选出来」。四格与结论词是领域封闭集原名，页面译回中文原词、认不得的原样示出。
 */
export interface ChannelSelectionDecisionRecord {
  decisionId: string;
  scope: string;
  mapping: string;
  /** 这一次比的那件包裹（一笔交易覆盖多件时比的是第一件）；这一格之前落下的决定没有它。 */
  parcel?: string;
  assembledAsOf: string;
  rule: string;
  decidedAt: string;
  conclusion: string;
  selectedCandidate?: string;
  candidates: ChannelSelectionCandidateRecord[];
  /** 只在这条决定上有并列裁决时在场。它不改 conclusion：决定照实记的是「比出来并列」。 */
  ruling?: ChannelTieRulingRecord;
  /** 只随并列的决定在场：它的去向，领域 ChannelTieStanding 原名（AWAITING / SUPERSEDED / ESTABLISHED / UNTRACEABLE）。 */
  tieStanding?: string;
  /** 只随没选出的决定在场：它的去向，同 tieStanding 那组原名，AWAITING 读作还等人补齐再出面单。 */
  unselectedStanding?: string;
  /** 只随 ESTABLISHED 在场：这条决定之后最早建成、覆盖这件包裹的那笔面单交易。 */
  establishedTransaction?: string;
  /** 比的那件包裹所属的委托与运单号，只随并列与没选出的决定在场；包裹不在任何委托上即缺席，没取到运单号时只有前者。 */
  shipmentRequest?: string;
  documentNumber?: string;
}

/** 一条并列裁决：裁给了哪个候选、依据、裁的人（操作证据）与时刻。 */
export interface ChannelTieRulingRecord {
  candidate: string;
  basis: string;
  ruledBy: string;
  ruledAt: string;
}

export interface TiedChannelSelectionDecisionsResponseBody {
  outcome: 'TIED_CHANNEL_SELECTION_DECISIONS_LISTED' | 'UNSELECTED_CHANNEL_SELECTION_DECISIONS_LISTED';
  decisions: ChannelSelectionDecisionRecord[];
  page: CataloguePage;
}

export interface ChannelSelectionDecisionResponseBody {
  outcome: 'CHANNEL_SELECTION_DECISION';
  decision: ChannelSelectionDecisionRecord;
}

/** 被择优对象：商业范围引用 + 产品—渠道映射引用，收窄时两个都要给（服务端只给一半答 400）。 */
export interface ChannelSelectionSubjectFilter {
  scope: string;
  mapping: string;
}

/**
 * 清单的三种看法：awaiting 只列还等人裁的并列（待办），tied 列全部并列（处理过的也在），unselected 列还没处理的没选出——
 * 出面单答「没有合格的候选」之后，此后既没再比过、也没建成交易的那些。
 */
export type TiedChannelSelectionView = 'awaiting' | 'tied' | 'unselected';

/** 并列清单的查询条件：选择器只由 tiedChannelSelectionConditions 造，view 不会漏、scope 与 mapping 不会只给一半。 */
export type TiedChannelSelectionConditions = CatalogueConditions & {
  readonly selectors:
    | { readonly view: TiedChannelSelectionView }
    | { readonly view: TiedChannelSelectionView; readonly scope: string; readonly mapping: string };
};

/**
 * view 是必备维：「没传就当全部」是隐含默认，服务端拒。可按对象收窄——服务端只收到一半答 400，所以两个一起给或
 * 都不给。
 */
export function tiedChannelSelectionConditions(
  view: TiedChannelSelectionView,
  subject?: ChannelSelectionSubjectFilter,
  conditions: Omit<CatalogueConditions, 'selectors'> = {},
): TiedChannelSelectionConditions {
  return {
    ...conditions,
    selectors: subject ? { view, scope: subject.scope, mapping: subject.mapping } : { view },
  };
}

/**
 * 列并列冲突，缺省只列还等人裁的。不做任何按时间的隐式截断——「近期」之类窄口要服务端长出显式参数后再接，页面不自己截；
 * 一页之外的由游标往后翻。
 */
export function listTiedChannelSelectionDecisions(
  conditions: TiedChannelSelectionConditions = tiedChannelSelectionConditions('awaiting'),
  after: string | null = null,
): Promise<ApiResult<TiedChannelSelectionDecisionsResponseBody>> {
  return exchangeMasterData<TiedChannelSelectionDecisionsResponseBody>(
    catalogueRequestPath('/channel-selection-decisions', conditions, after),
  );
}

/** 取数登记里一个候选的三样指名：账号使用授权、供应商协议与版本、采购价卡方案与版本。 */
/** 一个候选的取数。两格版本缺席即随协议换版、随价卡调价；在场即锁定那一版。 */
export interface ChannelCandidateSourcingRecord {
  candidate: string;
  authorization: string;
  agreement: string;
  agreementVersion?: string;
  buyPlan: string;
  buyPlanVersion?: string;
}

/** 一个商业范围当前那份渠道择优取数登记。constraint 取 UNCONSTRAINED 或 CONSTRAINED，后者带 allowedChannels。 */
export interface ChannelSelectionSourcingRecord {
  scope: string;
  constraint: string;
  allowedChannels: string[];
  pricingScope: string;
  candidates: ChannelCandidateSourcingRecord[];
  revision: number;
  registeredAt: string;
  registeredBy: string;
}

export interface ChannelSelectionSourcingsResponseBody {
  outcome: 'CHANNEL_SELECTION_SOURCINGS_LISTED';
  rows: ChannelSelectionSourcingRecord[];
}

/** 取数登记查看口：每个商业范围的最新修订，一次交回。 */
export function listChannelSelectionSourcings(): Promise<ApiResult<ChannelSelectionSourcingsResponseBody>> {
  return exchangeMasterData<ChannelSelectionSourcingsResponseBody>('/channel-selection-sourcings');
}

/** 一件包裹历次怎么比的，新的在前，不翻页。 */
export interface ChannelSelectionDecisionsOfParcelResponseBody {
  outcome: 'CHANNEL_SELECTION_DECISIONS_OF_PARCEL';
  decisions: ChannelSelectionDecisionRecord[];
}
export function listChannelSelectionDecisionsOfParcel(parcel: string): Promise<ApiResult<ChannelSelectionDecisionsOfParcelResponseBody>> {
  return exchangeMasterData<ChannelSelectionDecisionsOfParcelResponseBody>(`/channel-selection-decisions?parcel=${encodeURIComponent(parcel)}`);
}

/** 按标识取一条。找不到是 404 CHANNEL_SELECTION_DECISION_NOT_VISIBLE，终局答案不是故障，由页面专门呈现。 */
export function findChannelSelectionDecision(
  decisionId: string,
): Promise<ApiResult<ChannelSelectionDecisionResponseBody>> {
  return exchangeMasterData<ChannelSelectionDecisionResponseBody>(
    `/channel-selection-decisions?decisionId=${encodeURIComponent(decisionId)}`,
  );
}
