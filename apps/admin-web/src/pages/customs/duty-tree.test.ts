// Covers: 税费与扣货左边怎么排、怎么筛、搜得到什么
import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { dutyBookOf, type DutyRecords } from './duty-book';
import { batchKey, dutyKey, dutyRows, endedCount, holdKey, placeOf, taskCount } from './duty-tree';

const at = '2026-12-02T00:00:00Z';
const clearance = (id: string, parcel: string, over = {}) => ({ case: id, documentNumber: `CD-${id}`, jurisdiction: 'J', direction: 'IMPORT', procedure: 'P1', obligation: `SYN/W-${id}`, establishedAt: at, parcels: [{ parcel, customer: 'C', sourceRef: 'S' }], roles: [], units: [{ unit: id, procedure: 'P1', members: [parcel], formedAt: at }], ...over });
const records = {
  cases: [clearance('U|1', 'X1'), clearance('U2', 'X2'), clearance('U3', 'X3'), clearance('U4', 'X4', { closure: { closedAt: at } })],
  results: ['U2'].map((scope) => ({ source: `MANUAL/D-${scope}`, layer: 'ASSESSED_DUTY', scope, rawSemantics: '进口关税 12 元', unattributable: false, layerConflict: false, correctionInForce: false, recordedAt: at })),
  collaborations: [{ scope: 'U4', kind: 'EXPLICITLY_NOT_REQUIRED', noPayBasis: 'B', obligor: 'O', requirement: 'R', target: 'T', formedAt: at }],
  verifications: [],
  gates: [],
  rules: [],
  regulatory: [],
  internal: [{ restriction: 'H1', source: '合规部', basis: '品名不符', mode: 'MANUAL', decidedBy: 'op', condition: 'C', startedAt: at, coverage: [{ scope: 'U|1', action: 'FINAL_DELIVERY', standing: 'IN_FORCE' }], decisions: [] }],
} as unknown as DutyRecords;
const book = dutyBookOf(records);
const rows = (over: object = {}, turned: string[] = []) => dutyRows(book, { phrase: '', task: '', ended: false, ...over }, new Set(turned), (reference) => reference);
const names = (over: object = {}, turned: string[] = []) => rows(over, turned).map((row) => `${row.level}${row.kind === 'batch' ? row.batch.key : row.kind}`);

test('平时只列有税费或扣着的，扣着的在前；单子关了又没事要办的，点开才列', () => {
  deepEqual(names(), ['0U|1', '1hold', '0U2', '1duty']);
  equal(endedCount(book), 1);
  deepEqual(names({ ended: true }), ['0U|1', '1hold', '0U2', '1duty', '0U4', '1duty']);
  deepEqual(names({}, [batchKey('U2')]), ['0U|1', '1hold', '0U2']);
});

test('没有税费也没扣着的批次，搜批次号、运单号、包裹号都找得到', () => {
  for (const phrase of ['u3', 'W-U3', 'x3', 'cd-u3']) deepEqual(names({ phrase }), ['0U3']);
  deepEqual(names({ phrase: '关税 U2' }), ['0U2', '1duty']);
  deepEqual(names({ phrase: '合规部' }), ['0U|1', '1hold']);
  deepEqual(names({ phrase: '没有的' }), []);
});

test('待办筛的和胶囊上的件数一致；关了的不催', () => {
  equal(taskCount(book, 'hold'), 1);
  equal(taskCount(book, 'assign'), 1);
  deepEqual(names({ task: 'assign' }), ['0U2', '1duty']);
});

test('行的键认得回去，编号里带竖线也不串', () => {
  equal(placeOf(book, batchKey('U|1'))?.batch.key, 'U|1');
  equal(placeOf(book, holdKey('U|1', 'own:H1'))?.hold?.id, 'H1');
  equal(placeOf(book, dutyKey('U2', 'MANUAL/D-U2'))?.duty?.state, 'unassigned');
  equal(placeOf(book, dutyKey('U2', 'X')), null);
});

test('刚办好的那一批筛不出来了也留着，整组摆出来', () => {
  const none = { phrase: '', task: 'hold' as const, ended: false };
  const before = dutyRows(book, none, new Set(), (id) => id);
  equal(before.some((row) => row.batch.key === 'U4'), false);
  const after = dutyRows(book, { ...none, keep: { key: 'U4' } }, new Set(), (id) => id);
  deepEqual(after.filter((row) => row.batch.key === 'U4').map((row) => row.kind), ['batch', 'duty']);
  equal(after.length, before.length + 2);
  // 办完排的档次变了，这一批仍摆在办之前那个地方。
  const first = (keep?: { key: string; rank?: number }) => dutyRows(book, { phrase: '', task: '', ended: true, keep }, new Set(), (id) => id)[0].batch.key;
  deepEqual([first(), first({ key: 'U4', rank: -1 })], ['U|1', 'U4']);
});
