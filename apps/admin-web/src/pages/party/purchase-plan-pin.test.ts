import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { PriceCardRecord } from '../pricing/api';
import type { SupplierAgreementRecord } from './api';
import {
  agreementsPinning,
  closedPriceCardVersions,
  pinnedVersionOf,
  purchasePlanOptionsOf,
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

test('选单每个方案先给随价卡调价（只写方案标识），锁定的各版跟在后面', () => {
  const options = purchasePlanOptionsOf([card('SYN-PLAN-A', 'v1'), card('SYN-PLAN-A', 'v2'), card('SYN-PLAN-B', 'v1')]);
  deepEqual(
    options.map((option) => option.value),
    ['SYN-PLAN-A', 'SYN-PLAN-A@v1', 'SYN-PLAN-A@v2', 'SYN-PLAN-B', 'SYN-PLAN-B@v1'],
  );
  equal(options[0].label, 'SYN-PLAN-A · 随价卡调价 · BUY · COST · SYN-SCOPE-01');
  equal(options[1].label, 'SYN-PLAN-A@v1 · 锁定此版本（锁价合同）');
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
