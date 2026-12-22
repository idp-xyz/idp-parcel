import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { PriceCardRecord } from '../pricing/api';
import type { BusinessPartyRecord, GroupLegalEntityRecord, PartyRelationshipRecord, SupplierAgreementRecord } from './api';
import { companyAt, companyRails, companyStops, chainOf, edgeKey, graphColumnsOf, graphLegend, graphMinWidth, graphStep, graphSubject, spreadOut, supplyGraphOf, wirePath, type SupplyGraph } from './supplier-graph';
import { supplyNetworkOf, type SupplyNetwork, type SupplyRegisters } from './supplier-network';
import type { TreeFilter } from './supplier-tree';

const now = Date.parse('2026-03-01T00:00:00Z');
const since = '2025-01-01T00:00:00Z';
const until = '2027-01-01T00:00:00Z';
const party = (partyId: string, serviceCategories: string[] = []) => ({ partyId, partyName: partyId + ' 合成单位', effectiveFrom: since, status: 'EFFECTIVE', serviceCategories }) as unknown as BusinessPartyRecord;
const entity = (legalEntityId: string, partyId: string) => ({ legalEntityId, partyId, partyName: partyId + ' 合成单位', effectiveFrom: since }) as GroupLegalEntityRecord;
const relation = (holderId: string, counterpartyId: string, more: Partial<PartyRelationshipRecord> = {}) =>
  ({ relationshipId: holderId + '>' + counterpartyId, holderId, counterpartyId, role: 'SUPPLIER', status: 'EFFECTIVE', effectiveStartsAt: since, ...more }) as PartyRelationshipRecord;
const agreement = (objectId: string, supplier: string, legalEntity: string, more: Partial<SupplierAgreementRecord> = {}): SupplierAgreementRecord => ({
  objectId,
  version: 'v1',
  supplier,
  legalEntity,
  scope: 'SYN-SCOPE',
  purchasePlan: 'SYN-' + objectId,
  status: 'EFFECTIVE',
  contentRegistered: true,
  signingEvidenceRegistered: true,
  effectiveStartsAt: since,
  effectiveEndsAt: until,
  publishedAt: since,
  profile: { name: objectId + ' 协议', services: ['AIR_LINEHAUL'], reminderDays: 30 },
  ...more,
});
const card = (planId: string) => ({ planId, planVersion: 'v1', direction: 'BUY', scope: 'SYN-SCOPE', effectiveFrom: since }) as PriceCardRecord;
const all: TreeFilter = { companyId: '', task: '', phrase: '', ended: false };

// 三家主体。S1 只和 C1，S2 只和 C2，S3 两家都合作、两份协议共用一张价格表；C3 谁都还没有，S9 和谁都没有合作。
function network(more: Partial<SupplyRegisters> = {}): SupplyNetwork {
  const shared = { purchasePlan: 'SYN-SHARED' };
  return supplyNetworkOf(
    {
      agreements: [agreement('A1', 'S1', 'C1'), agreement('A2', 'S2', 'C2'), agreement('A3', 'S3', 'C1', shared), agreement('A4', 'S3', 'C2', shared)],
      drafts: [],
      directory: {
        entities: [entity('C1', 'P1'), entity('C2', 'P2'), entity('C3', 'P3')],
        parties: [party('P1'), party('P2'), party('P3'), party('S1'), party('S2'), party('S3'), party('S9', ['WAREHOUSING'])],
        relations: [relation('S1', 'P1'), relation('S2', 'P2'), relation('S3', 'P1'), relation('S3', 'P2')],
      },
      cards: [card('SYN-A1'), card('SYN-A2'), card('SYN-SHARED')],
      channels: [],
      scopes: new Map(),
      ...more,
    },
    now,
  );
}
const ids = (graph: SupplyGraph) => graph.columns.map((column) => column.map((n) => n.id.replace(/^(company|supplier|agreement|plan):/, '')));
const yOf = (graph: SupplyGraph, id: string) => graph.nodes.get(id)!.y;
const toneOf = (graph: SupplyGraph, from: string, to: string) => {
  const edge = graph.edges.find((e) => e.key === edgeKey(from, to));
  ok(edge, from + ' → ' + to);
  return edge.tone;
};

test('四列各排各的：几家主体共用的供应商落在它们之间，共用的价格表只摆一次', () => {
  const graph = supplyGraphOf(network(), all);
  deepEqual(ids(graph), [['C1', 'C2', 'C3'], ['S1', 'S3', 'S2', 'none:cooperate:C3', 'S9'], ['A1@v1', 'A3@v1', 'A4@v1', 'A2@v1'], ['SYN-A1', 'SYN-SHARED', 'SYN-A2']]);
  // 供应商对着自己那几份协议的正中，价格表对着头一份引用它的协议。
  equal(yOf(graph, 'supplier:S3'), (yOf(graph, 'agreement:A3@v1') + yOf(graph, 'agreement:A4@v1')) / 2);
  equal(yOf(graph, 'plan:SYN-SHARED'), yOf(graph, 'agreement:A3@v1'));
  deepEqual(graph.edges.filter((e) => e.to === 'plan:SYN-SHARED').map((e) => e.from), ['agreement:A3@v1', 'agreement:A4@v1']);
  for (const column of graph.columns) for (let i = 1; i < column.length; i++) ok(column[i].y - column[i - 1].y >= 34, column[i].id);
  deepEqual(graph.columns[1].map((n) => [n.position, n.siblings]), [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5]]);
  ok(graph.height > Math.max(...[...graph.nodes.values()].map((n) => n.y)) + 26);
});

test('一份协议引用几张价格表，行按张数撑高，几张围着它上下排开', () => {
  const graph = supplyGraphOf(network({ agreements: [agreement('A1', 'S1', 'C1', { purchasePlan: 'SYN-X', additionalPurchasePlans: ['SYN-Y@v2', 'SYN-Z'] }), agreement('A5', 'S1', 'C1')] }), all);
  deepEqual(ids(graph)[3], ['SYN-X', 'SYN-Y@v2', 'SYN-Z', 'SYN-A5']);
  equal(yOf(graph, 'plan:SYN-Y@v2'), yOf(graph, 'agreement:A1@v1'));
  ok(yOf(graph, 'plan:SYN-A5') - yOf(graph, 'plan:SYN-Z') >= 34);
});

test('链断在哪就在哪摆待办：没有供应商、没有协议、合作没确认、没选价格表', () => {
  const net = network({
    agreements: [agreement('A1', 'S1', 'C1', { purchasePlan: undefined })],
    directory: {
      entities: [entity('C1', 'P1'), entity('C2', 'P2')],
      parties: [party('P1'), party('P2'), party('S1'), party('S2'), party('S3')],
      relations: [relation('S1', 'P1'), relation('S2', 'P1'), relation('S3', 'P1', { status: 'CANDIDATE' })],
    },
  });
  const graph = supplyGraphOf(net, all);
  deepEqual(ids(graph), [['C1', 'C2'], ['S1', 'S2', 'S3', 'none:cooperate:C2'], ['A1@v1', 'none:agreement:S2:C1', 'none:agreement:S3:C1'], ['none:pricing:A1@v1']]);
  deepEqual([toneOf(graph, 'company:C1', 'supplier:S3'), toneOf(graph, 'supplier:S3', 'none:agreement:S3:C1'), toneOf(graph, 'company:C2', 'none:cooperate:C2'), toneOf(graph, 'agreement:A1@v1', 'none:pricing:A1@v1')], ['warn', 'todo', 'todo', 'warn']);
  const waiting = graph.nodes.get('supplier:S3');
  ok(waiting?.kind === 'supplier');
  deepEqual([waiting.waiting, waiting.companyId], [true, 'C1']);
  // 按键与右键说的是缺着那一环的双方，或那份协议。
  const subject = (id: string) => graphSubject(graph.nodes.get(id)!);
  deepEqual(subject('none:agreement:S2:C1'), { selection: { kind: 'supplier', id: 'S2' }, companyId: 'C1' });
  deepEqual(subject('none:pricing:A1@v1').selection, { kind: 'agreement', id: 'A1@v1' });
  deepEqual(subject('none:cooperate:C2').selection, { kind: 'company', id: 'C2' });
  // 待办的线不是「还没生效」，图例不提它。
  deepEqual(graphLegend(graph), [{ tone: 'warn', label: '没选价格表、合作待确认' }]);
});

test('线的虚实照实：没生效的等日子，差一步的点出差什么，已结束的只在勾了之后出现', () => {
  const past = '2026-02-01T00:00:00Z';
  const net = network({
    agreements: [
      agreement('A1', 'S1', 'C1', { effectiveEndsAt: past }),
      agreement('A1', 'S1', 'C1', { version: 'v2', effectiveStartsAt: past }),
      agreement('A2', 'S2', 'C2', { effectiveStartsAt: '2026-06-01T00:00:00Z', status: 'PUBLISHED' }),
      agreement('A3', 'S3', 'C1', { effectiveEndsAt: past, purchasePlan: 'SYN-NONE' }),
    ],
  });
  const graph = supplyGraphOf(net, all);
  deepEqual(ids(graph)[2], ['A1@v2', 'A3@v1', 'none:agreement:S3:C2', 'A2@v1']);
  deepEqual([toneOf(graph, 'supplier:S1', 'agreement:A1@v2'), toneOf(graph, 'supplier:S2', 'agreement:A2@v1'), toneOf(graph, 'supplier:S3', 'agreement:A3@v1'), toneOf(graph, 'agreement:A3@v1', 'plan:SYN-NONE')], [undefined, 'next', 'warn', 'warn']);
  deepEqual(graphLegend(graph).map((l) => l.label), ['协议已到期、价格表没配好', '还没生效']);
  const ended = supplyGraphOf(net, { ...all, ended: true });
  deepEqual(ids(ended)[2].slice(0, 2), ['A1@v1', 'A1@v2']);
  deepEqual([toneOf(ended, 'supplier:S1', 'agreement:A1@v1'), toneOf(ended, 'company:C1', 'supplier:S1')], ['past', undefined]);
  // 价格表那本册没读到时不说缺。
  const unread = supplyGraphOf(network({ cards: null }), all);
  equal(unread.edges.some((e) => e.tone), true);
  deepEqual(graphLegend(unread), []);
});

test('选中一处亮起经过它的整条链；共用的供应商只亮选中那家主体自己的协议', () => {
  const graph = supplyGraphOf(network(), all);
  const lit = (id: string) => [...chainOf(graph, id)!.nodes].filter((n) => n !== id).sort();
  deepEqual(lit('company:C1'), ['agreement:A1@v1', 'agreement:A3@v1', 'plan:SYN-A1', 'plan:SYN-SHARED', 'supplier:S1', 'supplier:S3']);
  deepEqual(lit('supplier:S3'), ['agreement:A3@v1', 'agreement:A4@v1', 'company:C1', 'company:C2', 'plan:SYN-SHARED']);
  deepEqual(lit('plan:SYN-SHARED'), ['agreement:A3@v1', 'agreement:A4@v1', 'company:C1', 'company:C2', 'supplier:S3']);
  deepEqual(lit('supplier:S9'), []);
  const edges = chainOf(graph, 'agreement:A4@v1')!.edges;
  deepEqual([...edges], [edgeKey('company:C2', 'supplier:S3'), edgeKey('supplier:S3', 'agreement:A4@v1'), edgeKey('agreement:A4@v1', 'plan:SYN-SHARED')]);
  equal(chainOf(graph, 'agreement:没有这份'), null);
  equal(chainOf(graph, null), null);
});

test('筛选：筛主体只画它这一家，待办与检索只留相干的链，没有合作的供应商按名字也找得到', () => {
  const net = network();
  const seen = (more: Partial<TreeFilter>) => ids(supplyGraphOf(net, { ...all, ...more }));
  deepEqual(seen({ companyId: 'C2' }), [['C2'], ['S2', 'S3'], ['A2@v1', 'A4@v1'], ['SYN-A2', 'SYN-SHARED']]);
  deepEqual(seen({ companyId: 'C3' }), [['C3'], ['none:cooperate:C3'], [], []]);
  deepEqual(seen({ phrase: 'a4' }), [['C2'], ['S3'], ['A4@v1'], ['SYN-SHARED']]);
  deepEqual(seen({ phrase: 's9' }), [[], ['S9'], [], []]);
  deepEqual(seen({ task: 'due' }), [[], [], [], []]);
  const graph = supplyGraphOf(net, all);
  ok(graph.apartFrom! < yOf(graph, 'supplier:S9') && graph.apartFrom! > yOf(graph, 'supplier:S2'));
  equal(supplyGraphOf(net, { ...all, companyId: 'C1' }).apartFrom, undefined);
});

test('方向键：同列上下，沿线左右；没有光标时从供应商一列开始', () => {
  const graph = supplyGraphOf(network(), all);
  const step = (current: string | null, key: string) => graphStep(graph, current, key);
  equal(step(null, 'ArrowDown'), 'supplier:S1');
  equal(step('已经不在图上', 'ArrowRight'), 'supplier:S1');
  equal(step('supplier:S1', 'ArrowDown'), 'supplier:S3');
  equal(step('supplier:S1', 'ArrowUp'), 'supplier:S1');
  equal(step('supplier:S1', 'End'), 'supplier:S9');
  equal(step('supplier:S3', 'ArrowRight'), 'agreement:A3@v1');
  equal(step('agreement:A4@v1', 'ArrowRight'), 'plan:SYN-SHARED');
  equal(step('plan:SYN-SHARED', 'ArrowRight'), null);
  equal(step('plan:SYN-SHARED', 'ArrowLeft'), 'agreement:A3@v1');
  equal(step('company:C2', 'ArrowRight'), 'supplier:S3');
  equal(step('company:C2', 'ArrowLeft'), null);
  equal(step('supplier:S9', 'ArrowRight'), null);
  equal(step('supplier:S1', 'x'), null);
});

test('推开挨得太近的：隔开够的不动，挤在一起的整组居中，两头不出界', () => {
  deepEqual(spreadOut([100, 300], 64, 34), [100, 300]);
  deepEqual(spreadOut([200, 200], 64, 34), [168, 232]);
  deepEqual(spreadOut([200, 210, 400], 64, 34), [173, 237, 400]);
  deepEqual(spreadOut([10, 20], 64, 34), [34, 98]);
  deepEqual(spreadOut([500, 520], 64, 34, 540), [476, 540]);
  deepEqual(spreadOut([], 64, 34), []);
});

test('图高过窗口时主体停在窗口里，翻过它名下的供应商才走；窗口摆得下全图时不动', () => {
  const many = Array.from({ length: 40 }, (_, i) => 'T' + (i + 1));
  const net = network({
    agreements: many.map((s, i) => agreement('B' + (i + 1), s, i < 20 ? 'C1' : 'C2')),
    directory: {
      entities: [entity('C1', 'P1'), entity('C2', 'P2')],
      parties: [party('P1'), party('P2'), ...many.map((s) => party(s))],
      relations: many.map((s, i) => relation(s, i < 20 ? 'P1' : 'P2')),
    },
  });
  const graph = supplyGraphOf(net, all);
  const rails = companyRails(graph);
  const stops = companyStops(graph, 600)!;
  const at = (id: string, top: number) => companyAt(rails.get(id)!, stops.get(id)!, top) - top;
  // 滚过前十几家，C1 一直停在窗口的同一处，C2 还在下面没到。
  equal(at('company:C1', 0), at('company:C1', 500));
  ok(at('company:C1', 0) > 34 && at('company:C1', 0) < 566);
  ok(at('company:C2', 0) > 600);
  // 滚到底，C1 已经跟着自己最后一家走了。
  const end = graph.height - 600;
  ok(at('company:C1', end) < 0);
  ok(at('company:C2', end) > 34 && at('company:C2', end) < 566);
  for (let top = 0; top <= end; top += 20) ok(at('company:C2', top) - at('company:C1', top) >= 56, String(top));

  const whole = companyStops(graph, graph.height + 100)!;
  for (const n of graph.columns[0]) equal(companyAt(rails.get(n.id)!, whole.get(n.id)!, 0), n.y);
  equal(companyStops(graph, 100), null);
});

test('列宽随窗口走，窄过最小宽度就不再缩', () => {
  const narrow = graphColumnsOf(300);
  equal(narrow.width, graphMinWidth);
  for (const width of [graphMinWidth, 900, 1148, 1700]) {
    const { columns } = graphColumnsOf(width);
    equal(columns[0].x, 0);
    ok(Math.abs(columns[3].x + columns[3].width - width) <= 1, String(width));
    for (let i = 1; i < 4; i++) ok(columns[i].x - columns[i - 1].x - columns[i - 1].width >= 23, String(width));
  }
});

test('往右的线两头水平出去；往左拉回主体时反过来', () => {
  equal(wirePath({ x: 100, y: 10, toward: 1 }, { x: 200, y: 50, toward: -1 }), 'M100 10C150 10 150 50 200 50');
  equal(wirePath({ x: 200, y: 50, toward: -1 }, { x: 100, y: 10, toward: 1 }), 'M200 50C150 50 150 10 100 10');
});
