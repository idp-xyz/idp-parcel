// 经营核算页上怎么说（纯函数，node:test 直接跑）：毛利走到哪、缺的是哪一样、去哪里补、一项收入或成本怎么来的。

import { hashWithQueryValue } from '../../templates/address-query';
import { labelFor } from '../../vocabulary/status';
import { chargesHash } from '../charges/charges-address';
import { casesHash } from '../customs/cases-address';
import { manualCustomsFeeHash } from '../customs/declaration-handling';
import { formatInstant } from '../moment';
import type { Pill } from '../operations/handling-units';
import { segmentHash } from '../operations/segment-records';
import { currentRefdataNames, type RefdataNames } from '../refdata-names';
import type {
  CostAllocationRecord,
  DirectOperatingDispositionRecord,
  DirectOperatingRederiveRecord,
  DirectOperatingSegmentGap,
  OperatingComponentAllocation,
  OperatingComponentConversion,
  OperatingComponentRecord,
  OperatingParcelRecord,
  OperatingResultRecord,
} from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { feeItemLabel } from '../settlement/ops-refs';
import { SETTLEMENT_PARAMETERS_TAB_PARAM, settlementStallsHash } from '../settlement/parameters-address';
import { parcelNoOf } from '../shipment-request/ref-no';
import { billsHash } from '../supplier-bills/supplier-bills-address';
import { isReason, reasonCodes, type OperatingTask, type ReasonCode } from './operating-address';
import type { ParcelInHand } from './operating-books';

export const taskWords: Readonly<Record<OperatingTask, { text: string; unit: string; why: string; none: string }>> = {
  fix: { text: '要人补', unit: '件', why: '毛利算不出来，缺的那一样不会自己来：照行上写的去补，补好了系统自己重算', none: '没有要人补的' },
  loss: { text: '亏本', unit: '件', why: '已确认或预估的毛利是负的：点开看是收少了，还是哪一段付多了', none: '没有亏本的' },
  left: { text: '没分完', unit: '笔', why: '有一部分钱没有分到任何一件货上，那些货的毛利不准', none: '都分完了' },
};

// ── 缺的是哪一样 ──

/** 一个能点开的去处。 */
export interface Going {
  label: string;
  href: string;
}
type Gap = DirectOperatingSegmentGap | undefined;
interface Lack {
  /** 行上那一格怎么说。 */
  short: string;
  /** 没有点名哪一段、哪一批时，详情里怎么说。 */
  text: string;
  /** 去哪里补。要知道是哪一段、哪一批才去得了的，没点名就没有。 */
  go?: (gap: Gap) => Going | undefined;
}
/** 本位币换算登在结算参数的这一签；几件货一起的怎么分，定在费用项目上。 */
const operatingParametersHash = hashWithQueryValue('#/settlement-parameters', SETTLEMENT_PARAMETERS_TAB_PARAM, 'operating');
const stalls = () => ({ label: '去看停在哪一步', href: settlementStallsHash });
const parameters = (label: string) => () => ({ label, href: operatingParametersHash });
const atSegment = (label: string) => (gap: Gap) => (gap?.segment ? { label, href: segmentHash(gap.segment) } : undefined);
const customsUnitHash = (unit: string) => casesHash({ keyword: unit });

const lacks: Readonly<Record<ReasonCode, Lack>> = {
  SEGMENT_UNCOMMISSIONED: { short: '有一段没指定委托', text: '走过的运输段里有一段还没指定委托，也没写明本公司自营，那一段不会有成本', go: atSegment('去指定委托') },
  SEGMENT_NOT_LEFT: { short: '有一段没登离段', text: '货已经走完了，有一段上还写着它没离开，是交接或离段漏登了', go: atSegment('去补登离段') },
  SEGMENT_OPEN: { short: '有一段等关段', text: '走过的运输段里有一段系统不会自己算运费，要关了段才算到齐', go: atSegment('去关段') },
  SEGMENT_COST_UNFORMED: { short: '有一段运费算不出来', text: '走过的运输段里有一段的运费算不出来', go: atSegment('去看这一段') },
  SUPPLIER_COST_UNFORMED: { short: '供应商成本没算出来', text: '有一笔供应商成本还没算出来，可能停着，也可能还在算', go: stalls },
  SUPPLIER_SIDE_MISSING: { short: '没有供应商成本', text: '只有客户费用，一笔供应商成本都没有。协议算不出来的，照单据在「人工登记的成本」里登', go: () => ({ label: '去登成本', href: billsHash({ show: 'manual' }) }) },
  CUSTOMS_HANDLER_UNSTATED: { short: '没写由谁报关', text: '所在的报关批次已放行，还没写由谁报关', go: (gap) => (gap?.declaration ? { label: '去写由谁报关', href: customsUnitHash(gap.declaration) } : undefined) },
  CUSTOMS_CHARGE_UNRESOLVED: { short: '报关费算不出来', text: '所在的报关批次已放行，报关费算不出来', go: (gap) => (gap?.declaration ? { label: '照账单登一笔', href: manualCustomsFeeHash(gap.declaration) } : undefined) },
  CUSTOMER_SIDE_MISSING: { short: '没有客户费用', text: '只有供应商成本，客户费用还没算出来', go: stalls },
  SHARED_COST_UNCONFIGURED: { short: '没登怎么分摊', text: '有一笔几件货一起的成本，它的费用项目还没登按什么分摊', go: () => ({ label: '去定怎么分', href: '#/fee-items' }) },
  ALLOCATION_BASIS_MISSING: { short: '分摊缺重量或收入', text: '有一笔几件货一起的成本，同摊的货里有一件没有计费重量或收入，分不了' },
  ALLOCATION_MEMBERS_UNRESOLVED: { short: '同摊的货认不全', text: '有一笔几件货一起的成本，集运单元里有的货认不出是哪一件，分不了' },
  CURRENCY_MIXED: { short: '没登本位币换算', text: '客户费用和成本不是一个币种，还没登折成哪种本位币', go: parameters('去登换算') },
  CONVERSION_UNREGISTERED: { short: '有一种币没登换算', text: '有一种币还没登用哪条汇率折成本位币', go: parameters('去登换算') },
  RATE_UNAVAILABLE: { short: '取不到那天的汇率', text: '那一天取不到在用的汇率：汇率没有复核过的版本，或者那一期没登', go: () => ({ label: '去看汇率', href: '#/reference-series' }) },
  SERVICE_FORM_UNOBSERVED: { short: '认不出走哪种服务', text: '认不出这件货走的是面单渠道还是网络运输，不知道该等哪几笔成本' },
  NOT_FINAL: { short: '货还没走完', text: '货还没签收、退回或终止，后面可能还有别的段要付钱，走完了才算' },
  SEGMENT_COST_PENDING: { short: '有一段运费还在算', text: '走过的运输段里有一段的运费还在算，算完自己更新' },
  SUPPLIER_COST_UNAUDITED: { short: '供应商账单没审完', text: '有一段还没审出应付，供应商账单审完才有' },
  SHARED_COST_NOT_ALLOCATED: { short: '有成本不分摊', text: '有一笔几件货一起的成本，它的费用项目登的是不分摊，所以不出毛利' },
};
/** 早先写下的答案里才有的词。 */
const olderWords: Readonly<Record<string, string>> = {
  SHARED_COST: '有一笔几件货一起的成本，分摊之后才有',
  NON_UNIQUE_SUPPLIER: '有一笔供应商金额指到不止这一件，分摊之后才有',
};
/** 筛选项上的说法：没有客户费用这一样，没算出来的和没确认的都在它下面。 */
export const lackOption = (reason: ReasonCode): string => (reason === 'CUSTOMER_SIDE_MISSING' ? '客户费用没算出或没确认' : lacks[reason].short);
export function dispositionReasonText(reason: string | undefined): string {
  if (!reason) return '算不出来，没有记下缺什么';
  return isReason(reason) ? lacks[reason].text : (olderWords[reason] ?? reason);
}

/** 不用人管的几样：到时候自己会来，或者就是登了不分摊。 */
const comesByItself = new Set<string>(['NOT_FINAL', 'SEGMENT_COST_PENDING', 'SUPPLIER_COST_UNAUDITED', 'SHARED_COST_NOT_ALLOCATED'] satisfies ReasonCode[]);
type Adopted = Pick<ParcelInHand, 'adopted'>;
interface Missing {
  basis: string;
  reason: string;
  gap?: DirectOperatingSegmentGap;
}
const unconfirmed = ({ basis, reason }: Pick<Missing, 'basis' | 'reason'>) => basis === 'CONFIRMED' && reason === 'CUSTOMER_SIDE_MISSING';
/** 已确认口径上没有客户费用：预估也采用着的，没算出来由预估那一口说，这里就是等确认；只采用已确认的分不出是哪一种，要人去看。 */
const awaitsConfirmation = (missing: Pick<Missing, 'basis' | 'reason'>, { adopted }: Adopted) => unconfirmed(missing) && adopted.includes('ESTIMATED');
/** 采用了的口径里，哪几口一点数都没有：收付两侧都还没有事实。 */
export const silentBases = ({ adopted, results, dispositions }: Pick<ParcelInHand, 'adopted' | 'results' | 'dispositions'>): string[] => adopted.filter((basis) => ![...results, ...dispositions].some((each) => each.basis === basis));
/** 一件货各口径缺的各样，要人补的在前。 */
function missingOf({ dispositions }: Pick<OperatingParcelRecord, 'dispositions'>): Missing[] {
  const rank = ({ reason }: Missing) => (isReason(reason) ? reasonCodes.indexOf(reason) : reasonCodes.length);
  return dispositions
    .flatMap(({ basis, reason, segments }): Missing[] => (segments?.length ? segments.map((gap) => ({ basis, reason: gap.reason, gap })) : [{ basis, reason: reason ?? '' }]))
    .sort((left, right) => rank(left) - rank(right));
}
const shortOf = (missing: Missing, row: Adopted): string => (awaitsConfirmation(missing, row) ? '客户费用没确认' : unconfirmed(missing) ? '没有已确认的客户费用' : isReason(missing.reason) ? lacks[missing.reason].short : dispositionReasonText(missing.reason));
const byHand = (row: Adopted) => (missing: Missing) => !comesByItself.has(missing.reason) && !awaitsConfirmation(missing, row);
/** 这件货的客户费用：没算出来的和没确认的都在那里看得出。 */
const atCharges = (scope: string): Going => ({ label: '去看客户费用', href: chargesHash({ keyword: parcelNoOf(scope) }) });

// ── 走到哪 ──

const progressPills: Readonly<Record<string, Pill>> = {
  TO_FIX: { label: '要人补', tone: 'warn' },
  WAITING: { label: '还在等', tone: 'muted' },
  NOT_ALLOCATED: { label: '不出毛利', tone: 'muted' },
  ANSWERED: { label: '算出来了', tone: 'good' },
};
export const progressWord = (progress: string): string => progressPills[progress]?.label ?? labelFor(progress);
export function standingOf(row: ParcelInHand): { pill: Pill; note: string } {
  const missing = missingOf(row);
  const told = row.progress === 'TO_FIX' ? missing.filter(byHand(row)) : missing;
  const silent = row.progress === 'TO_FIX' ? [] : silentBases(row).map((basis) => `${labelFor(basis)}的还没有`);
  return { pill: progressPills[row.progress] ?? { label: labelFor(row.progress), tone: 'muted' }, note: [...new Set([...told.map((each) => shortOf(each, row)), ...silent])].join('、') };
}
/** 头一样要人补的去哪里补；那一样没有去处的，看后一样。 */
export function fixOf(row: ParcelInHand): Going | undefined {
  for (const missing of missingOf(row).filter(byHand(row))) {
    const going = unconfirmed(missing) ? atCharges(row.scope) : isReason(missing.reason) ? lacks[missing.reason].go?.(missing.gap) : undefined;
    if (going) return going;
  }
  return undefined;
}
export const resultAt = ({ results }: Pick<OperatingParcelRecord, 'results'>, basis: string): OperatingResultRecord | undefined => results.find((each) => each.basis === basis);
export const isLoss = (margin: string): boolean => margin.startsWith('-');

/** 重算没走完时，册上有一部分还是旧口径。只说已算几件：还剩几件读口不数。 */
export const rederiveText = ({ requestedAt, rederived }: DirectOperatingRederiveRecord): string =>
  `换算或分摊的登记改过，${formatInstant(requestedAt, { precision: 'minute' })} 起照新的重算，已经算了 ${rederived} 件；没算到的那些还是照旧的算的。`;

// ── 右栏：各口径 ──

/** 右栏一节：一个口径的毛利，或几个口径缺的一模一样时并成的一节。 */
export type BasisGroup = { kind: 'result'; bases: [string]; record: OperatingResultRecord } | { kind: 'missing'; bases: string[]; record: DirectOperatingDispositionRecord };
// 已确认是认下来的钱，排在预估前面；认不出的口径排最后，不吞。
const basisOrder = ['CONFIRMED', 'ESTIMATED', 'SETTLED'];
const basisRank = (basis: string) => (basisOrder.includes(basis) ? basisOrder.indexOf(basis) : basisOrder.length);
const sameAnswer = (left: DirectOperatingDispositionRecord, right: DirectOperatingDispositionRecord): boolean =>
  left.disposition === right.disposition && (left.reason ?? '') === (right.reason ?? '') && JSON.stringify(left.segments ?? []) === JSON.stringify(right.segments ?? []);
export function basisGroups({ results, dispositions }: Pick<OperatingParcelRecord, 'results' | 'dispositions'>): BasisGroup[] {
  const groups: BasisGroup[] = results.map((record) => ({ kind: 'result', bases: [record.basis], record }));
  for (const record of [...dispositions].sort((left, right) => basisRank(left.basis) - basisRank(right.basis))) {
    // 没有客户费用这一样，两个口径说的不是一回事：一个是没算出来，一个是没确认。
    const same = groups.find((group): group is Extract<BasisGroup, { kind: 'missing' }> => group.kind === 'missing' && record.reason !== 'CUSTOMER_SIDE_MISSING' && sameAnswer(group.record, record));
    if (same) same.bases.push(record.basis);
    else groups.push({ kind: 'missing', bases: [record.basis], record });
  }
  return groups.sort((left, right) => basisRank(left.bases[0]) - basisRank(right.bases[0]));
}
export const basisTitle = (bases: readonly string[]): string => `${bases.map((basis) => labelFor(basis)).join('、')}毛利`;

/** 原因里点名的一项：段号、报关批次或停着的那一笔；打得开的带地址。 */
export interface MissingRef {
  label: string;
  href?: string;
}
/** 缺的一样说成一句：lead 与 rest 夹着点名的几项，going 是另有的去处。 */
export interface MissingClause {
  lead: string;
  refs: MissingRef[];
  rest: string;
  going?: Going;
}
const segmentGapWords: Readonly<Record<string, string>> = {
  SEGMENT_UNCOMMISSIONED: '还没指定委托，也没写明本公司自营：打开这一段，二选一',
  SEGMENT_NOT_LEFT: '还写着这件货没离开，货却已经走完了，是漏登了：打开这一段补登离段',
  SEGMENT_OPEN: '系统不会自己算这件货的运费，多半是人工记走的：有运费先补登，登完或者没有运费就关段',
  SEGMENT_COST_UNFORMED: '这件货的运费算不出来：委托照的那一版协议要写明怎么收费，或者给委托换一版协议',
  SEGMENT_COST_PENDING: '这件货的运费还在算，算完自己更新',
};
const customsGapWords: Readonly<Record<string, string>> = {
  CUSTOMS_HANDLER_UNSTATED: '已放行，还没写由谁报关：打开清关单写明',
  CUSTOMS_CHARGE_UNRESOLVED: '已放行，报关费算不出来：打开清关单看缺什么，也可以照报关行的账单登一笔',
};
/** 停着的那一笔怎么点名：有段的打得开那一段。 */
function unformedRef({ segment, occurrence }: DirectOperatingSegmentGap): MissingRef {
  const href = segment ? segmentHash(segment) : undefined;
  if (!occurrence) return { label: segment, href };
  return segment ? { label: `${segment}（发生项 ${occurrence}）`, href } : { label: `发生项 ${occurrence}` };
}
export function missingClauses(record: Pick<DirectOperatingDispositionRecord, 'scope' | 'basis' | 'reason' | 'segments'>, row: Adopted): MissingClause[] {
  const segments = record.segments ?? [];
  if (!segments.length) {
    const missing = { basis: record.basis, reason: record.reason ?? '' };
    if (awaitsConfirmation(missing, row)) return [{ lead: '客户费用还没确认，确认了才有', refs: [], rest: '' }];
    if (unconfirmed(missing)) return [{ lead: '没有已确认的客户费用：还没算出来，或者算出来了还没确认', refs: [], rest: '', going: atCharges(record.scope) }];
    return [{ lead: dispositionReasonText(record.reason), refs: [], rest: '', going: isReason(record.reason ?? '') ? lacks[record.reason as ReasonCode].go?.(undefined) : undefined }];
  }
  const groups = new Map<string, DirectOperatingSegmentGap[]>();
  for (const gap of segments) groups.set(gap.reason, [...(groups.get(gap.reason) ?? []), gap]);
  return [...groups].map(([reason, gaps]): MissingClause => {
    if (reason === 'SUPPLIER_COST_UNFORMED') return { lead: '', refs: gaps.map(unformedRef), rest: ' 的成本还没算出来，可能停着，也可能还在算', going: stalls() };
    const customs = customsGapWords[reason];
    if (customs) {
      const units = gaps.map((gap) => gap.declaration ?? gap.segment);
      return {
        lead: '报关批次 ',
        refs: units.map((unit) => ({ label: unit, href: customsUnitHash(unit) })),
        rest: ` ${customs}`,
        going: reason === 'CUSTOMS_CHARGE_UNRESOLVED' && units.length === 1 ? lacks.CUSTOMS_CHARGE_UNRESOLVED.go?.(gaps[0]) : undefined,
      };
    }
    const refs = gaps.map((gap) => ({ label: gap.segment, href: segmentHash(gap.segment) }));
    const words = segmentGapWords[reason];
    return words ? { lead: '运输段 ', refs, rest: ` ${words}` } : { lead: `${reason} `, refs, rest: '' };
  });
}
/** 同一几句写成一行字。 */
export const missingText = (record: Pick<DirectOperatingDispositionRecord, 'scope' | 'basis' | 'reason' | 'segments'>, row: Adopted): string =>
  missingClauses(record, row)
    .map(({ lead, refs, rest }) => `${lead}${refs.map(({ label }) => label).join('、')}${rest}`)
    .join('；');

// ── 右栏：一项收入或成本 ──

/** 进毛利的这一项连正负号：成本是减。 */
export const signedAmount = ({ effect, amount }: Pick<OperatingComponentRecord, 'effect' | 'amount'>, currency: string): string => `${effect === 'DECREASES' ? '−' : '+'} ${formatMoney(amount, currency)}`;

type Sourced = Pick<OperatingComponentRecord, 'supplier' | 'feeItem' | 'segment' | 'declaration'>;
/** 这笔钱是哪一段、哪一批报关的。 */
export function placeOf({ segment, declaration }: Sourced): (Going & { lead: string }) | undefined {
  if (segment) return { lead: '运输段', label: segment, href: segmentHash(segment) };
  return declaration ? { lead: '报关批次', label: declaration, href: customsUnitHash(declaration) } : undefined;
}
/** 哪家供应商、什么费用；都查不到的为空串。 */
export const sourceName = ({ supplier, feeItem }: Sourced, partyName: (party: string) => string): string => [supplier ? partyName(supplier) : '', feeItem ? feeItemLabel(feeItem) : ''].filter(Boolean).join('，');

const allocationFormWords: Readonly<Record<string, string>> = { BY_WEIGHT: '按重', BY_PIECE: '按件', BY_REVENUE: '按收入' };
/** 分来的那一项怎么来的。来源金额照它自己的币种写；按收入时权重也是金额。 */
export function allocationText(allocation: OperatingComponentAllocation | undefined, names: RefdataNames = currentRefdataNames()): string {
  if (!allocation) return '';
  const form = allocationFormWords[allocation.form] ?? allocation.form;
  if (allocation.sourceAmount === undefined || allocation.totalWeight === undefined) return `${form}分来（算进了别家客户的收入，看得到全部客户的人才看得到明细；规则 ${allocation.rule}）`;
  const source = formatMoney(allocation.sourceAmount, allocation.currency, allocation.currency, names);
  const ratio =
    allocation.form === 'BY_REVENUE' && allocation.unit
      ? `${formatMoney(allocation.weight, '', allocation.unit, names)} / ${formatMoney(allocation.totalWeight, allocation.unit, allocation.unit, names)}`
      : `${allocation.weight} / ${allocation.totalWeight}${allocation.unit ? ` ${allocation.unit}` : ''}`;
  return `${form} ${ratio} 分自 ${source}（规则 ${allocation.rule}）`;
}
/** 换算过的那一项原币多少、照哪条汇率。 */
export function conversionText(conversion: OperatingComponentConversion | undefined, names: RefdataNames = currentRefdataNames()): string {
  if (!conversion) return '';
  return `原币 ${formatMoney(conversion.originalAmount, conversion.originalCurrency, conversion.originalCurrency, names)} × ${conversion.rate}（${conversion.series} ${conversion.seriesVersion}）`;
}

// ── 成本分摊 ──

/** 分的是哪一笔钱：同一段的运费预估时分一次、审出应付又分一次，不是付两回；整票收的客户费用也在这里分。 */
const sideWords: Readonly<Record<string, string>> = { ESTIMATE: '客户费用，预估', RECEIVABLE: '客户费用，已确认', EXPECTED_COST: '供应商成本，预估', PAYABLE: '供应商成本，审出的应付', CREDIT: '供应商退减' };
export const sideText = ({ side }: Pick<CostAllocationRecord, 'side'>): string => (side ? (sideWords[side] ?? side) : '');
export const hasLeft = ({ unallocatedAmount }: Pick<CostAllocationRecord, 'unallocatedAmount'>): boolean => !/^-?0+$/.test(unallocatedAmount);
export const allocationPill = (row: Pick<CostAllocationRecord, 'unallocatedAmount' | 'portions'>): Pill =>
  !row.portions.length ? { label: '一件都没分', tone: 'warn' } : hasLeft(row) ? { label: '没分完', tone: 'warn' } : { label: '分完了', tone: 'good' };
