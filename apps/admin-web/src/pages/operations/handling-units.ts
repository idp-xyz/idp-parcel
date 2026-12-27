// 网点收到的每件货（GET /node-handling-units）：读口的形状，和一行上说的话。纯逻辑，不带 React。

import type { StatusTone } from '../../vocabulary/status';
import { exchangeMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CatalogueFacets, type CataloguePage } from '../catalogue-query';
import { identityDispositionDecision, manualMeasurementDecision, manualReceptionDecision, pendingIdentityRecheckDecision } from '../operator-grants';
import { parcelSearchLimit, type ParcelSearch } from '../shipment-request/parcel-numbers';
import { parcelIdsOfDisplay } from '../shipment-request/ref-no';
import { advicesShow, nodeOpsHash, type UnitTask } from './node-ops-address';
import type { ActualMeasurementRecord, IdentityDispositionRecord, UnidentifiedItemRecord } from './records-api';

export type HandlingUnitNextStep = 'DESIGNATE' | 'IDENTIFY' | 'WEIGH' | 'NONE';

/** 一条判断链此刻的当前有效版本：待识别册那一行的各格，另带怎么收的、到站时服务怎样、谁指定过。 */
export interface HandlingUnitHead extends UnidentifiedItemRecord {
  kind: string;
  deliveredBy: string;
  serviceMarkers: string[];
  serviceResultCheck?: string;
  enteredBy?: string;
  originalDocument?: string;
  disposition?: IdentityDispositionRecord;
}
/** 收到的一件货。released 两键缺席即还在网点；measurement 缺席即还没有作数的称重。 */
export interface HandlingUnit {
  unit: string;
  nextStep: HandlingUnitNextStep | (string & {});
  waitingSince: string;
  receivedAt: string;
  parcel?: string;
  control: { node: string; kind: string; establishedAt: string; releasedAt?: string; releasedBy?: string };
  /** 本次服务此刻了结了没有：FINAL 办完了，CANCELLED 取消了；没了结或认不出是哪件时缺席。 */
  serviceEnded?: string;
  containedIn?: string;
  measurement?: ActualMeasurementRecord;
  measured: number;
  heads: HandlingUnitHead[];
}
export interface HandlingUnitListBody {
  outcome: 'HANDLING_UNITS_LISTED';
  units: HandlingUnit[];
  page: CataloguePage;
  facets?: CatalogueFacets;
}
export const listHandlingUnits = (conditions: CatalogueConditions = {}, after: string | null = null): Promise<ApiResult<HandlingUnitListBody>> =>
  exchangeMasterData<HandlingUnitListBody>(catalogueRequestPath('/node-handling-units', conditions, after));

export const taskStep: Readonly<Record<UnitTask, HandlingUnitNextStep>> = { designate: 'DESIGNATE', identify: 'IDENTIFY', weigh: 'WEIGH' };

// ── 条件 ──

export interface UnitLook {
  task: UnitTask | '';
  node: string;
  /** 只看还在网点的。 */
  here?: boolean;
  sort?: string;
}
/** 屏上抄下来的包裹号：照号认包裹那一口只认带前缀的整串，补回去才点得到名。 */
const parcelNumber = /^[A-Z2-7]{26}$/;
/**
 * 人手里拿的号照字面对货上的号、内部标签与送货人，也按它认成的那几件包裹点名；读口上两样命中一样就算。号码对上好几件、还没认出来的，
 * 和已经认成其中一件的，用的是同一个号，都要出来。
 */
export function unitConditions({ term, parcels }: ParcelSearch, { task, node, here, sort }: UnitLook): CatalogueConditions {
  return {
    ...(term ? { q: term } : {}),
    ...(sort ? { sort } : {}),
    filters: { nextStep: task ? [taskStep[task]] : [], node: node ? [node] : [], inHand: here ? ['true'] : [], parcel: parcelsNamed({ term, parcels }) },
  };
}
/** 检索词认成的那几件包裹；还没认回来的先照包裹号的样子猜，对上太多件的不点名，照字面搜。 */
export function parcelsNamed({ term, parcels }: Pick<ParcelSearch, 'term' | 'parcels'>): readonly string[] {
  const known = parcels ?? (parcelNumber.test(term) ? parcelIdsOfDisplay(term) : []);
  return known.length <= parcelSearchLimit ? known : [];
}

// ── 认没认出来 ──

export interface Pill {
  label: string;
  tone: StatusTone;
}
/** 说这件货用哪一条判断链：还没认出来的在前。 */
export const headOf = (unit: HandlingUnit): HandlingUnitHead | undefined => unit.heads.find((head) => head.identityConflict) ?? unit.heads.find((head) => !head.association) ?? unit.heads[0];
/** 货上的号：补录过的按补录的，没有就是扫到的那个。 */
export const markOf = (head: Pick<HandlingUnitHead, 'markSupplement' | 'externalMark'> | undefined): string => head?.markSupplement?.mark ?? head?.externalMark ?? '';
/** 可能是哪几件：各条链记着的候选，加上已经认成的。 */
export const candidatesOf = (unit: HandlingUnit): string[] => [...new Set(unit.heads.flatMap((head) => [...head.candidates, ...(head.association ? [head.association] : [])]))].sort();

export function unitPill({ nextStep, parcel }: Pick<HandlingUnit, 'nextStep' | 'parcel'>): Pill {
  if (nextStep === 'DESIGNATE') return { label: '等人指定', tone: 'warn' };
  if (nextStep === 'IDENTIFY') return { label: '认不出是谁的', tone: 'warn' };
  return parcel ? { label: '认出来了', tone: 'good' } : { label: '说不准', tone: 'warn' };
}

const conflictWords: Readonly<Record<string, string>> = {
  AMBIGUITY_ONLY: '对得上一件，可还有一张没受理完的运单也报了这个号',
  ONE_MARK_ON_TWO_UNITS: '用这个号的包裹，已经认在另一件货上了',
};
/** 为什么还没认出来，一句话。认出来了的答空。 */
export function whyUnknown(unit: HandlingUnit): string {
  if (unit.nextStep !== 'DESIGNATE' && unit.nextStep !== 'IDENTIFY') return '';
  const head = headOf(unit);
  if (!head) return '';
  const count = candidatesOf(unit).length;
  if (unit.nextStep === 'DESIGNATE') {
    if (!head.identityConflict) return '收过不止一次，认成了不同的包裹';
    if (head.identityConflictCause === 'MULTIPLE_CANDIDATES') return `有 ${count} 件包裹都用这个号`;
    return conflictWords[head.identityConflictCause ?? ''] ?? (count > 1 ? `有 ${count} 件包裹都对得上` : '号码对不准是哪一件');
  }
  if (head.identityCheck === 'UNCHECKED') return '收货时没查成，要再核对一次';
  if (!markOf(head) && !head.sourcePreserved) return '收货时没有留下货上的号';
  if (!head.candidates.length) {
    // 指定了别的一件货、顺带说这一件不是它的，也是有人看过。
    if (head.disposition) return '有人看过，说不是号码对上的那几件';
    return head.identityCheck === 'CHECKED' ? '系统里没有用这个号的包裹' : '没有查过的记录，要再核对一次';
  }
  switch (head.deliveryScopeCheck) {
    case 'UNCONFIGURED':
      return '号码是客户自己编的，收货那时公司还没定预报多早多晚算数';
    case 'VERIFIED':
      return '号码对得上，可不是送货单上那家客户的';
    case 'UNVERIFIED':
      return head.deliveryScopeUnverifiedReason === 'BINDINGS_NOT_ALL_CONFIRMED' ? '号码是客户自己编的，收货时送货单上的客户还没有都确认' : head.deliveryScopeUnverifiedReason === 'NO_BASIS' ? '号码是客户自己编的，还没有单据说明是替谁送的' : '号码是客户自己编的，收货时出示的单据对不上';
    default:
      return '号码对得上，还说不准是不是这一件';
  }
}

/** 再核对一次问到了什么；没认出来的不记进册，册上仍是收货那时的。 */
export type AskedNow = Pick<HandlingUnitHead, 'candidates' | 'deliveryScopeCheck' | 'deliveryScopeUnverifiedReason' | 'deliveryScopeInapplicability'>;
/** 照刚问到的说这一件还差什么。 */
export function asAsked(unit: HandlingUnit, { candidates, deliveryScopeCheck, deliveryScopeUnverifiedReason, deliveryScopeInapplicability }: AskedNow): HandlingUnit {
  const head = headOf(unit);
  return { ...unit, heads: unit.heads.map((each) => (each === head ? { ...each, candidates, deliveryScopeCheck, deliveryScopeUnverifiedReason, deliveryScopeInapplicability } : each)) };
}

/** 接着该怎么办，写在右栏里；`to` 是去哪里办。 */
export interface UnitAdvice {
  text: string;
  to?: { label: string; hash: string };
}
const byTracking = '货上另有跟踪号（渠道面单上的号）的，照那个号补录，不用送货单也认得出。';
const scopeWords: Readonly<Record<string, string>> = {
  NO_BASIS: '收货时没有出示送货预报或交接单。',
  BASIS_NOT_REGISTERED: '收货时出示的单据，系统里没有这个编号。',
  NUMBER_NOT_PRE_ADVISED: '出示的那份预报里没有这个号。',
};
const unfitWords: Readonly<Record<string, string>> = {
  NODE_MISMATCH: '出示的单据是送到别的网点的。',
  OUTSIDE_WINDOW: '来得太早或太晚，出示的那份预报不算数了。',
  WITHDRAWN: '出示的那份预报，客户已经撤回。',
  NOT_A_HANDOVER_MEMBER: '出示的交接单上没有这件货。',
};
/** 号码对得上、还差的那一步；说不上来的答空。 */
export function scopeWhy({ deliveryScopeCheck, deliveryScopeUnverifiedReason, deliveryScopeInapplicability }: Pick<UnidentifiedItemRecord, 'deliveryScopeCheck' | 'deliveryScopeUnverifiedReason' | 'deliveryScopeInapplicability'>): string {
  if (deliveryScopeCheck === 'UNCONFIGURED') return '收货那时候公司还没定预报多早多晚算数。';
  if (deliveryScopeCheck === 'VERIFIED') return '号码对上的不是单据上那家客户的。';
  if (deliveryScopeUnverifiedReason === 'BINDINGS_NOT_ALL_CONFIRMED') return '送货单上的客户还没有都确认。';
  return unfitWords[deliveryScopeInapplicability ?? ''] ?? scopeWords[deliveryScopeUnverifiedReason ?? ''] ?? '';
}
export function unitAdvice(unit: HandlingUnit): UnitAdvice[] {
  const head = headOf(unit);
  if (!head) return [];
  if (unit.nextStep === 'DESIGNATE') {
    if (head.identityConflict && head.identityConflictCause === 'AMBIGUITY_ONLY') return [{ text: '那张运单被拒绝或撤回以后，系统会自己再认一次；等不及就看过货，指定是哪一件。' }];
    return [{ text: '看过货上的寄收件信息，指定是哪一件；都不是也照实说。定下来以前，这件货不能往下走。' }];
  }
  if (unit.nextStep !== 'IDENTIFY') return [];
  if (!head.sourcePreserved) return [{ text: '收货时没有留下号，照号再认不了。换一个内部标签、带着货上的号重新登一次收货，这一行照样留着。' }];
  if (head.identityCheck === 'UNCHECKED' || (!head.candidates.length && !head.identityCheck && !head.disposition)) return [{ text: '再核对一次，系统照货上的号重新找。' }];
  if (!head.candidates.length) return [{ text: '对一遍货上的号：扫错了、录成了运单号，或者货上还有别的号，照货上的补录。客户后来把这个号报上来，系统会自己再认一次。' }];
  switch (head.deliveryScopeCheck) {
    case 'UNCONFIGURED':
      return [{ text: '公司把收货那时候的也定上，再核对一次。', to: { label: '看预报', hash: nodeOpsHash({ show: advicesShow }) } }, { text: byTracking }];
    case 'UNVERIFIED': {
      const note = head.assignedHandoverNote ?? (head.deliveryScopeBasis?.kind === 'DELIVERY_HANDOVER_NOTE' ? head.deliveryScopeBasis.id : undefined);
      if (head.deliveryScopeUnverifiedReason === 'BINDINGS_NOT_ALL_CONFIRMED' && note)
        return [{ text: '送货单上的客户都确认以后，系统会自己再认一次。再认还是没认出来，或者有一家说过不是他的，就要另想办法。', to: { label: '看这张送货单', hash: nodeOpsHash({ show: 'notes', open: note }) } }, { text: byTracking }];
      return [{ text: scopeWhy(head) + byTracking }];
    }
    default:
      return [{ text: byTracking }];
  }
}

// ── 能做什么 ──

export type UnitAct = 'designate' | 'supplement' | 'recheck' | 'weigh';
export const unitActLabels: Readonly<Record<UnitAct, string>> = { designate: '指定是哪件', supplement: '补录号码', recheck: '再核对一次', weigh: '称重' };
const unitActTitles: Readonly<Record<UnitAct, string>> = {
  designate: '看过货，指定是哪一件，或者都不是',
  supplement: '照货上的号补录，系统马上再认一次',
  recheck: '照现在的号，叫系统再找一次',
  weigh: '登毛重和长宽高',
};
const unitActGrants: Readonly<Record<UnitAct, string>> = { designate: identityDispositionDecision, supplement: manualReceptionDecision, recheck: pendingIdentityRecheckDecision, weigh: manualMeasurementDecision };

/** 补录与再核对指名的那一版：没认出来、扫到的号留着、没有后续；号码撞了的只有「另一张没受理完的运单也报了」这一种还能再认。 */
export const recheckable = (unit: HandlingUnit): HandlingUnitHead | undefined =>
  unit.heads.find((head) => !head.association && head.sourcePreserved && !!head.judgmentVersion && !head.succeededBy && (!head.identityConflict || head.identityConflictCause === 'AMBIGUITY_ONLY'));

/** 货已经不在手上了，照当时的称量单补一笔。 */
export const lateWeighing = { label: '补登称重', title: '照当时的称量单，补登毛重和长宽高' };
/** 这件货能办的几件事，最该先办的在头一个。`may` 是有没有这一种授予；没有的不给。 */
export function unitActs(unit: HandlingUnit, may: (decision: string) => boolean): { act: UnitAct; label: string; title: string }[] {
  const head = recheckable(unit);
  const acts: UnitAct[] = [];
  if (unit.nextStep === 'DESIGNATE') {
    acts.push('designate');
    if (head) acts.push('recheck');
  } else if (unit.nextStep === 'IDENTIFY' && head) {
    // 没查成的、公司没定预报时间的先再查一次；查过没有的，再查多半还是没有，先照货上的号改。
    acts.push(...((head.identityCheck === 'CHECKED' && head.deliveryScopeCheck !== 'UNCONFIGURED') || head.disposition ? (['supplement', 'recheck'] as const) : (['recheck', 'supplement'] as const)));
    // 看过说都不是的，照原来的号再查一次还是那几件。
    if (head.disposition && !head.candidates.length) acts.splice(acts.indexOf('recheck'), 1);
  }
  acts.push('weigh');
  return acts.filter((act) => may(unitActGrants[act])).map((act) => {
    if (act === 'weigh' && unit.control.releasedAt) return { act, label: lateWeighing.label, title: lateWeighing.title };
    return { act, label: act === 'weigh' && unit.measured ? '再称一次' : unitActLabels[act], title: unitActTitles[act] };
  });
}
/** 行尾那一枚：轮到哪一步就是哪一步。 */
export function unitStep(unit: HandlingUnit, may: (decision: string) => boolean): { act?: UnitAct; label: string; title: string } | null {
  if (unit.nextStep === 'NONE') return null;
  const [first] = unitActs(unit, may).filter(({ act }) => act !== 'weigh' || unit.nextStep === 'WEIGH');
  if (first) return first;
  return { label: '等同事办', title: unit.nextStep === 'WEIGH' ? '要有「录入称重量方」授予的同事来称' : unit.nextStep === 'DESIGNATE' ? '要有「身份冲突处置」授予的同事来指定' : '要有「手工登记收寄」或「待识别复核」授予的同事来办' };
}

// ── 几格 ──

export const taskText: Readonly<Record<UnitTask, { text: (count: number | null) => string; why: string }>> = {
  designate: { text: (count) => (count === null ? '号码对上好几件，等人指定' : `${count} 件号码对上好几件，等人指定`), why: '看过货才说得准是哪一件，等得最久的在前' },
  identify: { text: (count) => (count === null ? '认不出是谁的' : `${count} 件认不出是谁的`), why: '号码没对上，或者还没有单据说明是替谁送的，等得最久的在前' },
  weigh: { text: (count) => (count === null ? '在网点还没称重' : `${count} 件在网点还没称重`), why: '称了才按实重算运费，等得最久的在前' },
};

export const weightText = ({ weightValue, weightUnit }: Pick<ActualMeasurementRecord, 'weightValue' | 'weightUnit'>): string => `${weightValue} ${weightUnit}`;
export const sizeText = ({ length, width, height, dimensionUnit }: Pick<ActualMeasurementRecord, 'length' | 'width' | 'height' | 'dimensionUnit'>): string => `${length}×${width}×${height} ${dimensionUnit}`;

export const weightPill = ({ voided }: Pick<ActualMeasurementRecord, 'voided'>): Pill => (voided ? { label: '作废了', tone: 'muted' } : { label: '作数', tone: 'good' });

const markerWords: Readonly<Record<string, string>> = { CANCELLED: '收到时运单已经取消' };
/** 服务已经停了的：先照此刻说，此刻没停的再说收到时怎样，和收到时没查成有没有停的。 */
export function serviceNote(unit: HandlingUnit): string {
  if (unit.serviceEnded) return unit.serviceEnded === 'CANCELLED' ? '这一件的运单取消了' : '这一件已经办完了';
  const head = unit.heads.find((each) => each.association);
  if (!head) return '';
  if (head.serviceMarkers.length) return head.serviceMarkers.map((marker) => markerWords[marker.split('/')[0]] ?? '收到时这一件的服务已经结束').join('；');
  return head.serviceResultCheck === 'UNREADABLE' ? '收到时没查成运单有没有取消' : '';
}
/** 现在在哪：还在网点、装进了哪个袋子、交出去了。 */
export function whereText(unit: HandlingUnit): string {
  if (unit.control.releasedAt) return '交出去了';
  return unit.containedIn ? `装在 ${unit.containedIn}` : '在网点';
}
