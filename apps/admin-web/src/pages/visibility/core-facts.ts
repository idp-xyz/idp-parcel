// 没归类就看不出货走到哪儿了的那几样动态：「追踪规则」拿它催，上线向导拿它查，两处要是同一份。零依赖：向导由工作台引着，不能经这里把
// 追踪这边的页面带进入口块。
export interface CoreFact {
  source: string;
  factKind: string;
  label: string;
}
export const coreFacts: readonly CoreFact[] = [
  { source: 'NODE_OPERATIONS', factKind: 'node-intake', label: '网点收到货' },
  { source: 'TRANSPORT_FULFILLMENT', factKind: 'movement-departure', label: '运输出发' },
  { source: 'TRANSPORT_FULFILLMENT', factKind: 'movement-arrival', label: '运输到达' },
  { source: 'TRANSPORT_FULFILLMENT', factKind: 'effective-delivery', label: '签收' },
  { source: 'TRANSPORT_FULFILLMENT', factKind: 'exception-journey-return', label: '退运' },
];
/** 有要立清关单的时候再加这一样。 */
export const customsReleaseFact: CoreFact = { source: 'CUSTOMS_COMPLIANCE', factKind: 'external-result-release-full', label: '海关全部放行' };
