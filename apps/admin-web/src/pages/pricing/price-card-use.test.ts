import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { PriceCardRecord } from './api';
import type { SupplierAgreementRecord } from '../party/api';
import { priceCardUnusedNote, priceCardUseLine } from './price-card-use';

function card(extra: Partial<PriceCardRecord> = {}): PriceCardRecord {
  return {
    planId: 'SYN-PLAN-A',
    planVersion: 'v2',
    direction: 'BUY',
    purpose: 'SUPPLIER_COST',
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

const agreement = (objectId: string, version: string): SupplierAgreementRecord => ({
  objectId,
  version,
  scope: 'SYN-SCOPE-01',
  status: 'EFFECTIVE',
  effectiveStartsAt: '2026-01-01T00:00:00Z',
  publishedAt: '2026-01-01T00:00:00Z',
  contentRegistered: true,
});

const now = new Date('2026-06-01T00:00:00Z');

test('列表只给在用协议都读到了、又没有一份约定它的成本价卡标「没有供应商协议用它」', () => {
  equal(priceCardUnusedNote(card(), new Set(['SYN-PLAN-B']), now), '没有供应商协议用它');
  equal(priceCardUnusedNote(card(), new Set(['SYN-PLAN-A']), now), null);
  equal(priceCardUnusedNote(card({ direction: 'SELL' }), new Set(), now), null, '售价卡不归协议管');
  equal(priceCardUnusedNote(card(), null, now), null, '协议没读全时不下断言');
  equal(priceCardUnusedNote(card(), undefined, now), null, '还在读');
  equal(priceCardUnusedNote(card({ effectiveTo: '2026-03-01T00:00:00Z' }), new Set(), now), null, '过了适用期的不标');
});

test('详情写出哪几份协议怎么约定了它；没有时提醒不会按它算成本，读不全或没读到时不下断言', () => {
  deepEqual(
    priceCardUseLine({
      uses: [
        { agreement: agreement('SYN-SA-1', 'v3'), reference: 'SYN-PLAN-A' },
        { agreement: agreement('SYN-SA-2', 'v1'), reference: 'SYN-PLAN-A@v1' },
      ],
      truncated: false,
    }),
    { warn: false, text: '供应商协议 SYN-SA-1 v3（随价卡调价）、SYN-SA-2 v1（锁定 v1）约定了它。' },
  );
  deepEqual(priceCardUseLine({ uses: [], truncated: false }), {
    warn: true,
    text: '没有在用的供应商协议约定这张价卡，不会按它算成本。要用它，给供应商协议发新版把它加进去；不用就不必处理。',
  });
  equal(priceCardUseLine({ uses: [], truncated: true }).warn, false);
  equal(priceCardUseLine('unread').warn, false);
  equal(priceCardUseLine(null).warn, false);
});
