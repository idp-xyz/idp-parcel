import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { closureActionFor, closureAnswerNote } from './price-card-closure';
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

test('后继还没生效就不露：截止与退役都要后继此刻可选', () => {
  const old = record({});
  const later = record({ planVersion: 'v2', effectiveFrom: '2026-09-01T00:00:00Z' });
  equal(closureActionFor(old, [old, later], now), null);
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

test('答案区：已登记报落点，未受理照实说原因', () => {
  const cut = closureAnswerNote('cut', { outcome: 'REGISTERED', selectionEndsAt: '2026-03-01T00:00:00Z', successorVersion: 'v2' });
  equal(cut.includes('已登记'), true);
  equal(cut.includes('旧版此后选到'), true);
  const retire = closureAnswerNote('retire', { outcome: 'ALREADY_REGISTERED', retiredAt: '2026-06-01T00:00:00Z', successorVersion: 'v2' });
  equal(retire.includes('已登记（重放）'), true);
  equal(retire.includes('不再参选'), true);
  const refused = closureAnswerNote('cut', { outcome: 'NOT_ACCEPTED', cause: 'successor v2 starts at 2026-05-01T00:00:00Z' });
  equal(refused.includes('一行没写'), true);
  equal(refused.includes('successor v2 starts at'), true);
});