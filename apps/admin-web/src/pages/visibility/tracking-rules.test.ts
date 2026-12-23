// Covers: 「追踪规则」两张看法的行：动态归成哪个状态、异常怎么处理
import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { confidencesOf, confidences, factKey, factOf, factWords, handlingKey, handlingParts, handlingWords, looseOf, mappingEntries, mappingOf, signalRows, statusRows, teamless, teamsOf, triageEntries, triageOf, unsorted, usualPlaces, type Handling } from './tracking-rules';

const intake = factKey({ source: 'NODE_OPERATIONS', kind: 'node-intake' });
const delivered = factKey({ source: 'TRANSPORT_FULFILLMENT', kind: 'effective-delivery' });
const plain = { phrase: '', task: '', customs: false };
const held = mappingOf({ version: 'V1', effectiveFrom: '2026-01-01T00:00:00Z', approvedBy: 'S', entries: [{ source: 'NODE_OPERATIONS', factKind: 'node-intake', milestone: 'PICKED_UP' }, { source: 'TRANSPORT_FULFILLMENT', factKind: 'effective-delivery', milestone: 'DELIVERED' }] });
const facts = (rows: ReturnType<typeof statusRows>) => rows.flatMap((row) => (row.kind === 'fact' ? [`${row.status || '没归类'}/${factWords(row.fact)}`] : []));

test('归类整版折回登记的样子，键拆得开', () => {
  deepEqual(factOf('A:b:c'), { source: 'A', kind: 'b:c' });
  deepEqual(mappingEntries(held), [{ source: 'NODE_OPERATIONS', factKind: 'node-intake', milestone: 'PICKED_UP' }, { source: 'TRANSPORT_FULFILLMENT', factKind: 'effective-delivery', milestone: 'DELIVERED' }]);
});

test('要清关的才催海关放行那一样；该归没归的一组排在最前', () => {
  const without = unsorted(held, false);
  equal(unsorted(held, true).length, without.length + 1);
  equal(without.includes(intake), false);
  const [first] = statusRows(held, new Map(), plain, new Set());
  equal(first.kind === 'status' && first.status === '' && first.open, true);
  equal(looseOf(held).includes(delivered), false);
});

test('册上写过常用四种以外的把握，右栏也摆出来', () => {
  const triage = new Map([[handlingKey('CUSTOMS_HOLD', 'SYN_BROKER_SAID'), { outcome: 'NO_CASE' }]]);
  deepEqual(confidencesOf(triage, 'CUSTOMS_HOLD'), [...confidences, 'SYN_BROKER_SAID']);
  deepEqual(confidencesOf(triage, 'ETA_GAP'), [...confidences]);
});

test('照常见的归：该归的几种都归上，已经归好的不动', () => {
  const own = new Map([[intake, 'ARRIVED']]);
  const after = new Map([...own, ...usualPlaces(own, new Map())]);
  equal(after.get(intake), 'ARRIVED');
  equal(after.get(delivered), 'DELIVERED');
  deepEqual(unsorted(after, true), []);
  deepEqual(usualPlaces(after, new Map()), []);
  // 刚说过不归类的，不替人归回去。
  equal(usualPlaces(own, new Map([[delivered, null]])).some(([fact]) => fact === delivered), false);
});

test('改过的行写着原来归在哪儿；换到别的状态底下，还没登也摆过去', () => {
  const rows = statusRows(held, new Map([[intake, 'IN_TRANSIT']]), plain, new Set());
  const moved = rows.find((row) => row.kind === 'fact' && row.fact === intake);
  deepEqual(moved?.kind === 'fact' && [moved.status, moved.was], ['IN_TRANSIT', 'PICKED_UP']);
});

test('点了待办只留急着归的，刚归好的那一样还在眼前', () => {
  const loose = unsorted(held, false)[0];
  const before = facts(statusRows(held, new Map(), { ...plain, task: 'loose' }, new Set()));
  equal(before.every((text) => text.startsWith('没归类/')), true);
  const after = statusRows(held, new Map([[loose, 'DEPARTED']]), { ...plain, task: 'loose' }, new Set());
  equal(after.some((row) => row.kind === 'fact' && row.fact === loose && row.status === 'DEPARTED'), true);
  equal(after.some((row) => row.kind === 'fact' && row.fact === intake), false);
});

test('搜状态名列出那一组全部，搜动态只列那几样', () => {
  deepEqual(facts(statusRows(held, new Map(), { ...plain, phrase: '已签收' }, new Set())), ['DELIVERED/签收']);
  equal(facts(statusRows(held, new Map(), { ...plain, phrase: 'node-intake' }, new Set())).length, 1);
});

const triage = triageOf({ version: 'V1', effectiveFrom: '2026-01-01T00:00:00Z', approvedBy: 'S', entries: [{ signalKind: 'DELIVERY_FAILED', confidence: 'CARRIER_CONFIRMED', outcome: 'AUTO_ESTABLISH', team: 'SYN-T1' }, { signalKind: 'CUSTOMS_HOLD', confidence: 'CARRIER_CONFIRMED', outcome: 'MANUAL_REVIEW' }] });

test('自动立案的才写团队；别的带着团队也不送', () => {
  const now = new Map<string, Handling>([...triage, [handlingKey('ETA_GAP', 'HEURISTIC'), { outcome: 'NO_CASE', team: 'X' }]]);
  deepEqual(triageEntries(now), [
    { kind: 'DELIVERY_FAILED', confidence: 'CARRIER_CONFIRMED', outcome: 'AUTO_ESTABLISH', team: 'SYN-T1' },
    { kind: 'CUSTOMS_HOLD', confidence: 'CARRIER_CONFIRMED', outcome: 'MANUAL_REVIEW' },
    { kind: 'ETA_GAP', confidence: 'HEURISTIC', outcome: 'NO_CASE' },
  ]);
  deepEqual(handlingParts(handlingKey('A:B', 'C')), ['A:B', 'C']);
  deepEqual(teamsOf(triage), ['SYN-T1']);
});

test('自动立案没写团队的要补；读口没给团队时不说成没写', () => {
  const bare = new Map<string, Handling>([['A:B', { outcome: 'AUTO_ESTABLISH' }]]);
  deepEqual(teamless(bare), ['A:B']);
  equal(handlingWords({ outcome: 'AUTO_ESTABLISH' }), '自动立案，还没写交给谁');
  equal(handlingWords({ outcome: 'AUTO_ESTABLISH' }, false), '自动立案，交给谁没读到');
  equal(handlingWords(undefined), '没定');
});

test('异常几种都摆出来，册上写过的别的叫法也摆', () => {
  const rows = signalRows(new Map([...triage, [handlingKey('SYN-OTHER', confidences[0]), { outcome: 'NO_CASE' }]]), '');
  equal(rows.length, 6);
  equal(rows.some((row) => row.signal === 'SYN-OTHER'), true);
  deepEqual(signalRows(triage, '派送失败').map((row) => row.signal), ['DELIVERY_FAILED']);
});
