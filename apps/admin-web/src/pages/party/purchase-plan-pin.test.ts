import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { PriceCardRecord } from '../pricing/api';
import type { SupplierAgreementRecord } from './api';
import {
  agreementsPinning,
  agreementsUsingPlan,
  closedPriceCardVersions,
  pinnedVersionOf,
  planUsersOf,
  plansInUseOf,
  purchasePlanNote,
  purchasePlanOptionsOf,
  purchasePlanParts,
  purchasePlanPinText,
} from './purchase-plan-pin';

function card(planId: string, planVersion: string, extra: Partial<PriceCardRecord> = {}): PriceCardRecord {
  return {
    planId,
    planVersion,
    direction: 'BUY',
    purpose: 'COST',
    scope: 'SYN-SCOPE-01',
    rateTableId: 'SYN-RT',
    rateTableVersion: 'v1',
    effectiveFrom: '2026-01-01T00:00:00Z',
    canonicalization: 'c',
    contentDigest: 'd',
    sourceFileName: 'f.xlsx',
    sourceFileSha256: 's',
    authorizationId: 'SYN-AUTH',
    authorizationVersion: 'v1',
    publicationApprover: 'SYN-APPROVER',
    registeredAt: '2026-01-01T00:00:00Z',
    ...extra,
  };
}

function agreement(objectId: string, status: string, purchasePlan: string, additional?: string[]): SupplierAgreementRecord {
  return {
    objectId,
    version: 'v1',
    scope: 'SYN-SCOPE-01',
    status,
    effectiveStartsAt: '2026-01-01T00:00:00Z',
    publishedAt: '2026-01-01T00:00:00Z',
    contentRegistered: true,
    purchasePlan,
    ...(additional ? { additionalPurchasePlans: additional } : {}),
  };
}

const at = new Date('2026-06-01T00:00:00Z');

test('选单每个方案先给随价卡调价（只写方案标识），锁定的各版跟在后面', () => {
  const options = purchasePlanOptionsOf([card('SYN-PLAN-A', 'v1'), card('SYN-PLAN-A', 'v2'), card('SYN-PLAN-B', 'v1')], { scope: '', now: at });
  deepEqual(
    options.map((option) => option.value),
    ['SYN-PLAN-A', 'SYN-PLAN-A@v1', 'SYN-PLAN-A@v2', 'SYN-PLAN-B', 'SYN-PLAN-B@v1'],
  );
  equal(options[0].label, 'SYN-PLAN-A · 随价卡调价，现在用 v1、v2');
  equal(options[1].label, 'SYN-PLAN-A@v1 · 锁定这一版（锁价合同）');
});

test('选单只列成本价卡、只列与协议同一个范围的；收了尾的版本不给锁定项', () => {
  const cards = [
    card('SYN-PLAN-A', 'v1', { selectionEndsAt: '2026-05-01T00:00:00Z' }),
    card('SYN-PLAN-A', 'v2'),
    card('SYN-PLAN-B', 'v1', { scope: 'SYN-SCOPE-02' }),
    card('SYN-PLAN-C', 'v1', { direction: 'SELL' }),
    card('SYN-PLAN-D', 'v1', { retiredAt: '2026-05-01T00:00:00Z' }),
  ];
  const options = purchasePlanOptionsOf(cards, { scope: 'SYN-SCOPE-01', now: at });
  deepEqual(options, [
    { value: 'SYN-PLAN-A', label: 'SYN-PLAN-A · 随价卡调价，现在用 v2' },
    { value: 'SYN-PLAN-A@v2', label: 'SYN-PLAN-A@v2 · 锁定这一版（锁价合同）' },
    { value: 'SYN-PLAN-D', label: 'SYN-PLAN-D · 随价卡调价，现在没有在用的版本' },
  ]);
});

test('选好的价格表下面说清成本怎么算，或者为什么算不出来', () => {
  const cards = [
    card('SYN-PLAN-A', 'v1', { selectionEndsAt: '2026-05-01T00:00:00Z' }),
    card('SYN-PLAN-A', 'v2'),
    card('SYN-PLAN-C', 'v1', { direction: 'SELL' }),
  ];
  const noteOf = (reference: string, scope = 'SYN-SCOPE-01', complete = true) =>
    purchasePlanNote(reference, cards, { scope, now: at, complete, scopeName: (id) => `叫法 ${id}` });
  equal(noteOf(''), null);
  equal(noteOf('SYN-PLAN-A')?.warn, false);
  equal(noteOf('SYN-PLAN-A@v2')?.warn, false);
  equal(noteOf('SYN-PLAN-A@v1')?.text.startsWith('v1 已经停用'), true);
  equal(noteOf('SYN-PLAN-A@v9')?.warn, true);
  equal(noteOf('SYN-PLAN-C')?.text, '这不是成本价卡，供应商成本按它算不出来。');
  equal(
    noteOf('SYN-PLAN-A', 'SYN-SCOPE-02')?.text,
    '这张价格表在「叫法 SYN-SCOPE-01」，协议在「叫法 SYN-SCOPE-02」。系统按协议的适用范围找价格表，找不到它。',
  );
  // 只读到目录的一页时，找不到不说成没有。
  equal(noteOf('SYN-PLAN-X')?.warn, true);
  equal(noteOf('SYN-PLAN-X', 'SYN-SCOPE-01', false), null);
  equal(noteOf('SYN-PLAN-A@v9', 'SYN-SCOPE-01', false), null);
});

// 价卡上没有供应商：给报关行选了船公司的价格表，除了这里没有别处看得出来。
test('价格表标出此刻谁在用：自己在用的排前面，选了别家的提醒核对', () => {
  const users = planUsersOf([
    { ...agreement('SYN-SA-1', 'EFFECTIVE', 'SYN-PLAN-A@v1', ['SYN-PLAN-B']), supplier: 'SYN-S1' },
    { ...agreement('SYN-SA-2', 'RETIRED', 'SYN-PLAN-D'), supplier: 'SYN-S2' },
    { ...agreement('SYN-SA-3', 'EFFECTIVE', 'SYN-PLAN-C'), supplier: 'SYN-S2' },
  ]);
  deepEqual([...users], [['SYN-PLAN-A', ['SYN-S1']], ['SYN-PLAN-B', ['SYN-S1']], ['SYN-PLAN-C', ['SYN-S2']]]);
  const cards = [card('SYN-PLAN-A', 'v1'), card('SYN-PLAN-C', 'v1'), card('SYN-PLAN-D', 'v1')];
  const context = { scope: '', now: at, supplier: 'SYN-S2', users, supplierName: (id: string) => `叫法 ${id}` };
  deepEqual(
    purchasePlanOptionsOf(cards, context).map((option) => option.label).filter((label) => label.includes('随价卡调价')),
    ['SYN-PLAN-C · 随价卡调价，现在用 v1 · 叫法 SYN-S2在用', 'SYN-PLAN-D · 随价卡调价，现在用 v1', 'SYN-PLAN-A · 随价卡调价，现在用 v1 · 叫法 SYN-S1在用'],
  );
  const noteOf = (reference: string) => purchasePlanNote(reference, cards, { ...context, complete: true, scopeName: (id) => id });
  deepEqual(noteOf('SYN-PLAN-A'), { warn: true, text: '这张价格表用在「叫法 SYN-S1」的协议上，请核对是不是选错了。' });
  equal(noteOf('SYN-PLAN-C')?.warn, false);
  equal(noteOf('SYN-PLAN-D')?.warn, false);
});

test('列表上一张价格表拆成两行说：哪一张，怎么跟价', () => {
  deepEqual(purchasePlanParts('SYN-PLAN-A', new Set()), { planId: 'SYN-PLAN-A', pin: '随价卡调价', closed: false });
  deepEqual(purchasePlanParts('SYN-PLAN-A@v2', new Set(['SYN-PLAN-A@v1'])), { planId: 'SYN-PLAN-A', pin: '锁定 v2', closed: false });
  equal(purchasePlanParts('SYN-PLAN-A@v1', new Set(['SYN-PLAN-A@v1'])).closed, true);
});

test('引用串的写法：只写方案标识不锁版本，方案@版本锁那一版', () => {
  equal(pinnedVersionOf('SYN-PLAN-A'), null);
  deepEqual(pinnedVersionOf('SYN-PLAN-A@v2'), { planId: 'SYN-PLAN-A', version: 'v2' });
  equal(purchasePlanPinText('SYN-PLAN-A'), 'SYN-PLAN-A（随价卡调价）');
  equal(purchasePlanPinText('SYN-PLAN-A@v1'), 'SYN-PLAN-A@v1（锁定 v1）');
  equal(purchasePlanPinText('SYN-PLAN-A@v1', new Set(['SYN-PLAN-A@v1'])), 'SYN-PLAN-A@v1（锁定 v1 · 这一版已收尾）');
});

test('已收尾的版本只认截止点或退役时刻已过的那几版', () => {
  const now = new Date('2026-06-01T00:00:00Z');
  const closed = closedPriceCardVersions(
    [
      card('SYN-PLAN-A', 'v1', { selectionEndsAt: '2026-05-01T00:00:00Z', successorVersion: 'v2' }),
      card('SYN-PLAN-A', 'v2'),
      card('SYN-PLAN-B', 'v1', { retiredAt: '2026-05-15T00:00:00Z' }),
      card('SYN-PLAN-C', 'v1', { selectionEndsAt: '2026-07-01T00:00:00Z' }),
    ],
    now,
  );
  deepEqual([...closed].sort(), ['SYN-PLAN-A@v1', 'SYN-PLAN-B@v1']);
});

test('收尾一版价卡前列出在用协议里锁定着这一版的；随价卡调价与不在用的不列', () => {
  const pinning = agreementsPinning('SYN-PLAN-A', 'v1', [
    agreement('SYN-SA-LOCKED', 'EFFECTIVE', 'SYN-PLAN-A@v1'),
    agreement('SYN-SA-EXTRA', 'EFFECTIVE', 'SYN-PLAN-B@v1', ['SYN-PLAN-A@v1']),
    agreement('SYN-SA-FLOATING', 'EFFECTIVE', 'SYN-PLAN-A'),
    agreement('SYN-SA-OTHER-VERSION', 'EFFECTIVE', 'SYN-PLAN-A@v2'),
    agreement('SYN-SA-RETIRED', 'RETIRED', 'SYN-PLAN-A@v1'),
  ]);
  deepEqual(
    pinning.map((row) => row.objectId),
    ['SYN-SA-LOCKED', 'SYN-SA-EXTRA'],
  );
});

test('约定了一个方案的在用协议：主价卡与另约定的都算，锁不锁版本都算；不在用的协议与别的方案不算', () => {
  const agreements = [
    agreement('SYN-SA-FLOATING', 'EFFECTIVE', 'SYN-PLAN-A'),
    agreement('SYN-SA-EXTRA', 'EFFECTIVE', 'SYN-PLAN-B', ['SYN-PLAN-A@v1']),
    agreement('SYN-SA-PREFIX', 'EFFECTIVE', 'SYN-PLAN-AB'),
    agreement('SYN-SA-RETIRED', 'RETIRED', 'SYN-PLAN-A'),
  ];
  deepEqual(
    agreementsUsingPlan('SYN-PLAN-A', agreements).map((use) => `${use.agreement.objectId}:${use.reference}`),
    ['SYN-SA-FLOATING:SYN-PLAN-A', 'SYN-SA-EXTRA:SYN-PLAN-A@v1'],
  );
  deepEqual([...plansInUseOf(agreements)].sort(), ['SYN-PLAN-A', 'SYN-PLAN-AB', 'SYN-PLAN-B']);
});
