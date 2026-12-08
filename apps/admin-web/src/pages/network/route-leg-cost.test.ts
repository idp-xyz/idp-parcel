import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import type { PlannedLegRecord } from './api';
import { legCostText, routeCostTotalText } from './route-leg-cost';

function leg(overrides: Partial<PlannedLegRecord> = {}): PlannedLegRecord {
  return {
    reference: 'RPV-1#1',
    kind: 'BETWEEN_NODES',
    from: 'SYN-NODE-A',
    to: 'SYN-NODE-B',
    responsible: 'SYN-CONN-A-B@1',
    earliest: '2026-12-08T11:43:17Z',
    latest: '2026-12-08T23:43:17Z',
    windowBasis: 'CONNECTION/SYN-CONN-A-B@1',
    ...overrides,
  };
}

const costed = (amount: string, plan = 'SYN-PLAN-BUY-01/v1', currency = 'CNY') =>
  leg({ costPlan: plan, costAmount: amount, costCurrency: currency, costFactsBasis: 'DECLARATION', costEvaluation: 'EST-1' });

// Covers: 一段的成本一句话说出按哪张卡、多少钱；金额至少两位小数，全精度的多出位不截掉；内部段带政策；没有出处的段答 null。
test('一段的成本说出价卡与金额，没有出处的段没有这一句', () => {
  equal(legCostText(costed('4.5')), 'SYN-PLAN-BUY-01/v1 · 4.50 CNY');
  equal(legCostText(costed('27.285')), 'SYN-PLAN-BUY-01/v1 · 27.285 CNY');
  equal(legCostText(costed('18')), 'SYN-PLAN-BUY-01/v1 · 18.00 CNY');
  equal(legCostText({ ...costed('3.2', 'SYN-PLAN-INTERNAL/v1'), costPolicy: 'SYN-POLICY-1@1' }), 'SYN-PLAN-INTERNAL/v1（内部政策 SYN-POLICY-1@1） · 3.20 CNY');
  equal(legCostText(leg()), null);
});

// Covers: 合计按各段全精度精确相加（不走浮点），同币种才合；一段成本都没有、或币种不齐时不给合计，不编一个数。
test('合计按全精度精确相加，币种不齐或没有成本时不给', () => {
  equal(routeCostTotalText([costed('4.5'), costed('27'), costed('27.285')]), '58.785 CNY');
  equal(routeCostTotalText([costed('0.1'), costed('0.2')]), '0.30 CNY');
  equal(routeCostTotalText([costed('4.5'), leg({ kind: 'DELIVERY' })]), '4.50 CNY');
  equal(routeCostTotalText([costed('4.5'), costed('3', 'SYN-PLAN-SG/v1', 'SGD')]), null);
  equal(routeCostTotalText([leg()]), null);
  equal(routeCostTotalText(undefined), null);
});
