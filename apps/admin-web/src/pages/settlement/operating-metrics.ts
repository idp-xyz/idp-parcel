import type { DirectOperatingDispositionRecord, OperatingResultListResponseBody, OperatingResultRecord } from './api';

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
  CURRENCY_MIXED: '客户费用与各段成本币种不同，不换算',
  CURRENCY_CHANGED: '这一对换了币种，下一次计算按新币种重出',
};

export function dispositionReasonText(reason: string | undefined): string {
  if (!reason) return '不出毛利';
  return dispositionReasonWords[reason] ?? reason;
}
