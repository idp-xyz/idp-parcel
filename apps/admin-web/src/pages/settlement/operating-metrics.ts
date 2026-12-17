import type {
  DirectOperatingDispositionRecord,
  DirectOperatingRederiveRecord,
  DirectOperatingSegmentGap,
  OperatingComponentAllocation,
  OperatingComponentConversion,
  OperatingResultListResponseBody,
  OperatingResultRecord,
} from './api';
import { formatMoney } from './money';
import { currentRefdataNames, type RefdataNames } from '../refdata-names';
import { formatInstant } from '../catalogue-view';

/** 经营结果表的一行：有组成项的快照，或答不出毛利的当前答案。两种不能并成「毛利为空」。 */
export type OperatingMetricsRow =
  | { kind: 'result'; record: OperatingResultRecord }
  | { kind: 'disposition'; record: DirectOperatingDispositionRecord };

export type OperatingMetricsClassification =
  | { kind: 'unconfigured' }
  | { kind: 'listed'; rows: OperatingMetricsRow[] };

// 没登记采用是整页一态。已经采用时，快照与答不出毛利的答案一起成行；两者都没有才是「还没有结果」。
export function classifyOperatingMetrics(body: OperatingResultListResponseBody): OperatingMetricsClassification {
  if (body.outcome === 'OPERATING_BASIS_UNCONFIGURED') {
    return { kind: 'unconfigured' };
  }
  const rows: OperatingMetricsRow[] = [
    ...body.results.map((record) => ({ kind: 'result' as const, record })),
    ...body.dispositions.map((record) => ({ kind: 'disposition' as const, record })),
  ];
  return { kind: 'listed', rows };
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
 * 经营结果签条数那一句。读口只给毛利快照分页、总数也只数快照；答不出毛利的当前答案不分页，每一页都整份带上。所以两种分开
 * 数，翻页条的「共几条」写成「条毛利」，不让「共 0 条」对着三行答不出的。
 */
export function operatingMetricsSummary(rows: readonly OperatingMetricsRow[]): string {
  const results = rows.filter((row) => row.kind === 'result').length;
  const dispositions = rows.length - results;
  const head = `本页 ${results} 条毛利`;
  return dispositions === 0 ? head : `${head} · 另列答不出毛利的 ${dispositions} 件（不分页，每页都列全部）`;
}

/** 经营结果签翻页条上总数数的那一种：只数毛利快照。 */
export const operatingResultTotalNoun = '条毛利';

export function operatingMetricsRowKey(row: OperatingMetricsRow): string {
  if (row.kind === 'result') {
    return [row.record.scope, row.record.period, row.record.basis, row.record.version].join(':');
  }
  return [row.record.scope, row.record.basis, row.record.disposition].join(':');
}

// 答不出毛利的原因译成财务要做的那件事。词由服务端给，这里不另判；认不出的词照原样露出来，不吞成一句空话。
const dispositionReasonWords: Record<string, string> = {
  SERVICE_FORM_UNOBSERVED: '读不到这票的服务产品形态',
  SHARED_COST: '挂在集运单元或班次上，共享成本要分摊之后才出',
  NON_UNIQUE_SUPPLIER: '有一笔供应商金额指到不止这一票，要分摊之后才出',
  NOT_FINAL: '网络服务的包裹还没终局，后面可能还有段，终局之后才出',
  SUPPLIER_COST_UNFORMED: '有一段的预期成本还没形成（采购计费停着或还在算）：去「结算参数 › 待处理」看停在哪一步',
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
  SEGMENT_UNCOMMISSIONED: '走过的段里有一段还没采用运输委托或声明本公司自营，那一段不会有成本',
  SEGMENT_NOT_LEFT: '这一票还在某一段上，离段之后才出',
  SEGMENT_OPEN: '走过的段里有一段，这一票离段时系统不会自己算运费，要关了段才算到齐',
  SEGMENT_COST_UNFORMED: '走过的段里有一段，这一票的运费算不出来（实际履约发生项没形成）',
  SEGMENT_COST_PENDING: '走过的段里有一段，这一票的运费还在算',
  CUSTOMS_HANDLER_UNSTATED: '所在的报关批次已全部放行，还没写由谁报关',
  CUSTOMS_CHARGE_UNRESOLVED: '所在的报关批次已全部放行，报关费算不出来',
};

// 每一种段的缺口说缺什么、去哪里补，说的都是这一票在这一段上的事：别的货还在不在段上、段关没关，只有系统不会自己算运费的那一种才看。
// 采用委托在运输班次页的运输委托一栏，声明本公司自营与关段在运输段页。发生项没形成多半是委托所依的协议那一版没声明收费条件、未生效或已
// 终止，补好协议或给委托换版之后系统会补形成。
const segmentGapWords: Record<string, { what: string; where: string }> = {
  SEGMENT_UNCOMMISSIONED: {
    what: '还没采用运输委托或声明本公司自营',
    where: '去「运输班次 › 运输委托」采用，本公司自己跑的段去「运输段」声明本公司自营',
  },
  SEGMENT_NOT_LEFT: { what: '上这一票还没离段', where: '登记了下一次交接或签收就离段' },
  SEGMENT_OPEN: {
    what: '上系统不会自己算这一票的运费',
    where: '多半是人工终止离段的，有运费先补登，登完或没有运费就去「运输段」关段',
  },
  SEGMENT_COST_UNFORMED: {
    what: '上这一票的运费算不出来（实际履约发生项没形成）',
    where: '去「运输段」看这一段，委托所依的协议那一版要声明收费条件或换版',
  },
  SEGMENT_COST_PENDING: { what: '上这一票的运费还在算', where: '系统算完会自己更新，不用处理' },
};

// 海关全部放行了、报关费还没落定的批次：一批一句，点名批次。
const customsGapWords: Record<string, { what: string; where: string }> = {
  CUSTOMS_HANDLER_UNSTATED: { what: '已放行，还没写由谁报关', where: '去「清关单 › 报关批次」写明' },
  CUSTOMS_CHARGE_UNRESOLVED: {
    what: '已放行，报关费算不出来',
    where: '去「清关单 › 报关批次」看缺什么；也可以照报关行的账单，在「供应商账单与应付 › 人工登记的成本」登一笔',
  },
};

// 预期成本还没形成：停在哪一步（价卡没声明金额取整、没登价卡……）由结算参数「待处理」那一行说，这里只点名是哪一项、计哪一段。
const unformedCostWords = {
  what: '的预期成本还没形成（采购计费停着或还在算）',
  where: '去「结算参数 › 待处理」看停在哪一步，例如价卡没声明金额取整',
};

/** 点名的那一项怎么写：段号；停着的发生项写成「段号（发生项 X）」，没有段的写「发生项 X」。 */
function gapName(gap: DirectOperatingSegmentGap): string {
  if (gap.declaration) return gap.declaration;
  if (!gap.occurrence) return gap.segment;
  return gap.segment ? `${gap.segment}（发生项 ${gap.occurrence}）` : `发生项 ${gap.occurrence}`;
}

/**
 * 答不出毛利那一行写的话。缺的是某几段时按缺的那一样分组点名，每组说去哪里补：「2 段上这一票还没离段（SEG-LH、SEG-SG）：
 * 登记了下一次交接或签收就离段」；预期成本还没形成的点名停着的发生项与它计的段，指去「待处理」；报关费没落定的点名报关批次；别的原因照 dispositionReasonText。
 */
export function dispositionText(record: Pick<DirectOperatingDispositionRecord, 'reason' | 'segments'>): string {
  const segments = record.segments ?? [];
  if (segments.length === 0) return dispositionReasonText(record.reason);
  const groups = new Map<string, string[]>();
  for (const gap of segments) {
    groups.set(gap.reason, [...(groups.get(gap.reason) ?? []), gapName(gap)]);
  }
  return [...groups]
    .map(([reason, refs]) => {
      if (reason === 'SUPPLIER_COST_UNFORMED') return `${refs.join('、')} ${unformedCostWords.what}：${unformedCostWords.where}`;
      const customs = customsGapWords[reason];
      if (customs) return `报关批次 ${refs.join('、')} ${customs.what}：${customs.where}`;
      const words = segmentGapWords[reason];
      const named = `（${refs.join('、')}）`;
      return words ? `${refs.length} 段${words.what}${named}：${words.where}` : `${reason}${named}`;
    })
    .join('；');
}

/** 这一行要不要摆去「结算参数 › 待处理」的链接：答的是预期成本还没形成。 */
export function dispositionPointsToStalls(record: Pick<DirectOperatingDispositionRecord, 'reason' | 'segments'>): boolean {
  return record.reason === 'SUPPLIER_COST_UNFORMED' || (record.segments ?? []).some((gap) => gap.reason === 'SUPPLIER_COST_UNFORMED');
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
