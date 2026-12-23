import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { deviceBook, deviceRows, idsIn, misplaced, sameStop, sendEach, stationId, stoppedWords, takenIds, withoutIds, type Registers } from './device-list';

const now = Date.parse('2026-06-01T00:00:00Z');
const registers: Registers = {
  nodes: [
    { code: 'SYN-N-1', displayName: '一号站', effectiveFrom: '2026-01-01T00:00:00Z' },
    { code: 'SYN-N-2', displayName: '老二号站', effectiveFrom: '2025-01-01T00:00:00Z', effectiveTo: '2025-06-01T00:00:00Z' },
    { code: 'SYN-N-2', displayName: '二号站', effectiveFrom: '2025-06-01T00:00:00Z', effectiveTo: '2026-01-01T00:00:00Z' },
    { code: 'SYN-N-3', effectiveFrom: '2026-09-01T00:00:00Z' },
  ],
  warehouses: [{ warehouseCode: 'SYN-WH-1', name: '一号仓', deactivated: false }],
  offsites: new Map([['SYN-OFF-1', '客户工厂']]),
};
const row = (deviceId: string, workScopeKind: string, workScopeRef: string, deactivatedAt?: string) => ({ deviceId, workScopeKind, workScopeRef, status: deactivatedAt ? 'DEACTIVATED' : 'REGISTERED', ...(deactivatedAt ? { deactivatedAt } : {}) });
const rows = [row('A2', 'NODE', 'SYN-N-1'), row('A10', 'NODE', 'SYN-N-1'), row('A1', 'NODE', 'SYN-N-1', '2026-05-01T00:00:00Z'), row('B1', 'NODE', 'SYN-N-2'), row('C1', 'NODE', 'SYN-N-9'), row('D1', 'OFFSITE', 'SYN-OFF-2'), row('E1', 'WAREHOUSE', 'SYN-WH-1', '2026-07-01T00:00:00Z')];
const all = { phrase: '', task: false, ended: false };
const shape = (list: ReturnType<typeof deviceRows>) => list.map((r) => (r.kind === 'place' ? `${r.place.name}:${r.inUse}` : `- ${r.device.id}`));

// Covers: 定了将来停用的现在照样在用；编号不在册、地点停用了的单独挑出来；场外没有名册，不判对不对得上。
test('设备归到地点，并认出地点对不上的', () => {
  const book = deviceBook(rows, registers, now);
  deepEqual(book.devices.filter((d) => d.inUse).map((d) => d.id), ['A2', 'A10', 'B1', 'C1', 'D1', 'E1']);
  deepEqual(book.devices.filter(misplaced).map((d) => [d.id, d.place.standing, d.place.name]), [['B1', 'closed', '二号站'], ['C1', 'stray', 'SYN-N-9']]);
  deepEqual(deviceBook(rows, { ...registers, nodes: null }, now).devices.filter(misplaced), []);
  equal(deviceBook(rows, { ...registers, warehouses: [] }, now).devices.find((d) => d.id === 'E1')?.place.standing, 'unknown');
});

// Covers: 对不上的排在前面，有设备的在没设备的前面；停用的平时收着，检索时找得到；停用了又没有在用设备的地点不列。
test('树的次序、收着的与检索', () => {
  const book = deviceBook(rows, registers, now);
  deepEqual(shape(deviceRows(book, all, new Set())), ['二号站:1', '- B1', 'SYN-N-9:1', '- C1', '一号站:2', '- A2', '- A10', '一号仓:1', '- E1', 'SYN-OFF-2:1', '- D1', 'SYN-N-3:0', '客户工厂:0']);
  deepEqual(shape(deviceRows(book, { ...all, ended: true }, new Set())).slice(4, 8), ['一号站:2', '- A2', '- A10', '- A1']);
  deepEqual(shape(deviceRows(book, { ...all, phrase: 'a1' }, new Set())), ['一号站:2', '- A10', '- A1']);
  deepEqual(shape(deviceRows(book, { ...all, task: true }, new Set())), ['二号站:1', '- B1', 'SYN-N-9:1', '- C1']);
  deepEqual(shape(deviceRows(book, { ...all, task: true, phrase: 'b1' }, new Set())), ['二号站:1', '- B1']);
  equal(deviceRows(book, all, new Set(['place NODE SYN-N-1'])).some((r) => r.kind === 'device' && r.device.id === 'A2'), false);
});

// Covers: 一列粘进来、扫重了都认；登不上的号说清为什么；没等到答复而其实登上的不拦。
test('要登的号', () => {
  deepEqual(idsIn('A1\r\nA1\n PDA 02 ，B3;;C4\t'), ['A1', 'PDA 02', 'B3', 'C4']);
  equal(withoutIds('A1\nB2\nC3', new Set(['B2'])), 'A1\nC3');
  const { devices } = deviceBook(rows, registers, now);
  const at = 'place NODE SYN-N-1';
  deepEqual(takenIds(['A1', 'A2', 'B1', 'Z9'], at, devices, new Set()), [
    { id: 'A1', why: '停用过，这个号不能再用' },
    { id: 'A2', why: '已经登在这里' },
    { id: 'B1', why: '已经登在二号站（SYN-N-2）' },
  ]);
  deepEqual(takenIds(['A2', 'B1'], at, devices, new Set(['A2', 'B1'])).map((t) => t.id), ['B1']);
  deepEqual(takenIds(['A2'], at, null, new Set()), []);
  equal(stationId('SYN-WH-1', new Set(['WEB-SYN-WH-1-01'])), 'WEB-SYN-WH-1-02');
});

// Covers: 断在第几台，前面登好的不再登，后面的不接着登。
test('一台一台交，断了就停', async () => {
  const sent: string[] = [];
  const send = async (id: string) => (sent.push(id), id === 'B' ? { issue: '没有等到答复', unsure: true } : { issue: '' });
  deepEqual(await sendEach(['A', 'B', 'C'], send), { done: ['A'], issue: '没有等到答复', unsure: 'B' });
  deepEqual(sent, ['A', 'B']);
});

// Covers: 停用撤不回：说停了几台、定在几时，照册上实际的时刻；上一次停上的和这一次填的不是一回事时认得出来。
test('停用照实际的时刻说', () => {
  const past = '2026-05-31T23:59:00Z';
  const later = '2026-07-01T00:00:00Z';
  equal(stoppedWords([past, later, past], now, (at) => at.slice(0, 10)), '停用了 2 台，1 台定在 2026-07-01 停用');
  equal(stoppedWords([later], now, (at) => at.slice(0, 10)), '1 台定在 2026-07-01 停用');
  equal(sameStop(past, new Date(now).toISOString(), now), true);
  equal(sameStop(later, new Date(now).toISOString(), now), false);
  equal(sameStop(past, later, now), false);
  equal(sameStop(later, '2026-07-01T00:00:00.000Z', now), true);
  equal(sameStop('2072-07-01T00:00:00Z', later, now), false);
});
