// Covers: 清关设置左边怎么排、怎么筛、哪几侧要催
import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { customsBookOf, type CustomsRecords, type NetworkSources } from './customs-book';
import { customsRows, rowParts, sideTitle, standingWords, taskCount } from './customs-tree';

const at = Date.parse('2026-12-23T08:00:00Z');
const from = '2026-01-01T00:00:00Z';
const network = {
  nodes: [
    { code: 'SYN-CN', version: 1, displayName: '甲仓', effectiveFrom: from },
    { code: 'SYN-US', version: 1, displayName: '乙仓', effectiveFrom: from },
    { code: 'SYN-X', version: 1, displayName: '丙仓', effectiveFrom: from },
  ],
  connections: [{ code: 'SYN-C', version: 1, fromNode: 'SYN-CN', toNode: 'SYN-US', effectiveFrom: from }],
  lines: [{ code: 'SYN-L', version: 1, segments: ['SYN-C'], effectiveFrom: from }],
  areas: [
    { code: 'SYN-A1', version: 1, effectiveFrom: from, coverage: { country: 'CN', originNodes: ['SYN-CN'], destinationNodes: [] } },
    { code: 'SYN-A2', version: 1, effectiveFrom: from, coverage: { country: 'US', originNodes: [], destinationNodes: ['SYN-US'] } },
  ],
} as unknown as NetworkSources;
const records: CustomsRecords = {
  ports: [
    { port: 'PC', displayName: '甲口岸', country: 'CN', appliesFrom: from },
    { port: 'PG', displayName: '丙口岸', country: 'DE', appliesFrom: from },
  ],
  paths: [
    { path: 'W1', port: 'PC', direction: 'EXPORT', declarationMode: 'M1', appliesFrom: from },
    { path: 'W2', port: 'PC', direction: 'EXPORT', declarationMode: 'M2', appliesFrom: from },
    { path: 'W3', port: 'PG', direction: 'IMPORT', declarationMode: 'M1', appliesFrom: from },
  ],
  zones: [{ node: 'SYN-CN', zone: 'CN', appliesFrom: from }],
  rules: [{ jurisdiction: 'JCN', direction: 'EXPORT', procedure: 'P1', required: true, basis: 'B' }],
  readings: [],
  coverages: [{ jurisdiction: 'JCN', countries: ['CN'], basis: 'B', appliesFrom: from, inForce: true, registeredAt: from }],
  gates: [{ scope: 'DU-1', action: 'OUTBOUND_RELEASE', boundary: 'P1', registeredAt: from, notGuarded: true, findings: [] }],
  duty: [],
  weight: [],
};
const book = customsBookOf(records, network, new Set(['CN', 'US', 'DE']), at);
const none: ReadonlySet<string> = new Set();
const keysOf = (rows: ReturnType<typeof customsRows>) => rows.map((row) => `${row.level} ${row.kind} ${rowParts(row.key).id || rowParts(row.key).side}${rowParts(row.key).more ? ' ' + rowParts(row.key).more : ''}`);

test('用得着的排前面；口岸一条路径一行，回执跟在清关方式后面', () => {
  deepEqual(keysOf(customsRows(book, 'sides', { phrase: '', task: '' }, none)), [
    '0 side CN EXPORT',
    '1 port PC W1',
    '1 port PC W2',
    '1 procedure EXPORT JCN P1',
    '1 reading JCN',
    '0 side US IMPORT',
    '0 side DE IMPORT',
    '1 port PG W3',
  ]);
});

test('个别批次平时收着，找它的时候直接摆出来', () => {
  deepEqual(keysOf(customsRows(book, 'sides', { phrase: 'du-1', task: '' }, none)), ['0 side CN EXPORT', '1 procedure EXPORT JCN P1', '2 batch EXPORT JCN P1 DU-1']);
  equal(customsRows(book, 'sides', { phrase: '', task: '' }, new Set(['procedure|CN EXPORT|EXPORT JCN P1|'])).some((row) => row.kind === 'batch'), true);
});

test('几个词能分落在国家和口岸上', () => {
  deepEqual(keysOf(customsRows(book, 'sides', { phrase: 'cn m2', task: '' }, none)), ['0 side CN EXPORT', '1 port PC W2']);
  deepEqual(customsRows(book, 'sides', { phrase: '查无此词', task: '' }, none), []);
});

test('没有线路经过的那一侧差了格子不催', () => {
  deepEqual([taskCount(book, 'blocked'), taskCount(book, 'short'), taskCount(book, 'zone')], [1, 1, 1]);
  deepEqual(keysOf(customsRows(book, 'sides', { phrase: '', task: 'blocked' }, none)), ['0 side US IMPORT']);
  equal(standingWords(book.sides.find((side) => side.key === 'DE IMPORT')!).label, '没有线路经过');
});

test('没归到国家的网点排最前，没有网点的国家也留着放得下', () => {
  deepEqual(keysOf(customsRows(book, 'nodes', { phrase: '', task: '' }, none)).slice(0, 3), ['0 country ', '1 node SYN-US', '1 node SYN-X']);
  deepEqual(customsRows(book, 'nodes', { phrase: '', task: '' }, none).filter((row) => row.kind === 'country').map((row) => rowParts(row.key).side).sort(), ['', 'CN', 'DE', 'US']);
  deepEqual(keysOf(customsRows(book, 'nodes', { phrase: '', task: 'zone' }, none)), ['0 country ', '1 node SYN-US']);
});

test('归不到国家和管着许多国家的怎么称呼', () => {
  equal(sideTitle({ country: '', direction: 'IMPORT' }), '归不到国家的进口');
  equal(sideTitle({ country: 'AA BB CC DD', direction: 'IMPORT' }), 'AA、BB等 4 国 进口');
});
