import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { clashOf, clashText, closureActionFor, closureAnswerNote } from './price-card-closure';
import type { PriceCardRecord } from './api';

const now = new Date('2026-06-01T00:00:00Z');

function record(over: Partial<PriceCardRecord>): PriceCardRecord {
  return {
    planId: 'IDP-PLAN-A',
    planVersion: 'v1',
    direction: 'SELL',
    purpose: 'SALE',
    scope: 'IDP-SCOPE-PARCEL',
    rateTableId: 'IDP-PLAN-A',
    rateTableVersion: 'v1',
    effectiveFrom: '2026-01-01T00:00:00Z',
    canonicalization: 'x',
    contentDigest: 'x',
    sourceFileName: 'x',
    sourceFileSha256: 'x',
    authorizationId: 'x',
    authorizationVersion: 'v1',
    publicationApprover: 'x',
    registeredAt: '2026-01-01T00:00:00Z',
    ...over,
  };
}

test('没有后继就不露入口', () => {
  equal(closureActionFor(record({}), [], now), null);
});

test('后继还没开始也能先定下旧版用到哪天；已经结束的后继不算', () => {
  const old = record({});
  const later = record({ planVersion: 'v2', effectiveFrom: '2026-09-01T00:00:00Z' });
  equal(closureActionFor(old, [old, later], now)?.kind, 'cut');
  equal(closureActionFor(old, [old, record({ planVersion: 'v2', effectiveFrom: '2026-03-01T00:00:00Z', effectiveTo: '2026-04-01T00:00:00Z' })], now), null);
});

test('接它的那一版比它早到期，截止也不露', () => {
  const old = record({});
  equal(closureActionFor(old, [old, record({ planVersion: 'v2', effectiveFrom: '2026-05-01T00:00:00Z', effectiveTo: '2026-07-01T00:00:00Z' })], now), null);
});

test('后继起点落在旧版选用区间之内露截止', () => {
  const old = record({});
  const successor = record({ planVersion: 'v2', effectiveFrom: '2026-03-01T00:00:00Z' });
  const action = closureActionFor(old, [old, successor], now);
  equal(action?.kind, 'cut');
  equal(action?.successor.planVersion, 'v2');
});

test('后继起点落在旧版选用区间之外不露截止，也不够退役', () => {
  const old = record({ effectiveTo: '2026-04-01T00:00:00Z' });
  const successor = record({ planVersion: 'v2', effectiveFrom: '2026-05-01T00:00:00Z' });
  equal(closureActionFor(old, [old, successor], now), null);
});

test('后继起点不晚于旧版且盖到尽头露退役', () => {
  const old = record({});
  const successor = record({ planVersion: 'v2', effectiveFrom: '2026-01-01T00:00:00Z' });
  const action = closureActionFor(old, [old, successor], now);
  equal(action?.kind, 'retire');
});

test('退役的后继没盖到旧版尽头就不露：留了缺口', () => {
  const old = record({ effectiveTo: '2026-12-01T00:00:00Z' });
  const successor = record({ planVersion: 'v2', effectiveFrom: '2026-01-01T00:00:00Z', effectiveTo: '2026-06-01T00:00:00Z' });
  equal(closureActionFor(old, [old, successor], now), null);
});

test('旧版已退役或被截止过就不露', () => {
  const retired = record({ retiredAt: '2026-05-01T00:00:00Z' });
  const successor = record({ planVersion: 'v2', effectiveFrom: '2026-03-01T00:00:00Z' });
  equal(closureActionFor(retired, [retired, successor], now), null);
  const cut = record({ selectionEndsAt: '2026-05-01T00:00:00Z' });
  equal(closureActionFor(cut, [cut, successor], now), null);
});

test('范围、方向或目的不同的版本不算后继', () => {
  const old = record({});
  const otherScope = record({ planVersion: 'v2', scope: 'IDP-SCOPE-OTHER', effectiveFrom: '2026-03-01T00:00:00Z' });
  const otherDirection = record({ planVersion: 'v2', direction: 'BUY', effectiveFrom: '2026-03-01T00:00:00Z' });
  equal(closureActionFor(old, [old, otherScope], now), null);
  equal(closureActionFor(old, [old, otherDirection], now), null);
});

test('旧版截止过之后入口不再露：后继起点恰是截止点，区间判据不成立', () => {
  // 重放是领域的安全网（同一后继同一依据再落一遍答重放、一行不写），不是页面上的路径：截止落下后按钮自然消失。
  const old = record({ selectionEndsAt: '2026-08-01T00:00:00Z' });
  const successor = record({ planVersion: 'v2', effectiveFrom: '2026-08-01T00:00:00Z' });
  equal(closureActionFor(old, [old, successor], now), null);
});

test('办完说清用到哪一刻、之后按哪一版；没办成说中文原因，没收录的原样带出', () => {
  equal(closureAnswerNote('cut', 'v1', { outcome: 'REGISTERED', selectionEndsAt: '2026-03-01T00:00:00Z', successorVersion: 'v2' }), '办好了：v1 用到 2026-03-01 00:00:00 UTC，之后按 v2 算。');
  equal(closureAnswerNote('retire', 'v1', { outcome: 'ALREADY_REGISTERED', retiredAt: '2026-06-01T00:00:00Z', successorVersion: 'v2' }).startsWith('之前已经办过了：v1 用到'), true);
  equal(closureAnswerNote('cut', 'v1', { outcome: 'NOT_ACCEPTED', cause: "parcel pricing: the successor does not reach the end of the predecessor's selection: successor v2 selects" }), '没有办成：新版比旧版早到期，后面那段日子没有价卡管；先出一版到期更晚的。');
  equal(closureAnswerNote('cut', 'v1', { outcome: 'NOT_ACCEPTED', cause: 'something new' }), '没有办成：something new。');
});

test('两版撞上时谁让给谁', () => {
  const old = record({});
  const next = record({ planVersion: 'v2', effectiveFrom: '2026-03-01T00:00:00Z', registeredAt: '2026-02-20T00:00:00Z' });
  const pair = (versions: PriceCardRecord[]) => {
    const clash = clashOf(versions, now);
    return clash && [clash.row.planVersion, clash.successor.planVersion, clash.action?.kind ?? ''].join(' ');
  };
  equal(pair([next, old]), 'v1 v2 cut');
  equal(pair([record({ retiredAt: '2026-05-01T00:00:00Z' }), next]), undefined);
  // 后登的往前补：先登的整版停用。
  equal(pair([record({ effectiveFrom: '2026-02-01T00:00:00Z' }), record({ planVersion: 'v2', registeredAt: '2026-05-01T00:00:00Z' })]), 'v1 v2 retire');
  // 明年的早就登好了，今年中途又改一次：今年这一版用到明年那一版开始，不是反过来。
  equal(pair([record({ planVersion: 'v2', effectiveFrom: '2027-01-01T00:00:00Z' }), record({ planVersion: 'v3', effectiveFrom: '2026-06-01T00:00:00Z', registeredAt: '2026-05-31T00:00:00Z' })]), 'v3 v2 cut');
  // 让过位的不再撞。
  equal(pair([record({ selectionEndsAt: '2026-03-01T00:00:00Z' }), next]), undefined);
});

// Covers: 两版管的产品分得开就不催谁让位；让不了位的说清怎么办，还没到那天的说从哪天起。
test('撞不撞看管的产品，撞上了说得清怎么办', () => {
  const next = (over: Partial<PriceCardRecord>) => record({ planVersion: 'v2', effectiveFrom: '2026-03-01T00:00:00Z', registeredAt: '2026-02-20T00:00:00Z', ...over });
  equal(clashOf([record({}), next({ serviceProducts: ['SYN-PRD-1'] })], now), undefined);
  equal(clashOf([record({ serviceProducts: ['SYN-PRD-2'] }), next({ serviceProducts: ['SYN-PRD-1'] })], now), undefined);
  equal(clashOf([record({ serviceProducts: ['SYN-PRD-1', 'SYN-PRD-2'] }), next({ serviceProducts: ['SYN-PRD-1'] })], now)?.row.planVersion, 'v1');
  equal(clashText(clashOf([record({}), next({})], now)!, now), 'v1 和 v2 都在用，算价时选不出一版。');
  equal(clashText(clashOf([record({}), next({ effectiveFrom: '2026-09-01T00:00:00Z' })], now)!, now), 'v2 从 2026-09-01 起用，那天起和 v1 撞上，算价时选不出一版。');
  equal(clashText(clashOf([record({}), next({ effectiveTo: '2026-07-01T00:00:00Z' })], now)!, now).includes('v2 比 v1 早到期，接不住它'), true);
});
