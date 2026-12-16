import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { PriceCardRecord } from '../pricing/api';
import type { CommercialPolicyListResponseBody } from './api';
import {
  contractVersionKey,
  controlPolicyTexts,
  declaredControls,
  describedOptions,
  rulePackageTexts,
  sellPriceScopeOptions,
} from './contract-candidates';
import { emptyNameDirectory } from './ref-links';

function policy(objectId: string, status: string, startsAt: string, controls: { control: string; onFailure: string; order: number }[]) {
  return { objectId, status, effectiveStartsAt: startsAt, content: { controls } };
}

// Covers: 控制策略没有名称，选单与列表拿它的正文说：做哪几项、不通过怎么办；几版里说在用的那一版。
test('控制策略说它做什么，几版里说在用的那一版', () => {
  const texts = controlPolicyTexts({
    kind: 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY',
    policies: [
      policy('SYN-CTRL-1', 'PUBLISHED', '2027-01-01T00:00:00Z', [{ control: 'CREDIT_CHECK', onFailure: 'REJECT', order: 1 }]),
      policy('SYN-CTRL-1', 'EFFECTIVE', '2026-01-01T00:00:00Z', [{ control: 'PREPAID_FREEZE', onFailure: 'REJECT', order: 1 }]),
      policy('SYN-CTRL-2', 'EFFECTIVE', '2026-01-01T00:00:00Z', [
        { control: 'CREDIT_CHECK', onFailure: 'AUTHORIZED_DISPOSITION', order: 2 },
        { control: 'PREPAID_FREEZE', onFailure: 'REJECT', order: 1 },
      ]),
      { objectId: 'SYN-CTRL-3', status: 'PUBLISHED', effectiveStartsAt: '2026-01-01T00:00:00Z' },
    ],
  } as unknown as CommercialPolicyListResponseBody);
  equal(texts.get('SYN-CTRL-1'), '预付冻结，不通过就拒绝');
  equal(texts.get('SYN-CTRL-2'), '预付冻结，不通过就拒绝；信用校验，不通过就进入授权处置');
  equal(texts.get('SYN-CTRL-3'), '还没登控制内容');
  deepEqual(describedOptions(texts)[0], { value: 'SYN-CTRL-1', label: '预付冻结，不通过就拒绝 · SYN-CTRL-1' });
  equal(controlPolicyTexts(undefined).size, 0);
});

test('规则包说它给哪个产品、哪份合同', () => {
  const texts = rulePackageTexts(
    {
      kind: 'ACCEPTANCE_RULE_PACKAGE',
      policies: [
        { objectId: 'SYN-RP-1', serviceProduct: 'SYN-P-1', contract: '', effectiveStartsAt: '2026-01-01T00:00:00Z' },
        { objectId: 'SYN-RP-2', serviceProduct: 'SYN-P-2', contract: 'SYN-C-1', effectiveStartsAt: '2026-01-01T00:00:00Z' },
      ],
    } as unknown as CommercialPolicyListResponseBody,
    { ...emptyNameDirectory, serviceProducts: new Map([['SYN-P-1', '合成快递']]) },
  );
  equal(texts.get('SYN-RP-1'), '合成快递，各合同通用');
  equal(texts.get('SYN-RP-2'), 'SYN-P-2，只给合同 SYN-C-1');
});

test('计价范围的候选只收向客户收费的卖价卡，一个范围一项，退役的不算', () => {
  const card = (scope: string, planId: string, over: Partial<PriceCardRecord> = {}) =>
    ({ scope, planId, direction: 'SELL', purpose: 'CUSTOMER_CHARGE', ...over }) as PriceCardRecord;
  const cards = [
    card('SYN-SELL-B', 'P1'),
    card('SYN-SELL-B', 'P1'),
    card('SYN-SELL-B', 'P2'),
    card('SYN-SELL-A', 'P3'),
    card('SYN-BUY', 'P4', { direction: 'BUY' }),
    card('SYN-INTERNAL', 'P5', { purpose: 'INTERNAL_COST' }),
    card('SYN-OLD', 'P6', { retiredAt: '2026-01-01T00:00:00Z' }),
  ];
  deepEqual(sellPriceScopeOptions(cards, { ...emptyNameDirectory, scopes: new Map([['SYN-SELL-A', '合成小包']]) }), [
    { value: 'SYN-SELL-A', label: '合成小包（SYN-SELL-A），下面有 1 个价格方案' },
    { value: 'SYN-SELL-B', label: '下面有 2 个价格方案' },
  ]);
});

test('合同级声明按合同版本对上，别的册交来时是空的', () => {
  const controls = declaredControls({
    kind: 'PRE_ACCEPTANCE_CONTROL',
    policies: [{ contractObjectId: 'SYN-C-1', contractVersion: 'v2', requirement: 'NOT_APPLICABLE', notApplicableBasis: 'SYN-CLAUSE' }],
  } as unknown as CommercialPolicyListResponseBody);
  equal(controls.get(contractVersionKey('SYN-C-1', 'v2'))?.notApplicableBasis, 'SYN-CLAUSE');
  equal(controls.get(contractVersionKey('SYN-C-1', 'v1')), undefined);
  equal(declaredControls({ kind: 'CREDIT_POLICY', policies: [] } as unknown as CommercialPolicyListResponseBody).size, 0);
});
