import { exchangeMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CatalogueFacets, type CataloguePage } from '../catalogue-query';
import type { PlannedLegRecord } from '../network/api';
import { transportHash } from './transport-address';

/**
 * 运输页与运单旅程读实际履约段用的那一组（transport-fulfillment「实际履约段」「履约参与」「实际承运商判断」「段采用委托」各节）。
 *
 * 屏上把路由计划里的段叫「计划段」、把实际履约段叫「运输段」：前者是 network-routing 按路由计划版本排的，后者是货真的交到谁手里才
 * 成立的，两者不是同一样东西，也不一一对应——参与上记着的计划段引用是执行方声明的，可能指旧版计划，也可能没指。段状况、承运商与
 * 采用的状况都是读口按写侧同一个谓词派生好交回的（ports.ActualFulfillmentSegmentPages），这里只译词、不另算。
 *
 * 纯 TypeScript，不引 React，node:test 直接跑。
 */

export const segmentRecordsEndpoint = '/transport-fulfillment-records';

export type SegmentRegistry =
  | 'actual-fulfillment-segment'
  | 'fulfillment-participation'
  | 'actual-carrier-judgment'
  | 'segment-commission-adoption'
  | 'segment-auto-closure-rule';

export interface SegmentCarrierHead {
  version: number;
  subjectKind?: string;
  subject?: string;
  pendingReason?: string;
  businessTime: string;
}

export interface SegmentAdoptionHead {
  generation: number;
  commission: string;
  commissionDocumentNumber?: string;
  commissionDocumentNumberAbsence?: string;
  provider: string;
  startedAt: string;
  /** 最新一代已解除：段此刻没采用，但看得出上一回指的是哪份。 */
  withdrawn: boolean;
}

/** 段上最新一代「本段由本公司自营」声明；解除了的也在，withdrawn 为真。 */
export interface SegmentSelfPerformanceHead {
  generation: number;
  basis: string;
  declaredBy: string;
  recordedAt: string;
  withdrawn: boolean;
}

export interface ActualFulfillmentSegmentRecord {
  segment: string;
  /** 段服务动作原词；首个参与没声明时是 UNDECLARED。 */
  serviceAction: string;
  standing: string;
  /** 承运商与采用的状况，读口按同名筛选维同一个派生交回；页面照它说话，不拿 carrier、adoption 两格再推。 */
  carrierStanding: string;
  adoptionStanding: string;
  establishedAt: string;
  objectCount: number;
  inControl: number;
  /** 只随待关段出现：段内最晚的一次离场，从这一刻起在等人关。段上没有一次离场时缺席。 */
  awaitingClosureSince?: string;
  closedAt?: string;
  /** 人关的：作出关段决定的操作者，可缺。 */
  closedBy?: string;
  /** 系统按第几版自动关段规则关的；人关的没有。 */
  closedByRule?: number;
  recordedAt: string;
  /** 货是照交接单交给谁的；没有交接单声明进这一段即缺席。 */
  handedTo?: string;
  /** 还没形成承运商判断即缺席。 */
  carrier?: SegmentCarrierHead;
  /** 从没采用过即缺席。 */
  adoption?: SegmentAdoptionHead;
  /** 从没声明过自营即缺席。 */
  selfPerformance?: SegmentSelfPerformanceHead;
}

export interface FulfillmentParticipationRecord {
  segment: string;
  object: string;
  entryKind: string;
  entryBasis: string;
  enteredAt: string;
  /** 执行方声明的计划段引用（路由计划版本 + 段序位）；没声明即缺席。 */
  plannedLeg?: string;
  endKind?: string;
  endBasis?: string;
  endedAt?: string;
  terminatedBy?: string;
  supersedes?: string;
  state: string;
  serviceAction: string;
  segmentClosed: boolean;
  recordedAt: string;
}

export interface ActualCarrierJudgmentRecord {
  segment: string;
  version: number;
  subjectKind?: string;
  subject?: string;
  pendingReason?: string;
  businessTime: string;
  formedAt: string;
  recordedAt: string;
}

export interface SegmentAdoptionWithdrawalRecord {
  withdrawnBy: string;
  startChange: string;
  startBeforeBasis: string;
  startBeforeAt: string;
  startAfterBasis?: string;
  startAfterAt?: string;
  recordedAt: string;
}

export interface SegmentAdoptionGenerationRecord {
  segment: string;
  generation: number;
  commission: string;
  commissionDocumentNumber?: string;
  commissionDocumentNumberAbsence?: string;
  provider: string;
  startBasis: string;
  startedAt: string;
  adoptedBy?: string;
  recordedAt: string;
  withdrawal?: SegmentAdoptionWithdrawalRecord;
}

/** 自动关段规则的一版。停用的那一版没有时长。 */
export interface SegmentAutoClosureRuleRecord {
  version: number;
  enabled: boolean;
  quietHours?: number;
  registeredBy: string;
  recordedAt: string;
}

export interface SegmentBodyByRegistry {
  'actual-fulfillment-segment': {
    outcome: 'ACTUAL_FULFILLMENT_SEGMENTS_LISTED';
    segments: ActualFulfillmentSegmentRecord[];
    page: CataloguePage;
    facets?: CatalogueFacets;
  };
  'fulfillment-participation': {
    outcome: 'FULFILLMENT_PARTICIPATIONS_LISTED';
    participations: FulfillmentParticipationRecord[];
    page: CataloguePage;
  };
  'actual-carrier-judgment': { outcome: 'ACTUAL_CARRIER_JUDGMENTS_LISTED'; judgments: ActualCarrierJudgmentRecord[]; page: CataloguePage };
  'segment-commission-adoption': {
    outcome: 'SEGMENT_COMMISSION_ADOPTIONS_LISTED';
    adoptions: SegmentAdoptionGenerationRecord[];
    page: CataloguePage;
  };
  'segment-auto-closure-rule': { outcome: 'SEGMENT_AUTO_CLOSURE_RULES_LISTED'; rules: SegmentAutoClosureRuleRecord[]; page: CataloguePage };
}

/** 一问的条件：registry 是选册的选择器（ADR-0144 决定四），各册收哪些筛选维见 ports 上同名册的声明。 */
export type SegmentConditions<Registry extends SegmentRegistry> = CatalogueConditions & {
  readonly selectors: { readonly registry: Registry };
};

export function segmentConditions<Registry extends SegmentRegistry>(
  registry: Registry,
  conditions: Omit<CatalogueConditions, 'selectors'> = {},
): SegmentConditions<Registry> {
  return { ...conditions, selectors: { registry } };
}

export function listSegmentRecords<Registry extends SegmentRegistry>(
  conditions: SegmentConditions<Registry>,
  after: string | null = null,
): Promise<ApiResult<SegmentBodyByRegistry[Registry]>> {
  return exchangeMasterData<SegmentBodyByRegistry[Registry]>(catalogueRequestPath(segmentRecordsEndpoint, conditions, after));
}

/** 运输页上打开这一段的右栏。 */
export const segmentHash = (segment: string): string => transportHash({ open: segment });

// ---- 词表 ----

export const segmentServiceActionLabels: Record<string, string> = {
  LINEHAUL: '干线或接驳',
  FINAL_DELIVERY: '末端派送',
  OFFSITE_PICKUP: '上门揽收',
  UNDECLARED: '没声明',
};

export const entryKindLabels: Record<string, string> = {
  OFFSITE_PICKUP: '场外揽收',
  TRANSPORT_HANDOVER: '交接',
  CARRIER_FIRST_EFFECTIVE_PICKUP: '承运商首次有效收寄',
};

export const endKindLabels: Record<string, string> = {
  EFFECTIVE_DELIVERY: '有效交付',
  NEXT_HANDOVER: '交给下一段',
  CONTROL_TERMINATED: '运营终止',
};

export const pendingCarrierReasonLabels: Record<string, string> = {
  NO_QUALIFIED_EVIDENCE: '还没有合格的收寄证据',
  SOURCE_CONFLICT: '几份证据说的不是同一家',
  IDENTITY_NOT_REGISTERED: '证据里的承运方没在往来单位里登记',
};

export function wordOf(table: Readonly<Record<string, string>>, code: string | undefined): string {
  if (code === undefined || code === '') return '—';
  return table[code] ?? code;
}

// ---- 计划段与运输段对照 ----

/** 参与的这一版还算不算这件货真走过的：被更正掉的旧版与改判失效的那一版不算。 */
export function participationCounts(record: FulfillmentParticipationRecord): boolean {
  return record.state === 'IN_CONTROL' || record.state === 'ENDED';
}

export interface PlanActualRow {
  key: string;
  /** 计划里的这一段；缺席即这一行是计划外的运输段。 */
  leg?: PlannedLegRecord;
  /** 落在这一段上的运输段参与，按进段先后。 */
  participations: FulfillmentParticipationRecord[];
  /** 计划外那一行为什么对不上：没指计划段，或指的段不在这一版计划里。 */
  unplanned?: 'NO_PLANNED_LEG' | 'OTHER_PLAN';
}

/**
 * 一件货的计划段与运输段对照：按计划顺序列各计划段，各挂上参与里声明指它的运输段；参与没指计划段、或指的段不在这一版计划里
 * （改过路、旧版计划的段），各自成一行「计划外」排在后面。只比引用全等，不按起止网点猜——执行方声明的就是这一个引用。
 */
export function planActualRowsOf(
  legs: readonly PlannedLegRecord[] | undefined,
  participations: readonly FulfillmentParticipationRecord[],
): PlanActualRow[] {
  // 按时刻比，不按串比：读口的时刻去掉了末尾的零，同一秒里「…:00.5Z」与「…:00Z」按串比会排反。
  const counted = participations.filter(participationCounts).sort((left, right) => Date.parse(left.enteredAt) - Date.parse(right.enteredAt));
  const planned = new Set((legs ?? []).map((leg) => leg.reference));
  const rows: PlanActualRow[] = (legs ?? []).map((leg) => ({
    key: `leg:${leg.reference}`,
    leg,
    participations: counted.filter((record) => record.plannedLeg === leg.reference),
  }));
  for (const record of counted) {
    if (record.plannedLeg !== undefined && planned.has(record.plannedLeg)) continue;
    rows.push({
      key: `unplanned:${record.segment}/${record.entryBasis}`,
      participations: [record],
      unplanned: record.plannedLeg === undefined ? 'NO_PLANNED_LEG' : 'OTHER_PLAN',
    });
  }
  return rows;
}

export const unplannedLabels: Record<NonNullable<PlanActualRow['unplanned']>, string> = {
  NO_PLANNED_LEG: '计划外：进段时没指计划段',
  OTHER_PLAN: '计划外：指的是别的计划版本的段',
};

/** 一条参与写成一句：进段怎么进的、几时进，离段了几时、怎么离的。 */
export function participationLine(record: FulfillmentParticipationRecord, at: (instant: string) => string): string {
  const entered = `${wordOf(entryKindLabels, record.entryKind)}进段 ${at(record.enteredAt)}`;
  if (!record.endedAt) return `${entered}，在段上`;
  return `${entered}，${wordOf(endKindLabels, record.endKind)}离段 ${at(record.endedAt)}`;
}

export function segmentProblemNote(code: string): string {
  if (code === 'MALFORMED_REQUEST') return '内容格式不对：核对必填的格是否都填了、时间是否写全秒与时区（北京时间写 +08:00）。';
  if (code === 'OPERATOR_NOT_GRANTED')
    return '你没有这一项授予：关段与设自动关段要「运段关闭」，终止要「参与终止」，指定与解除委托要「运段委托采用」「运段委托采用解除」，声明与解除自营要「运段自营声明」「运段自营声明解除」。请管理员在「操作者与授予」里授。';
  if (code === 'OUTSIDE_ADMISSION_SCOPE') return '公司还没有放行这件事，什么都没有保存。请管理员在「试点治理」里放行后再办。';
  return `这次提交没有成功（错误码 ${code}）；稍后原样再交一次，仍不行请联系系统管理员。`;
}
