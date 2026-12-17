import type { GuidedFieldSpec, GuidedFormDefinition } from '../../components/guided-form/guided-forms';
import { exchangeMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CatalogueFacets, type CataloguePage } from '../catalogue-query';
import type { StatusTone } from '../../vocabulary/status';
import type { PlannedLegRecord } from '../network/api';
import { documentHash } from '../warehouse/document-address';

/**
 * 运输段页与运单旅程读实际履约段用的那一组（transport-fulfillment「实际履约段」「履约参与」「实际承运商判断」「段采用委托」各节）。
 *
 * 屏上把路由计划里的段叫「计划段」、把实际履约段叫「运输段」：前者是 network-routing 按路由计划版本排的，后者是货真的交到谁手里才
 * 成立的，两者不是同一样东西，也不一一对应——参与上记着的计划段引用是执行方声明的，可能指旧版计划，也可能没指。段状况、承运商与
 * 采用的状况都是读口按写侧同一个谓词派生好交回的（ports.ActualFulfillmentSegmentPages），这里只译词、不另算。
 *
 * 纯 TypeScript，不引 React，node:test 直接跑。
 */

export const segmentModuleId = 'transport-segments';
export const segmentRecordsEndpoint = '/transport-fulfillment-records';
export const segmentClosureEndpoint = '/transport-fulfillment-segment-closures';
export const participationTerminationEndpoint = '/transport-fulfillment-participation-terminations';
export const selfPerformanceDeclarationEndpoint = '/transport-fulfillment-segment-self-performance-declarations';
export const selfPerformanceWithdrawalEndpoint = '/transport-fulfillment-segment-self-performance-withdrawals';
export const selfPerformanceDeclarationDecision = 'FULFILLMENT_SEGMENT_SELF_PERFORMANCE_DECLARATION';
export const selfPerformanceWithdrawalDecision = 'FULFILLMENT_SEGMENT_SELF_PERFORMANCE_WITHDRAWAL';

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

/** 一段的单据页地址：`#/transport-segments/<段>`，壳层把它开成一张标签。 */
export function segmentHash(segment: string): string {
  return documentHash(segmentModuleId, [segment]);
}

// ---- 词表 ----

export const segmentStandingLabels: Record<string, string> = {
  IN_CONTROL: '有货在段上',
  AWAITING_CLOSURE: '货都已离段，待关段',
  CLOSED: '已关段',
};

export const carrierStandingLabels: Record<string, string> = {
  IDENTIFIED: '承运商已确认',
  PENDING: '承运商待确认',
  NOT_FORMED: '还没有承运商判断',
};

export const adoptionStandingLabels: Record<string, string> = {
  ADOPTED: '已指定委托',
  SELF_PERFORMED: '本公司自营',
  NOT_ADOPTED: '没指定委托',
};

export const segmentServiceActionLabels: Record<string, string> = {
  LINEHAUL: '干线或接驳',
  FINAL_DELIVERY: '末端派送',
  OFFSITE_PICKUP: '上门揽收',
  UNDECLARED: '没声明',
};

export const participationStateLabels: Record<string, string> = {
  IN_CONTROL: '在段上',
  ENDED: '已离段',
  VOIDED: '已改判失效',
  SUPERSEDED: '已被更正',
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

export const carrierSubjectKindLabels: Record<string, string> = {
  EXTERNAL_PARTY: '往来单位',
  OPERATING_LEGAL_ENTITY: '本公司法人',
};

export const startChangeLabels: Record<string, string> = {
  WITHDRAWN: '委托开始随之撤回',
  REDERIVED: '委托开始改按下一件',
  KEPT: '委托开始不变',
};

export function wordOf(table: Readonly<Record<string, string>>, code: string | undefined): string {
  if (code === undefined || code === '') return '—';
  return table[code] ?? code;
}

/** 段状况的色调：有货在段上是进行中，待关段要人去关，已关段是收了尾。 */
export function segmentStandingTone(standing: string): StatusTone {
  if (standing === 'IN_CONTROL') return 'info';
  if (standing === 'AWAITING_CLOSURE') return 'warn';
  if (standing === 'CLOSED') return 'good';
  return 'muted';
}

/** 承运商那一格：状况取读口交回的那一个；已确认补上是谁，待确认补上卡在哪。 */
export function carrierLine(
  row: Pick<ActualFulfillmentSegmentRecord, 'carrierStanding' | 'carrier'>,
  nameOf: (id: string) => string = (id) => id,
): string {
  if (row.carrierStanding === 'IDENTIFIED' && row.carrier?.subject) return nameOf(row.carrier.subject);
  if (row.carrierStanding === 'PENDING') return `待确认：${wordOf(pendingCarrierReasonLabels, row.carrier?.pendingReason)}`;
  return wordOf(carrierStandingLabels, row.carrierStanding);
}

/**
 * 委托那一格：状况取读口交回的那一个；已指定补上委托号与代数，声明了自营补上代数，没指定而有过采用或自营声明的说出上一回是什么。
 */
export function adoptionLine(row: Pick<ActualFulfillmentSegmentRecord, 'adoptionStanding' | 'adoption' | 'selfPerformance'>): string {
  const adoption = row.adoption;
  const selfPerformance = row.selfPerformance;
  const number = adoption ? (adoption.commissionDocumentNumber ?? adoption.commission) : '';
  if (row.adoptionStanding === 'ADOPTED' && adoption) return `${number}（第 ${adoption.generation} 代）`;
  if (row.adoptionStanding === 'SELF_PERFORMED' && selfPerformance) return `本公司自营（第 ${selfPerformance.generation} 代）`;
  if (row.adoptionStanding === 'NOT_ADOPTED' && adoption) return `没指定（第 ${adoption.generation} 代 ${number} 已解除）`;
  if (row.adoptionStanding === 'NOT_ADOPTED' && selfPerformance) return `没指定（第 ${selfPerformance.generation} 代自营声明已解除）`;
  return wordOf(adoptionStandingLabels, row.adoptionStanding);
}

/** 单据页「发生项」那一格在自营段上的说法：自营之下不形成发生项，不说「没指定委托」。 */
export const selfPerformedCostText = '本公司自营：不形成供应商成本，段关了即算成本已齐';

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

// ---- 段上的两张运营表 ----

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({
  path,
  label,
  kind: 'text',
  required: true,
  ...extra,
});

/** 关段：段上的货都已离段才关得了（领域关段的前置条件），关段人取登录的操作者，不填。 */
export const segmentClosureForm: GuidedFormDefinition = {
  fields: [
    text('segment', '运输段'),
    { path: 'closedAt', label: '关段时间', kind: 'datetime', required: true, hint: '照实写这一段在业务上收尾的时间' },
  ],
};

/**
 * 终止参与：货在段上、却因处置决定（拦截、退运、监管扣留）不再往下走时，运营明确结束它在这一段上的参与。依据指向本上下文之外的
 * 那份处置决定，只能由人给；交付与交给下一段那两种离段由事实自动结束，不走这里。
 */
export function participationTerminationForm(inControl: readonly string[]): GuidedFormDefinition {
  return {
    fields: [
      text('segment', '运输段'),
      inControl.length > 0
        ? {
            path: 'object',
            label: '货',
            kind: 'select',
            required: true,
            options: inControl.map((object) => ({ value: object, label: object })),
          }
        : text('object', '货', { hint: '还在段上的那一件（包裹或袋）' }),
      text('basis', '终止依据', { hint: '作出终止的那份处置决定的引用，如货物处置或监管处置的决定号' }),
      { path: 'endedAt', label: '终止时间', kind: 'datetime', required: true },
    ],
  };
}

/**
 * 声明本段由本公司自营：这一段由本公司自己的人与车完成、没有外部服务方时用，结算据此把这一段当作成本已齐。依据必填，是日后复核的人
 * 唯一能看到的说法；声明人取登录的你。上一代解除过才填「接在第几代之后」。
 */
export const selfPerformanceDeclarationForm: GuidedFormDefinition = {
  fields: [
    text('segment', '运输段'),
    text('basis', '依据', { hint: '为什么这一段由本公司自己完成，如「本公司车队上门揽收」「自有网点末端派送」' }),
    {
      path: 'afterGeneration',
      label: '接在第几代之后',
      kind: 'integer',
      hint: '首次声明留空；这一段的上一代自营声明解除过，才填上一代的代数',
    },
  ],
};

/** 解除自营声明：自营之下没有发生项，解除总是允许；解除之后这一段又回到没指定，结算重新答成本不全。 */
export const selfPerformanceWithdrawalForm: GuidedFormDefinition = {
  fields: [
    text('segment', '运输段'),
    { path: 'generation', label: '解除第几代', kind: 'integer', required: true, hint: '这一段当前那一代自营声明的代数' },
  ],
};

export const selfPerformanceDeclarationOutcomeLabels: Record<string, string> = {
  SELF_PERFORMANCE_DECLARED: '已声明：这一段由本公司自营，不再等供应商成本；段关了即算成本已齐',
  EXISTING_SELF_PERFORMANCE: '这一段先前已经这样声明过（交回的是既有那一代）',
  SELF_PERFORMANCE_CONFLICT: '这一段当前那一代自营声明写的是另一句依据；要改先解除那一代',
  SEGMENT_NOT_FOUND: '没有这一段',
  SEGMENT_COMMISSION_ADOPTED: '这一段已指定了委托，自营与外包只能二选一：要改为自营先解除委托',
  SELF_PERFORMANCE_ALREADY_WITHDRAWN: '这一段的上一代自营声明已解除：要再声明，填「接在第几代之后」',
  INPUT_NOT_ACCEPTED: '内容不完整或不成立（例如依据空着），没有受理',
  SELF_PERFORMANCE_UNDECIDED: '暂时定不了，稍后原样再交一次即可',
};

export const selfPerformanceWithdrawalOutcomeLabels: Record<string, string> = {
  SELF_PERFORMANCE_WITHDRAWN: '已解除；这一段可以指定委托或重新声明自营',
  EXISTING_SELF_PERFORMANCE_WITHDRAWAL: '这一代先前已经解除过',
  SELF_PERFORMANCE_NOT_FOUND: '这一段从没声明过自营',
  GENERATION_NOT_CURRENT: '这一代不是这一段最近那一代自营声明',
  INPUT_NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  SELF_PERFORMANCE_WITHDRAWAL_UNDECIDED: '暂时定不了，稍后原样再交一次即可',
};

export interface SelfPerformanceActions {
  /** 摆不摆「声明本公司自营」：这一段此刻没在自营、且持有声明授予。 */
  declare: boolean;
  /** 摆不摆「解除自营声明」：这一段此刻正自营、且持有解除授予。 */
  withdraw: boolean;
  /** 因为缺授予而收起的入口：页面照常说一句只对持那一种授予的人显示。 */
  hiddenForGrant: Array<'declare' | 'withdraw'>;
}

/**
 * 自营两张表摆哪几张。按段此刻的状况挑：正自营的段只摆解除，其余摆声明（已指定委托的段也摆，交上去读口答要先解除委托，比让人
 * 找不到入口好）。授予答出之前按有授予摆（useMayMakeDecision 的口径），明确没有才收起。
 */
export function selfPerformanceActions(
  head: Pick<ActualFulfillmentSegmentRecord, 'adoptionStanding'> | undefined,
  grants: { declare: boolean; withdraw: boolean },
): SelfPerformanceActions {
  const selfPerformed = head?.adoptionStanding === 'SELF_PERFORMED';
  const hiddenForGrant: Array<'declare' | 'withdraw'> = [];
  if (!selfPerformed && !grants.declare) hiddenForGrant.push('declare');
  if (selfPerformed && !grants.withdraw) hiddenForGrant.push('withdraw');
  return { declare: !selfPerformed && grants.declare, withdraw: selfPerformed && grants.withdraw, hiddenForGrant };
}

export const segmentClosureOutcomeLabels: Record<string, string> = {
  SEGMENT_CLOSED: '已关段',
  SEGMENT_ALREADY_CLOSED: '这一段先前已经关过（交回的是在册那一次的关段时间）',
  SEGMENT_STILL_ACTIVE: '段上还有货没离段：等它交出或签收，或先终止它的参与',
  SEGMENT_NOT_FOUND: '没有这一段',
  INPUT_NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  SEGMENT_CLOSE_UNDECIDED: '暂时定不了，稍后原样再交一次即可',
};

export const participationTerminationOutcomeLabels: Record<string, string> = {
  PARTICIPATION_ENDED: '已终止：这件货在这一段上的参与结束了',
  PARTICIPATION_ALREADY_ENDED: '这件货在这一段上先前已经离段',
  OBJECT_NOT_IN_SEGMENT: '这件货没进过这一段',
  NO_ACTIVE_PARTICIPATION: '这件货在这一段上没有还在段上的那一版（被更正或改判失效了）',
  PARTICIPATION_END_NOT_WIRED: '这一种结束方式还没接通，请联系系统管理员',
  SEGMENT_NOT_FOUND: '没有这一段',
  CONTROL_FACT_NOT_FOUND: '依据对不上任何事实',
  INPUT_NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  PARTICIPATION_END_UNDECIDED: '暂时定不了，稍后原样再交一次即可',
};

export function segmentProblemNote(code: string): string {
  if (code === 'MALFORMED_REQUEST') return '内容格式不对：核对必填的格是否都填了、时间是否写全秒与时区（北京时间写 +08:00）。';
  if (code === 'OPERATOR_NOT_GRANTED')
    return '你没有这一项授予：关段与设自动关段要「运段关闭」，终止要「参与终止」，指定与解除委托要「运段委托采用」「运段委托采用解除」，声明与解除自营要「运段自营声明」「运段自营声明解除」。请管理员在「操作者与授予」里授。';
  if (code === 'OUTSIDE_ADMISSION_SCOPE') return '公司还没有放行这件事，什么都没有保存。请管理员在「试点治理」里放行后再办。';
  return `这次提交没有成功（错误码 ${code}）；稍后原样再交一次，仍不行请联系系统管理员。`;
}
