// 运输页几张表一行上说的话、轮到谁做什么，和各自的条件。纯逻辑，不带 React。

import { weightUnitLabels } from '../../vocabulary/price-card';
import type { CatalogueConditions } from '../catalogue-query';
import { attemptResultDecision, bookingAnswerDecision, dispatchTaskDecision, manualTransportFactDecision, segmentAdoptionDecision, segmentClosureDecision, selfPerformanceDeclarationDecision } from '../operator-grants';
import type { ParcelSearch } from '../shipment-request/parcel-numbers';
import { parcelsNamed, type Pill } from './handling-units';
import { partyTerm } from './node-ops-queues';
import type { BookingAnswerRecord, BookingRequestRecord, CarrierMasterDocumentRecord, EffectiveDeliveryRecord } from './records-api';
import { autoClosureDueAt } from './segment-auto-closure';
import { pendingCarrierReasonLabels, segmentConditions, segmentServiceActionLabels, wordOf, type ActualFulfillmentSegmentRecord } from './segment-records';
import type { DeliveryTask, SegmentTask, TransportTask } from './transport-address';
import { currentAgreementVersion, type WorkbenchCommission, type WorkbenchLook, type WorkbenchSegment } from './transport-commissions';
import type { DeliveryAttemptFact, DeliveryStandingRecord, DeliveryStep, HandoverSheetRecord } from './transport-registers';

type May = (decision: string) => boolean;
/** 轮到人做的那一件；`act` 不在的是这个人没有授予，只说在等谁。 */
export interface Step<Act extends string> {
  act?: Act;
  label: string;
  title: string;
}

const counted = (text: (count: string) => string, none: string) => (count: number | null) => (count === null ? none : text(String(count)));
export const taskText: Readonly<Record<TransportTask, { text: (count: number | null) => string; why: string }>> = {
  adopt: { text: counted((n) => `${n} 段没定谁来运`, '没定谁来运的'), why: '没定的，运完也算不出供应商成本，供应商来的账单对不上' },
  close: { text: counted((n) => `${n} 段等关`, '等关的段'), why: '货都离开了；不会再有货上来的就关掉' },
  dispatch: { text: counted((n) => `${n} 件没派送任务`, '没派送任务的'), why: '货已经给了派送的承运商，系统建任务时缺了东西，补上或者照派送单手工建' },
  result: { text: counted((n) => `${n} 件等派送结果`, '等派送结果的'), why: '承运商送完回来的签收单，照着登；妥投的顺手把签收也登了' },
  confirm: { text: counted((n) => `${n} 件结果说不准`, '结果说不准的'), why: '承运商报来的结果和单据对不上，问清楚以后定下来' },
  sign: { text: counted((n) => `${n} 件没登签收`, '没登签收的'), why: '登了妥投，签收人还没登；登了签收这件货才算办完' },
  again: { text: counted((n) => `${n} 件要再派`, '要再派的'), why: '上一次没送到，或者签收撤销了' },
  uncosted: { text: counted((n) => `${n} 件没算出成本`, '没算出成本的'), why: '货运完了，照委托上的协议算不出供应商成本；多半要给委托换一版协议' },
};

// ── 运输段 ──

export const serviceWord = (action: string | undefined) => wordOf(segmentServiceActionLabels, action);
export function segmentPill(row: Pick<ActualFulfillmentSegmentRecord, 'standing'>): Pill {
  if (row.standing === 'IN_CONTROL') return { label: '货在路上', tone: 'good' };
  return row.standing === 'AWAITING_CLOSURE' ? { label: '都离开了，等关', tone: 'warn' } : { label: '关了', tone: 'muted' };
}
/** 现在怎样下面那一句：还有几件在路上，几时自动关，谁关的。 */
export function segmentNote(row: ActualFulfillmentSegmentRecord, { quietHours, now, at }: { quietHours?: number; now: number; at: (instant: string) => string }): string {
  if (row.standing === 'IN_CONTROL') return row.inControl === row.objectCount ? `${row.objectCount} 件` : `${row.objectCount} 件里还有 ${row.inControl} 件`;
  if (row.standing === 'AWAITING_CLOSURE') {
    const due = autoClosureDueAt(row.awaitingClosureSince, quietHours);
    return due ? (Date.parse(due) <= now ? '稍后自动关' : `${at(due)} 自动关`) : `${row.objectCount} 件`;
  }
  return `${row.objectCount} 件${row.closedByRule ? '，自动关的' : ''}`;
}
type Carried = Pick<ActualFulfillmentSegmentRecord, 'carrierStanding' | 'carrier' | 'handedTo'>;
/** 认出来了的承运商；没认出来的不在。 */
export const identified = (row: Carried): string | undefined => (row.carrierStanding === 'IDENTIFIED' ? row.carrier?.subject : undefined);
/** 多半是谁在运：没认出来的照交接单上写的。 */
export const carrierOf = (row: Carried): string | undefined => identified(row) ?? row.handedTo;
/** 承运商怎么说：认出来的就是它；没认出来的照交接单说，另说卡在哪。 */
export function carrierWords(row: Carried, who: (id: string) => string): { name: string; unsure?: string } {
  const known = identified(row);
  if (known) return { name: who(known) };
  const why = row.carrierStanding === 'PENDING' ? wordOf(pendingCarrierReasonLabels, row.carrier?.pendingReason) : '还没有收寄证据';
  return { name: row.handedTo ? who(row.handedTo) : '说不准', unsure: why };
}
/** 谁来运的：在哪份委托下，还是本公司自己运。 */
export function coverPill(row: Pick<ActualFulfillmentSegmentRecord, 'adoptionStanding' | 'objectCount'>): Pill {
  if (row.adoptionStanding === 'ADOPTED') return { label: '委托承运商', tone: 'good' };
  if (row.adoptionStanding === 'SELF_PERFORMED') return { label: '本公司自己运', tone: 'good' };
  return row.objectCount ? { label: '还没定', tone: 'warn' } : { label: '没有货，不用定', tone: 'muted' };
}
export const commissionNo = (row: { commission: string; documentNumber?: string }): string => row.documentNumber ?? row.commission;
export const adoptedNo = (row: Pick<ActualFulfillmentSegmentRecord, 'adoptionStanding' | 'adoption'>): string => (row.adoptionStanding === 'ADOPTED' && row.adoption ? (row.adoption.commissionDocumentNumber ?? row.adoption.commission) : '');

export type SegmentAct = SegmentTask;
export const mayAdopt = (may: May) => may(segmentAdoptionDecision) || may(selfPerformanceDeclarationDecision);
/** 到时系统自己关的：开着自动关段，又算得出从什么时候起算。 */
export const closesItself = (row: Pick<ActualFulfillmentSegmentRecord, 'standing' | 'awaitingClosureSince'>, quietHours: number | undefined): boolean => row.standing === 'AWAITING_CLOSURE' && !!autoClosureDueAt(row.awaitingClosureSince, quietHours);
/** 一段现在轮到做什么；两样都轮到的先定谁来运，看着哪一队就给哪一队的。系统自己会关的不用人做。 */
export function segmentStep(row: ActualFulfillmentSegmentRecord, may: May, task: SegmentTask | '' = '', quietHours?: number): Step<SegmentAct> | null {
  if (row.adoptionStanding === 'NOT_ADOPTED' && row.objectCount && task !== 'close')
    return mayAdopt(may) ? { act: 'adopt', label: '定谁来运', title: '定是委托承运商运的，还是本公司自己运的' } : { label: '等同事定', title: '要有「运段委托采用」授予的同事来定是谁运的' };
  if (row.standing === 'AWAITING_CLOSURE' && (task === 'close' || !closesItself(row, quietHours))) return may(segmentClosureDecision) ? { act: 'close', label: '关段', title: '不会再有货上来，把这一段关掉' } : { label: '等同事关', title: '要有「运段关闭」授予的同事来关' };
  return null;
}
export const segmentKinds = [
  { value: 'moving', label: '货在路上', filters: { standing: ['IN_CONTROL'] } },
  { value: 'left', label: '等关', filters: { standing: ['AWAITING_CLOSURE'] } },
  { value: 'closed', label: '关了', filters: { standing: ['CLOSED'] } },
  { value: 'unsure', label: '承运商说不准', filters: { carrierStanding: ['PENDING', 'NOT_FORMED'] } },
  { value: 'own', label: '本公司自己运', filters: { adoptionStanding: ['SELF_PERFORMED'] } },
] as const;
/** 段上等人的那两队各怎么筛：货全改判掉了的没运过谁的货，不等人定；开着自动关段时，等关的只剩系统算不出几时关的那些。 */
export const segmentQueue = (task: SegmentTask, closesByItself: boolean): Readonly<Record<string, readonly string[]>> =>
  task === 'adopt' ? { adoptionStanding: ['NOT_ADOPTED'], goods: ['PRESENT'] } : { standing: ['AWAITING_CLOSURE'], ...(closesByItself ? { departure: ['NONE'] } : {}) };
export function segmentLook(found: ParcelSearch, parties: ReadonlyMap<string, string>, { task, kind, sort, closesByItself = false }: { task: SegmentTask | ''; kind: string; sort?: string; closesByItself?: boolean }) {
  const { q, object } = lookFor(found, parties);
  return segmentConditions('actual-fulfillment-segment', {
    ...(q ? { q } : {}),
    ...(sort ? { sort } : {}),
    filters: { ...(task ? segmentQueue(task, closesByItself) : (segmentKinds.find((each) => each.value === kind)?.filters ?? {})), object },
  });
}
/** 段册与交接单册按货点名和照字面搜不能并着问：认成了包裹的只点名，没认成的照字面，写的是往来单位名称的换成编号。 */
function lookFor(found: ParcelSearch, parties: ReadonlyMap<string, string>): { q: string; object: readonly string[] } {
  const object = parcelsNamed(found);
  return { q: object.length ? '' : partyTerm(found.term, parties), object };
}

// ── 派送 ──

export const deliveryStep: Readonly<Record<DeliveryTask, DeliveryStep>> = { dispatch: 'OPEN_TASK', result: 'RECORD_RESULT', confirm: 'CONFIRM_RESULT', sign: 'SIGN', again: 'REDELIVER' };
const missingWords: Readonly<Record<string, string>> = { DELIVERY_PLACE: '收件地点', DELIVERY_WINDOW: '派送时间', DELIVERY_CONDITION: '交付条件' };
export const missingText = (missing: readonly string[]) => missing.map((each) => missingWords[each] ?? each).join('、');
export const attemptOutcomes = [
  { value: 'DELIVERED', label: '妥投' },
  { value: 'NO_ONE_TO_RECEIVE', label: '没人收' },
  { value: 'WRONG_ADDRESS', label: '地址不对' },
  { value: 'REFUSED', label: '收件人拒收' },
] as const;
export type AttemptOutcome = (typeof attemptOutcomes)[number]['value'];
export const attemptWord = ({ outcome }: Pick<DeliveryAttemptFact, 'outcome'>): string => attemptOutcomes.find((each) => each.value === outcome)?.label ?? (outcome === 'PENDING_CONFIRMATION' ? '说不准' : outcome);
export const leftWords: Readonly<Record<string, string>> = { NEXT_HANDOVER: '转给别家了', CONTROL_TERMINATED: '不往下送了', EFFECTIVE_DELIVERY: '签收了' };

/** 此刻谁在派：货在谁手里就是谁；没有派送段的登记，照上一次去派的那家说。 */
export const deliverer = (row: Pick<DeliveryStandingRecord, 'carrier' | 'handedTo' | 'attempt'>): string | undefined => row.carrier ?? row.handedTo ?? row.attempt?.executedBy;

export function deliveryPill(row: DeliveryStandingRecord): { pill: Pill; note?: string } {
  switch (row.nextStep) {
    case 'OPEN_TASK':
      return { pill: { label: '没派送任务', tone: 'warn' }, note: row.pending?.missing.length ? `缺${missingText(row.pending.missing)}` : undefined };
    case 'RECORD_RESULT':
      return { pill: { label: '派送中', tone: 'good' }, note: row.attempts ? `派过 ${row.attempts} 次` : undefined };
    case 'CONFIRM_RESULT':
      return { pill: { label: '结果说不准', tone: 'warn' }, note: row.attempt?.basis };
    case 'SIGN':
      return { pill: { label: '妥投了', tone: 'good' }, note: '签收还没登' };
    case 'REDELIVER':
      return row.delivery?.revocation && row.attempt?.outcome === 'DELIVERED'
        ? { pill: { label: '签收撤销了', tone: 'warn' }, note: row.delivery.revocation.reason }
        : { pill: { label: row.attempt ? attemptWord(row.attempt) : '没送到', tone: 'warn' }, note: row.attempt?.basis };
    default:
      if (row.delivery && !row.delivery.revocation) return { pill: { label: '签收了', tone: 'good' }, note: row.delivery.recipient };
      return { pill: { label: row.left ? (leftWords[row.left.kind] ?? '离开派送了') : '办完了', tone: 'muted' } };
  }
}
export type DeliveryAct = DeliveryTask;
const deliveryActs: Readonly<Record<Exclude<DeliveryStep, 'NONE'>, { act: DeliveryAct; label: string; title: string; decision: string; granted: string }>> = {
  OPEN_TASK: { act: 'dispatch', label: '建派送任务', title: '照派送单建：送到哪、什么时候送、照什么条件交', decision: dispatchTaskDecision, granted: '派送任务登记' },
  RECORD_RESULT: { act: 'result', label: '登结果', title: '照签收单登妥投了没有、谁签收的', decision: manualTransportFactDecision, granted: '手工登记运输事实' },
  CONFIRM_RESULT: { act: 'confirm', label: '定下来', title: '问清楚以后，定这一次到底送到了没有', decision: attemptResultDecision, granted: '派送结果确认' },
  SIGN: { act: 'sign', label: '登签收', title: '登谁签收的、凭哪张签收单', decision: manualTransportFactDecision, granted: '手工登记运输事实' },
  REDELIVER: { act: 'again', label: '再派', title: '约好下一次什么时候送', decision: dispatchTaskDecision, granted: '派送任务登记' },
};
export function deliveryNext(row: DeliveryStandingRecord, may: May): Step<DeliveryAct> | null {
  if (row.nextStep === 'NONE') return null;
  const { act, label, title, decision, granted } = deliveryActs[row.nextStep];
  return may(decision) ? { act, label, title } : { label: '等同事办', title: `要有「${granted}」授予的同事来办` };
}
/** 这件货别的几次签收：眼前这一份不算，改过的只说最后那一版。 */
export function otherSignings(rows: readonly EffectiveDeliveryRecord[], object: string, now: { attempt: string } | undefined): EffectiveDeliveryRecord[] {
  const own = rows.filter((row) => row.object === object);
  return own.filter((row) => row.attempt !== now?.attempt && !own.some((each) => each.attempt === row.attempt && each.correctsVersion === row.version));
}
export function deliveryLook(found: ParcelSearch, { task, sort }: { task: DeliveryTask | ''; sort?: string }): CatalogueConditions {
  return { ...(found.term ? { q: found.term } : {}), ...(sort ? { sort } : {}), filters: { nextStep: task ? [deliveryStep[task]] : [], object: parcelsNamed(found) } };
}

// ── 交接单 ──

export function sheetPill(row: Pick<HandoverSheetRecord, 'standing' | 'refused' | 'pending' | 'objects'>): Pill {
  if (row.standing === 'PENDING_CONFIRMATION') return { label: row.objects === 1 ? '对不上' : `${row.pending} 件对不上`, tone: 'warn' };
  return row.standing === 'REFUSED' ? { label: row.objects === 1 ? '拒收了' : `${row.refused} 件拒收`, tone: 'warn' } : { label: '交接了', tone: 'good' };
}
export const sheetKinds = [
  { value: 'HANDED_OVER', label: '都交接了' },
  { value: 'REFUSED', label: '有拒收的' },
  { value: 'PENDING_CONFIRMATION', label: '有对不上的' },
] as const;
/** 纸质单子上的编号；没有写的只剩系统里的编号。 */
export const sheetNo = (row: Pick<HandoverSheetRecord, 'scope' | 'originals'>): string => row.originals[0] ?? row.scope;
export function sheetLook(found: ParcelSearch, parties: ReadonlyMap<string, string>, { kind, sort }: { kind: string; sort?: string }): CatalogueConditions {
  const { q, object } = lookFor(found, parties);
  return { ...(q ? { q } : {}), ...(sort ? { sort } : {}), filters: { standing: kind ? [kind] : [], object } };
}
const verdicts: Readonly<Record<string, Pill>> = { HANDED_OVER: { label: '交接了', tone: 'good' }, REFUSED: { label: '拒收', tone: 'warn' }, PENDING_CONFIRMATION: { label: '对不上', tone: 'warn' } };
export const verdictPill = (verdict: string): Pill => verdicts[verdict] ?? { label: verdict, tone: 'muted' };

// ── 委托与成本 ──

const uncostedWords: Readonly<Record<string, string>> = {
  NOT_CONFIGURED: '协议那一版没写运完怎么收费',
  AGREEMENT_NOT_EFFECTIVE: '运完那天协议还没生效，或者过期了',
  AGREEMENT_TERMINATED: '协议那一版终止了',
  PROCUREMENT_CONTEXT_MISSING: '委托上没记是协议的哪一版',
  FORMATION_DEFECT: '行程和委托的记录对不上，要请管系统的同事看',
};
export const uncostedWhy = (reason: string) => uncostedWords[reason] ?? reason;
/** 换一版协议就能算出来的；记录对不上的换版也没用。 */
export const curedByRevision = (reason: string) => reason !== 'FORMATION_DEFECT';
export const uncostedReasons = Object.keys(uncostedWords).map((value) => ({ value, label: uncostedWords[value] }));

/** 这一段的供应商成本到哪了。 */
export function costWords(row: Pick<ActualFulfillmentSegmentRecord, 'adoptionStanding' | 'standing'>, found: WorkbenchSegment | undefined): string {
  if (row.adoptionStanding === 'SELF_PERFORMED') return '本公司自己运，没有供应商成本';
  if (row.adoptionStanding !== 'ADOPTED') return '先定谁来运，才算得出供应商成本';
  if (!found) return '';
  if (found.unformed) return `没算出来：${uncostedWhy(found.unformed)}`;
  const heads = found.heads ?? [];
  const void_ = heads.filter((head) => head.invalidated).length;
  const good = heads.length ? heads.length - void_ : found.occurrences;
  if (good) return `算出来 ${good} 笔${void_ ? `，作废了 ${void_} 笔等重算` : ''}`;
  return void_ ? `作废了 ${void_} 笔，等重算` : '货运完了就算';
}

export interface CommissionLine extends WorkbenchCommission {
  /** 照这份委托运的段，运完了的也在。 */
  segments: WorkbenchSegment[];
}
export const commissionLines = (commissions: readonly WorkbenchCommission[], segments: readonly WorkbenchSegment[]): CommissionLine[] =>
  commissions.map((commission) => ({ ...commission, segments: segments.filter((segment) => segment.commission === commission.commission) }));
export function commissionPill({ cancelled, segments }: CommissionLine): Pill {
  if (cancelled) return { label: '取消了', tone: 'muted' };
  if (!segments.length) return { label: '还没有段用它', tone: 'warn' };
  const moving = segments.filter((segment) => segment.inControl ?? !segment.closed).length;
  return moving ? { label: `在运 ${moving} 段`, tone: 'good' } : { label: `${segments.length} 段运完了`, tone: 'muted' };
}
export const agreementText = (commission: WorkbenchCommission): string => [commission.agreementObject ?? '', currentAgreementVersion(commission)].filter(Boolean).join(' ') || '没记是哪份协议';
/** 委托怎么搜：认成了包裹的点名那几件，写的是承运商名称的换成编号。 */
export function commissionLook(found: ParcelSearch, parties: ReadonlyMap<string, string>): WorkbenchLook {
  const { q, object } = lookFor(found, parties);
  return { q, object };
}

// ── 班次与订舱 ──

const bookings: Readonly<Record<string, Pill>> = {
  PENDING_CONFIRMATION: { label: '等承运商答复', tone: 'warn' },
  WAITLISTED: { label: '候补', tone: 'warn' },
  CONFIRMED: { label: '订到了', tone: 'good' },
  PARTIALLY_CONFIRMED: { label: '只订到一部分', tone: 'warn' },
  REFUSED: { label: '没订到', tone: 'warn' },
  EXPIRED: { label: '过期了', tone: 'muted' },
  WITHDRAWN: { label: '承运商收回了', tone: 'warn' },
};
export const bookingPill = ({ standing, cancelledAt }: Pick<BookingRequestRecord, 'standing' | 'cancelledAt'>): Pill => (cancelledAt ? { label: '取消了', tone: 'muted' } : (bookings[standing] ?? { label: standing, tone: 'muted' }));
/** 还等着承运商答复的：没取消，也还没有定局；候补的以后还会再答一次。 */
export const answerable = ({ standing, cancelledAt }: Pick<BookingRequestRecord, 'standing' | 'cancelledAt'>): boolean => !cancelledAt && (standing === 'PENDING_CONFIRMATION' || standing === 'WAITLISTED');
export const mayAnswer = (row: BookingRequestRecord, may: May): boolean => answerable(row) && may(bookingAnswerDecision);
export const bookingAnswers = [
  { value: 'ACCEPTED', label: '订到了' },
  { value: 'WAITLISTED', label: '候补' },
  { value: 'REFUSED', label: '没订到' },
  { value: 'EXPIRED', label: '过期了' },
  { value: 'WITHDRAWN', label: '收回了' },
] as const;
export const answerWord = ({ outcome }: Pick<BookingAnswerRecord, 'outcome'>): string => bookingAnswers.find((each) => each.value === outcome)?.label ?? outcome;
/** 按件计的 PCS 词典里没有重量义，这里只说「件」；查不到的单位是承运商自己登记的，原样显示。 */
const unitWord = (unit: string) => (unit === 'PCS' ? '件' : (weightUnitLabels[unit] ?? unit));
export const amountText = (quantity: number | string, unit: string): string => `${quantity} ${unitWord(unit)}`;
const documents: Readonly<Record<string, Pill>> = { IN_FORCE: { label: '有效', tone: 'good' }, REVOKED: { label: '撤销了', tone: 'warn' }, SUPERSEDED: { label: '换成新的了', tone: 'muted' } };
export const documentKinds = Object.entries(documents).map(([value, { label }]) => ({ value, label }));
/** 改过的总单每一版各是一行，各写着自己当时的状态：筛一种状态时只看没有再改过的那一版。 */
export const documentLook = (term: string, kind: string): CatalogueConditions => ({ ...(term ? { q: term } : {}), filters: kind ? { standing: [kind], revision: ['LATEST'] } : {} });
export const documentPill = ({ standing, revised }: Pick<CarrierMasterDocumentRecord, 'standing' | 'revised'>): Pill => (revised ? { label: '改过了', tone: 'muted' } : (documents[standing] ?? { label: standing, tone: 'muted' }));
const bounceWords: Readonly<Record<string, string>> = { BOOKING_NOT_REGISTERED: '系统里没有这个订舱', SOURCE_NOT_SERVICE_PROVIDER: '答复的不是委托的那家承运商' };
export const bounceWhy = (basis: string): string => bounceWords[basis] ?? basis;
