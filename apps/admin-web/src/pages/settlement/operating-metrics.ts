import type {
  DirectOperatingDispositionRecord,
  DirectOperatingRederiveRecord,
  DirectOperatingSegmentGap,
  OperatingComponentAllocation,
  OperatingComponentConversion,
  OperatingComponentRecord,
  OperatingResultListResponseBody,
  OperatingResultRecord,
} from './api';
import { formatMoney } from './money';
import { currentRefdataNames, type RefdataNames } from '../refdata-names';
import { formatInstant } from '../catalogue-view';
import { casesHash } from '../customs/cases-address';
import { manualCustomsFeeHash } from '../customs/declaration-handling';
import { segmentHash } from '../operations/segment-records';
import { settlementStallsHash } from './parameters-address';
import { parcelSearchLimit, type ParcelSearch } from '../shipment-request/parcel-numbers';
import { feeItemLabel } from './ops-refs';

/** 一票包裹在某个口径上的那一条：有组成项的快照，或答不出毛利的当前答案。两种不能并成「毛利为空」。 */
export type OperatingBasisLine =
  | { kind: 'result'; record: OperatingResultRecord }
  | { kind: 'disposition'; record: DirectOperatingDispositionRecord };

/** 经营结果表的一行：一票包裹，各口径一条，已确认在前。 */
export interface OperatingParcelRow {
  scope: string;
  lines: OperatingBasisLine[];
}

export type OperatingMetricsClassification =
  | { kind: 'unconfigured' }
  | { kind: 'listed'; rows: OperatingParcelRow[] };

// 已确认是钱真的收付过的那一口，排在预估前面；认不出的口径排最后，不吞。
const basisOrder = ['CONFIRMED', 'ESTIMATED', 'SETTLED'];
const basisRank = (basis: string) => (basisOrder.includes(basis) ? basisOrder.indexOf(basis) : basisOrder.length);

/**
 * 没登记采用是整页一态。已经采用时按包裹成行：同一票的已确认与预估在一行里对着看，答不出的那一口也落在同一行。
 *
 * 毛利快照分页、答不出的答案不分页（每页都整份带上），所以先排这一页有毛利的包裹，各自并上它答不出的那一口；只有答不出的
 * 包裹排在后面。一票的两口恰好被页界分开时，两页各显它那一口。
 */
export function classifyOperatingMetrics(body: OperatingResultListResponseBody): OperatingMetricsClassification {
  if (body.outcome === 'OPERATING_BASIS_UNCONFIGURED') {
    return { kind: 'unconfigured' };
  }
  const rows = new Map<string, OperatingParcelRow>();
  const rowOf = (scope: string) => {
    const existing = rows.get(scope);
    if (existing) return existing;
    const row: OperatingParcelRow = { scope, lines: [] };
    rows.set(scope, row);
    return row;
  };
  for (const record of body.results) rowOf(record.scope).lines.push({ kind: 'result', record });
  for (const record of body.dispositions) rowOf(record.scope).lines.push({ kind: 'disposition', record });
  for (const row of rows.values()) row.lines.sort((left, right) => basisRank(left.record.basis) - basisRank(right.record.basis));
  return { kind: 'listed', rows: [...rows.values()] };
}

/** 一行里成组显的一条：一口的毛利，或几口答不出、而且原因一字不差时并成的一条（不把同一句话说两遍）。 */
export type OperatingLineGroup =
  | { kind: 'result'; basis: string; record: OperatingResultRecord }
  | { kind: 'disposition'; bases: string[]; record: DirectOperatingDispositionRecord };

function sameAnswer(left: DirectOperatingDispositionRecord, right: DirectOperatingDispositionRecord): boolean {
  return (
    left.disposition === right.disposition &&
    (left.reason ?? '') === (right.reason ?? '') &&
    JSON.stringify(left.segments ?? []) === JSON.stringify(right.segments ?? [])
  );
}

export function operatingLineGroups(row: OperatingParcelRow): OperatingLineGroup[] {
  const groups: OperatingLineGroup[] = [];
  for (const line of row.lines) {
    if (line.kind === 'result') {
      groups.push({ kind: 'result', basis: line.record.basis, record: line.record });
      continue;
    }
    const same = groups.find(
      (group): group is Extract<OperatingLineGroup, { kind: 'disposition' }> => group.kind === 'disposition' && sameAnswer(group.record, line.record),
    );
    if (same) same.bases.push(line.record.basis);
    else groups.push({ kind: 'disposition', bases: [line.record.basis], record: line.record });
  }
  return groups;
}

/**
 * 重算中横幅。登了换算、分摊规则或分法之后，系统按包裹分批重算这一户；没走完时册上的毛利与答案有一部分还是旧口径，
 * 要让看数的人知道。只写已重算几件、不写还剩几件：读口不数整户的存量。没有请求不出横幅。
 */
export function rederiveBannerText(rederive: DirectOperatingRederiveRecord | undefined): string | null {
  if (!rederive) return null;
  return `按新的换算 / 分摊口径重算中（${formatInstant(rederive.requestedAt)} 起）：已重算 ${rederive.rederived} 件，期间看到的毛利可能还是旧口径`;
}

/**
 * 经营结果签条数那一句。读口只给毛利快照分页、总数也只数快照（每票每口一条）；答不出毛利的答案不分页，每一页都整份带上。所以
 * 按票数，有毛利的与只有答不出的分开说，翻页条上的「共几条」另说明是按口径数的。
 */
export function operatingMetricsSummary(rows: readonly OperatingParcelRow[]): string {
  const withMargin = rows.filter((row) => row.lines.some((line) => line.kind === 'result'));
  const results = withMargin.reduce((count, row) => count + row.lines.filter((line) => line.kind === 'result').length, 0);
  const unanswered = rows.length - withMargin.length;
  const head = `本页 ${withMargin.length} 票有毛利（${results} 条，每个口径一条）`;
  return unanswered === 0 ? head : `${head} · 另有 ${unanswered} 票算不出毛利（不分页，每页都列全部）`;
}

/** 经营结果签翻页条上总数数的那一种：只数毛利快照。 */
export const operatingResultTotalNoun = '条毛利';

export function operatingMetricsRowKey(row: OperatingParcelRow): string {
  return row.scope;
}

// 答不出毛利的原因译成财务要做的那件事。词由服务端给，这里不另判；认不出的词照原样露出来，不吞成一句空话。
const dispositionReasonWords: Record<string, string> = {
  SERVICE_FORM_UNOBSERVED: '读不到这票走的是哪种服务（面单渠道还是网络服务），判不出要等哪几段成本',
  SHARED_COST: '挂在集运单元或班次上，共享成本要分摊之后才出',
  NON_UNIQUE_SUPPLIER: '有一笔供应商金额指到不止这一票，要分摊之后才出',
  NOT_FINAL: '网络服务的包裹还没终局（签收、退回之类的最终结果），后面可能还有段的成本，终局之后才算',
  SUPPLIER_COST_UNFORMED: '有一段的预期成本还没形成（采购计费停着或还在算）',
  SUPPLIER_COST_UNAUDITED: '有一段还没审出应付，供应商账单审完才出',
  CUSTOMER_SIDE_MISSING: '只有供应商成本，客户费用还没有',
  SUPPLIER_SIDE_MISSING: '只有客户费用，供应商成本还没有',
  CURRENCY_MIXED: '客户费用与各段成本币种不同，这一户还没登本位币换算',
  CONVERSION_UNREGISTERED: '有一种币还没登折成本位币用的汇率序列',
  RATE_UNAVAILABLE: '那一刻取不到在用汇率：汇率序列没有复核通过的版本，或那一期没登',
  SHARED_COST_UNCONFIGURED: '有一笔指到多件的金额，它的费用项目还没登分摊规则或分法',
  SHARED_COST_NOT_ALLOCATED: '有一笔指到多件的金额，它的费用项目登记为不分摊',
  ALLOCATION_BASIS_MISSING: '有一笔指到多件的金额，同摊的包裹里有一件取不到权重（计价重量或收入）',
  ALLOCATION_MEMBERS_UNRESOLVED: '有一笔指到多件的金额，集运单元里有实物认不出是哪件包裹',
  SEGMENT_UNCOMMISSIONED: '走过的段里有一段还没指定委托，也没声明本公司自营，那一段不会有成本',
  SEGMENT_NOT_LEFT: '这一票还在某一段上，离段之后才出',
  SEGMENT_OPEN: '走过的段里有一段，这一票离段时系统不会自己算运费，要关了段才算到齐',
  SEGMENT_COST_UNFORMED: '走过的段里有一段，这一票的运费算不出来（实际履约发生项没形成）',
  SEGMENT_COST_PENDING: '走过的段里有一段，这一票的运费还在算',
  CUSTOMS_HANDLER_UNSTATED: '所在的报关批次已全部放行，还没写由谁报关',
  CUSTOMS_CHARGE_UNRESOLVED: '所在的报关批次已全部放行，报关费算不出来',
};

/** 原因里点名的一项：段号、报关批次或发生项；能打开的带地址。 */
export interface DispositionRef {
  label: string;
  href?: string;
}

/**
 * 答不出的原因按缺的那一样分成的一句：「运输段 ⟨段号⟩ 还没指定委托……」。lead 与 rest 夹着点名的几项，页面把点名的那几项
 * 做成链接；link 是另有的去处（「结算参数 › 待处理」、照账单登一笔）。
 */
export interface DispositionClause {
  lead: string;
  refs: DispositionRef[];
  rest: string;
  link?: { label: string; href: string };
}

// 每一种段的缺口说缺什么、怎么办，说的都是这一票在这一段上的事：别的货还在不在段上、段关没关，只有系统不会自己算运费的那一种才看。
// 指定委托、声明本公司自营与关段都在段的单据页上，段号就是去处。发生项没形成多半是委托所依的协议那一版没声明收费条件、未生效或
// 已终止，补好协议或给委托换版之后系统会补形成。
const segmentGapWords: Record<string, string> = {
  SEGMENT_UNCOMMISSIONED: '还没指定委托，也没声明本公司自营：打开段，二选一',
  SEGMENT_NOT_LEFT: '上这一票还没离段：登记了下一次交接或签收就离段',
  SEGMENT_OPEN: '上系统不会自己算这一票的运费，多半是人工终止离段的：有运费先补登，登完或没有运费就关段',
  SEGMENT_COST_UNFORMED: '上这一票的运费算不出来（实际履约发生项没形成）：委托所依的那一版协议要写明收费条件，或给委托换一版协议',
  SEGMENT_COST_PENDING: '上这一票的运费还在算：算完自己更新，不用处理',
};

// 海关全部放行了、报关费还没落定的批次：一批一句，点名批次。写明由谁报关、看缺什么都在清关单的报关批次签。
const customsUnitsHash = casesHash('#/customs-cases', { tab: 'units', unadmittedOnly: false });
const customsGapWords: Record<string, string> = {
  CUSTOMS_HANDLER_UNSTATED: '已放行，还没写由谁报关：在报关批次里写明',
  CUSTOMS_CHARGE_UNRESOLVED: '已放行，报关费算不出来：在报关批次里看缺什么，也可以照报关行的账单登一笔人工成本',
};

const stallsLink = { label: '去结算参数 › 待处理', href: settlementStallsHash };

/** 停着的发生项怎么点名：「段号（发生项 X）」，没有段的写「发生项 X」；有段的打得开那一段。 */
function unformedRef(gap: DirectOperatingSegmentGap): DispositionRef {
  if (!gap.occurrence) return { label: gap.segment, href: gap.segment ? segmentHash(gap.segment) : undefined };
  if (!gap.segment) return { label: `发生项 ${gap.occurrence}` };
  return { label: `${gap.segment}（发生项 ${gap.occurrence}）`, href: segmentHash(gap.segment) };
}

/**
 * 答不出毛利那一行的几句。缺的是某几段时按缺的那一样分组点名，各说怎么办，段号打得开那一段；预期成本还没形成的点名停着的发生项，
 * 指去「待处理」；报关费没落定的点名报关批次，算不出来的另给照账单登一笔的去处；别的原因照 dispositionReasonText 一句。
 */
export function dispositionClauses(record: Pick<DirectOperatingDispositionRecord, 'reason' | 'segments'>): DispositionClause[] {
  const segments = record.segments ?? [];
  if (segments.length === 0) {
    return [
      {
        lead: dispositionReasonText(record.reason),
        refs: [],
        rest: '',
        link: record.reason === 'SUPPLIER_COST_UNFORMED' ? stallsLink : undefined,
      },
    ];
  }
  const groups = new Map<string, DirectOperatingSegmentGap[]>();
  for (const gap of segments) groups.set(gap.reason, [...(groups.get(gap.reason) ?? []), gap]);
  return [...groups].map(([reason, gaps]): DispositionClause => {
    if (reason === 'SUPPLIER_COST_UNFORMED') {
      return { lead: '', refs: gaps.map(unformedRef), rest: ' 的预期成本还没形成（采购计费停着或还在算），停在哪一步看待处理', link: stallsLink };
    }
    const customs = customsGapWords[reason];
    if (customs) {
      const units = gaps.map((gap) => gap.declaration ?? gap.segment);
      return {
        lead: '报关批次 ',
        refs: units.map((unit) => ({ label: unit, href: customsUnitsHash })),
        rest: ` ${customs}`,
        link: reason === 'CUSTOMS_CHARGE_UNRESOLVED' && units.length === 1 ? { label: '照账单登一笔', href: manualCustomsFeeHash(units[0]) } : undefined,
      };
    }
    const refs = gaps.map((gap) => ({ label: gap.segment, href: segmentHash(gap.segment) }));
    const words = segmentGapWords[reason];
    return words ? { lead: '运输段 ', refs, rest: ` ${words}` } : { lead: `${reason} `, refs, rest: '' };
  });
}

/** 同一几句写成一行字（技术详情与检索用）。 */
export function dispositionText(record: Pick<DirectOperatingDispositionRecord, 'reason' | 'segments'>): string {
  return dispositionClauses(record)
    .map((clause) => `${clause.lead}${clause.refs.map((ref) => ref.label).join('、')}${clause.rest}`)
    .join('；');
}

export function dispositionReasonText(reason: string | undefined): string {
  if (!reason) return '不出毛利';
  return dispositionReasonWords[reason] ?? reason;
}

const allocationFormWords: Record<string, string> = { BY_WEIGHT: '按重', BY_PIECE: '按件', BY_REVENUE: '按收入' };

/**
 * 分来的那一项怎么来的：「按重 2.5 / 7.5 KG 分自 300.00 CNY（规则 R-FREIGHT/v1）」。来源金额按它自己的币种写；按收入时权重是
 * 最小单位计数，按那个币种写成主单位。
 */
export function allocationText(
  allocation: OperatingComponentAllocation | undefined,
  names: RefdataNames = currentRefdataNames(),
): string {
  if (!allocation) return '';
  const form = allocationFormWords[allocation.form] ?? allocation.form;
  if (allocation.sourceAmount === undefined || allocation.totalWeight === undefined) {
    return `${form}分来（含别家客户的收入，看得到全部客户才列明细；规则 ${allocation.rule}）`;
  }
  const source = formatMoney(allocation.sourceAmount, allocation.currency, allocation.currency, names);
  const ratio =
    allocation.form === 'BY_REVENUE' && allocation.unit
      ? `${formatMoney(allocation.weight, '', allocation.unit, names)} / ${formatMoney(allocation.totalWeight, allocation.unit, allocation.unit, names)}`
      : `${allocation.weight} / ${allocation.totalWeight}${allocation.unit ? ` ${allocation.unit}` : ''}`;
  return `${form} ${ratio} 分自 ${source}（规则 ${allocation.rule}）`;
}

/** 换算过的那一项怎么来的：「SGD 4.60 × 5.35（IDP-FX-SGD-CNY v2）」。原币按它自己的小数位写。 */
export function conversionText(
  conversion: OperatingComponentConversion | undefined,
  names: RefdataNames = currentRefdataNames(),
): string {
  if (!conversion) return '';
  const original = formatMoney(conversion.originalAmount, '', conversion.originalCurrency, names);
  return `${conversion.originalCurrency} ${original} × ${conversion.rate}（${conversion.series} ${conversion.seriesVersion}）`;
}

/**
 * 经营结果的检索条件：检索词认到包裹的按这几件筛（按包裹一维，答不出的那一份也照样收窄）；认不到、读口没答或认到的超过一次能筛的
 * 件数，退回按包裹标识、账期与版本的字面检索。
 */
export function operatingSearchConditions(search: ParcelSearch): { q?: string; filters?: Record<string, string[]> } {
  if (search.term === '') return {};
  if (search.parcels && search.parcels.length <= parcelSearchLimit) return { filters: { scope: search.parcels } };
  return { q: search.term };
}

/** 检索认到包裹时摘要前那一句；没检索或按字面检索时为 null。 */
export function operatingSearchNote(search: ParcelSearch): string | null {
  if (search.term === '' || !search.parcels) return null;
  if (search.parcels.length > parcelSearchLimit) {
    return `「${search.term}」认到 ${search.parcels.length} 件包裹，超过一次能筛的 ${parcelSearchLimit} 件，改按包裹号字面检索`;
  }
  return `「${search.term}」认到 ${search.parcels.length} 件包裹`;
}

/** 组成项上一个能点开的去处：段打开那一段，报关批次打开报关批次一览。 */
export interface ComponentPlace {
  lead: string;
  label: string;
  href: string;
}

/** 组成项认它用的几格：供应商（交名称，读不到交编码）、费用项目（中文名，认不出种类的照码）、计的段或报关批次。缺的格不出现。 */
export interface ComponentFacts {
  supplier?: string;
  feeItem?: string;
  place?: ComponentPlace;
}

export function componentFacts(
  component: Pick<OperatingComponentRecord, 'supplier' | 'feeItem' | 'segment' | 'declaration'>,
  partyName: (party: string) => string | undefined,
): ComponentFacts {
  const facts: ComponentFacts = {};
  if (component.supplier) facts.supplier = partyName(component.supplier) ?? component.supplier;
  if (component.feeItem) facts.feeItem = feeItemLabel(component.feeItem);
  if (component.segment) facts.place = { lead: '运输段', label: component.segment, href: segmentHash(component.segment) };
  else if (component.declaration) facts.place = { lead: '报关批次', label: component.declaration, href: customsUnitsHash };
  return facts;
}
