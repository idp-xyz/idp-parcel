import { equal } from 'node:assert/strict';
import { test } from 'node:test';

import type { SupplierExpectedCostRecord } from './api';
import { expectedCostOptionLabel } from './expected-cost-picker';
import { setCurrentFeeItemNames } from './fee-item-names';

// 费用项目按目录上的名称显示；这里替目录给一个名称。
setCurrentFeeItemNames(new Map([['SYN-FEE-ITEM-FREIGHT-01', '运费']]));

const cost: SupplierExpectedCostRecord = {
  version: 'SYN-COST-01',
  occurrence: 'SYN-OCC-01',
  occurrenceReason: 'ACTUAL_FULFILLMENT',
  occurrenceVersion: 'V1',
  occurredAt: '2026-11-20T02:00:00Z',
  feeItem: 'SYN-FEE-ITEM-FREIGHT-01',
  purchaseRuleVersion: 'SYN-RULE-01',
  agreement: 'SYN-AGR-01',
  supplier: 'SYN-SUPPLIER-01',
  evaluation: 'SYN-BUY-01',
  originalCurrency: 'SYN-CUR',
  originalAmount: '2000',
  settlementCurrency: 'SYN-CUR',
  settlementAmount: '2000',
  recordedAt: '2026-11-20T02:00:00Z',
  occurrenceScope: 'SYN-SEG-LH',
  occurrenceBasis: 'FULFILLMENT-SEGMENT/SYN-SEG-LH',
  occurrenceMembers: ['SYN-PARCEL-01', 'SYN-PARCEL-02'],
};
const names = (id: string) => (id === 'SYN-SUPPLIER-01' ? '合成干线承运' : id);

test('预期成本下拉每一项摆包裹、段、供应商、费用项目与金额，不再只摆内部标识', () => {
  const label = expectedCostOptionLabel(cost, names);
  equal(label.startsWith('SYN-PARCEL-01 等 2 件 · 段 SYN-SEG-LH · 合成干线承运 · 运费 · '), true, label);
  equal(label.includes('SYN-COST-01') || label.includes('SYN-AGR-01'), false, label);
});

test('读不到发生项、没记供应商、不是运输段的，各格如实说，不拿协议引用充数', () => {
  const bare = { ...cost, occurrenceScope: undefined, occurrenceBasis: undefined, occurrenceMembers: undefined, supplier: undefined };
  equal(expectedCostOptionLabel(bare, names).startsWith('包裹未读到 · 段未读到 · 供应商未记 · 运费 · '), true);
  const attempt = { ...cost, occurrenceBasis: 'FAILED-PICKUP/SYN-ATTEMPT-01', occurrenceScope: 'SYN-ATTEMPT-01', occurrenceMembers: ['SYN-PARCEL-03'] };
  equal(expectedCostOptionLabel(attempt, names).startsWith('SYN-PARCEL-03 · 范围 SYN-ATTEMPT-01 · '), true);
});

test('人工登记的没有发生项：段那一格说是哪一种、指着哪个报关批次，包裹取它登记的；不落在包裹上的如实说', () => {
  const adjustment = { ...cost, version: 'ADJ/SYN-CADJ-01', occurrenceReason: 'SURCHARGE', occurrenceScope: undefined, occurrenceBasis: undefined, occurrenceMembers: ['SYN-PARCEL-04'] };
  equal(expectedCostOptionLabel(adjustment, names).startsWith('SYN-PARCEL-04 · 人工登记（承运商附加费） · 合成干线承运 · '), true);
  const customs = { ...adjustment, occurrenceReason: 'CUSTOMS_FEE', occurrenceScope: 'SYN-DU-1', occurrenceMembers: ['SYN-P1', 'SYN-P2'] };
  equal(expectedCostOptionLabel(customs, names).startsWith('SYN-P1 等 2 件 · 人工登记（报关费） 报关批次 SYN-DU-1 · '), true);
  const monthly = { ...adjustment, occurrenceReason: 'SERVICE_FEE', occurrenceMembers: [] };
  equal(expectedCostOptionLabel(monthly, names).startsWith('不分到包裹 · 人工登记（服务费） · '), true);
});

test('照协议算出来的报关费摆它的报关批次，不说成运输段', () => {
  const customs = { ...cost, occurrenceReason: 'CUSTOMS_CLEARANCE', occurrenceScope: 'SYN-DU-1', occurrenceBasis: 'SYN-RESULT-1' };
  equal(expectedCostOptionLabel(customs, names).startsWith('SYN-PARCEL-01 等 2 件 · 报关批次 SYN-DU-1 · 合成干线承运 · '), true);
});
