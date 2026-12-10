import type {
  DirectOperatingDispositionRecord,
  DirectOperatingRederiveRecord,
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
};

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
