import { afterEach, test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import type { ProjectionEntryRecord } from '../visibility/api';
import type { ETAPredictionRecord } from '../visibility/eta-predictions';
import { migrateTrackingHash, trackingHash, trackingPlaceOf } from './tracking-address';
import { credentialPrefix, endpointDraftOf, endpointIssues, endpointJob, entriesJob, entryIssues, entryWrong, etaIssues, etaJob, leftOf, linesWith, nextVersion, offsetOf, parcelsOnly, ruleDraftOf, ruleIssues, ruleJob, startJob, type EntryLine, type EtaDraft } from './tracking-draft';
import { linesFrom } from './tracking-paste';
import { listCarrierTraces, traceConditions, type CarrierTraceRecord, type TimeRuleRecord, type TrackingSourceRecord } from './tracking-registers';
import { connectorText, etaStanding, latestStep, mainEta, ownEventOf, parcelLook, reporterOf, ruleText, sourcesFor, startWord, statusNote, traceLook, traceOf } from './tracking-words';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
/** 按次序答；记下送了什么。 */
function answers(...bodies: object[]): { url: string; body: Record<string, unknown> }[] {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
    return new Response(JSON.stringify(bodies[Math.min(sent.length, bodies.length) - 1]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return sent;
}
const pressed = '2026-12-09T02:00:00Z';
const zone = 'Asia/Shanghai';
let count = 0;
const newKey = () => `k${(count += 1)}`;

// ── 地址 ──

test('等定时间那一队自己有地址；认不得的看法回到包裹', () => {
  deepEqual(trackingPlaceOf(trackingHash({ task: 'time' })), { show: 'facts', task: 'time' });
  deepEqual(trackingPlaceOf(trackingHash({ show: 'etas' })), { show: 'etas', task: '' });
  deepEqual(trackingPlaceOf('#/tracking-projection?show=没有这种'), { show: 'parcels', task: '' });
  equal(trackingHash({ open: 'SYN-P1' }), '#/tracking-projection?open=SYN-P1');
});
test('并进来的时间确认页到等定时间那一队，带着检索词的在全部轨迹里搜；别页的不动', () => {
  equal(migrateTrackingHash('#/effective-time-judgment'), '#/tracking-projection?task=time');
  equal(migrateTrackingHash('#/effective-time-judgment?q=SYN-1Z'), '#/tracking-projection?show=facts&q=SYN-1Z');
  equal(migrateTrackingHash('#/route-plans?q=SYN'), '#/route-plans?q=SYN');
});

// ── 走到哪了 ──

const entry = (extra: Partial<ProjectionEntryRecord>): ProjectionEntryRecord => ({ source: 'TRANSPORT_FULFILLMENT', fact: 'F-1', kind: 'handover-handed-over', factVersion: 'v1', occurredAt: '2026-12-08T10:00:00Z', effectiveAt: '2026-12-08T10:00:00Z', receivedAt: '2026-12-08T10:00:00Z', mappingVersion: 'M-1', ...extra });

test('走到哪了说最近发生的那一步；承运商报来的归上了状态才说得出是哪一步，没归上的另提最近的状态', () => {
  const step = (entries: ProjectionEntryRecord[], standing = 'MOVING') => latestStep({ entries, standing, lastMovedAt: '2026-12-08T12:00:00Z' });
  equal(step([]), null);
  equal(step([entry({ kind: 'effective-delivery', milestone: 'DELIVERED' })])?.note, '', '两边叫法一样，不说两遍');
  deepEqual(step([entry({ milestone: 'PICKED_UP' }), entry({ fact: 'X', kind: 'external-carrier-tracking', milestone: 'OUT_FOR_DELIVERY', occurredAt: '2026-12-08T11:00:00Z' })])?.code, 'OUT_FOR_DELIVERY');
  match(step([entry({ milestone: 'IN_TRANSIT' }), entry({ fact: 'X', kind: 'external-carrier-tracking', occurredAt: '2026-12-08T11:00:00Z' })])?.note ?? '', /^物流状态 /);
  equal(step([entry({ kind: 'customs-case-established' })])?.note, '还没归上物流状态');
  const signed = entry({ kind: 'effective-delivery', milestone: 'DELIVERED' });
  equal(step([signed, entry({ fact: 'C', kind: 'external-result-release-full', occurredAt: '2026-12-08T11:00:00Z' })], 'DELIVERED')?.note, '早先已经签收', '签收以后补办的一步不让人以为货还没到');
  equal(statusNote(entry({})), '');
});
test('按人写的检索：认到的包裹连同字面一起问，排序一直带着', () => {
  deepEqual(parcelLook({ term: 'SYN-1', parcels: ['P1'] }, { kind: 'MOVING', sort: '-lastMovedAt' }), { q: 'SYN-1', sort: '-lastMovedAt', filters: { standing: ['MOVING'], parcel: ['P1'] } });
  equal(parcelLook({ term: '', parcels: null }, { kind: '', sort: '-lastMovedAt' }).sort, '-lastMovedAt');
});

// ── 承运商轨迹 ──

const trace = (extra: Partial<CarrierTraceRecord>): CarrierTraceRecord => ({ fact: 'TF-1', version: 'v1', source: 'SYN-SRC', credential: 'SYN-1Z0001', object: 'P1', status: 'Delivered', occurredAt: '2026-12-08T10:27:00Z', receivedAt: '2026-12-08T11:00:00Z', effectiveBasis: 'PENDING', origin: 'MATERIAL', recordedAt: '2026-12-08T11:00:00Z', ...extra });

test('等定时间那一队只问还没定的，不再另筛怎么定的；全部里能按来源、按怎么定的筛', async () => {
  const sent = answers({ outcome: 'ANY', facts: [], page: { size: 50, next: null, total: 0 } });
  await listCarrierTraces(traceLook({ term: '', parcels: null }, { task: 'time', kind: 'JUDGED_BY_RULE', source: '', sort: 'receivedAt' }));
  await listCarrierTraces(traceLook({ term: 'SYN', parcels: ['P1'] }, { task: '', kind: 'JUDGED_BY_RULE', source: 'SYN-SRC', sort: '-occurredAt' }), 'c1');
  await listCarrierTraces(traceConditions('current'));
  deepEqual(
    sent.map(({ url }) => url),
    [
      '/transport-fulfillment-external-tracking-facts?view=pending&sort=receivedAt',
      '/transport-fulfillment-external-tracking-facts?source=SYN-SRC&view=current&sort=-occurredAt&effectiveBasis=JUDGED_BY_RULE&object=P1&q=SYN&after=c1',
      '/transport-fulfillment-external-tracking-facts?view=current',
    ],
  );
});
test('谁报的说承运商的名字，认不出的照来源编码；谁定的说人还是哪一版规则', () => {
  const who = (id: string) => `名${id}`;
  equal(reporterOf(trace({ assigner: 'C1' }), who), '名C1');
  equal(reporterOf(trace({}), who), 'SYN-SRC');
  equal(startWord(trace({ effectiveBasis: 'JUDGED_BY_RULE', effectiveRuleVersion: 'V2' })), '照规则 V2');
  equal(startWord(trace({ effectiveBasis: 'JUDGED_EXPLICITLY' })), '人定的');
});
test('只有人工录入的更正得了，事件号去掉系统加的前缀', () => {
  const manualEntry = { enteredBy: 'SYN-OP', original: 'SYN-MAIL' };
  equal(ownEventOf(trace({ manualEntry, sourceEvent: 'TRKMANUAL/SYN-1Z0001/E1' })), 'E1');
  equal(ownEventOf(trace({ sourceEvent: 'TRKMANUAL/SYN-1Z0001/E1' })), '');
});
test('物流动态里承运商那一步对得上是哪一条轨迹', () => {
  const [one, two] = [trace({}), trace({ fact: 'TF-2', status: 'Out for Delivery' })];
  equal(traceOf(entry({ kind: 'external-carrier-tracking', fact: 'external-carrier-tracking/TF-2' }), [one, two]), two);
  equal(traceOf(entry({ fact: 'TF-2' }), [one, two]), undefined);
});

// ── 定从何时起算 ──

test('照承运商说的送它报的时间，另定的送填的时间；定上了没传过去的停下来再按', async () => {
  const sent = answers({ outcome: 'EFFECTIVE_TIME_JUDGED' }, { outcome: 'EFFECTIVE_TIME_JUDGED', handoffReference: 'H-1' }, { outcome: 'ALREADY_JUDGED_AS_GIVEN' });
  equal((await startJob(trace({}), { way: 'reported', at: '' }).run(pressed)).done, true);
  const held = await startJob(trace({}), { way: 'other', at: '2026-12-08T10:00:00Z' }).run(pressed);
  deepEqual([held.done, held.stop], [false, true]);
  equal((await startJob(trace({}), { way: 'reported', at: '' }).run(pressed)).done, true);
  deepEqual(sent.map(({ body }) => body.effectiveAt), ['2026-12-08T10:27:00Z', '2026-12-08T10:00:00Z', '2026-12-08T10:27:00Z']);
});

// ── 录轨迹 ──

const pasted = (text: string, credential = '') => linesFrom(text, zone, newKey, credential).map(({ credential: number, at, status, raw }) => [number, at, status, raw]);
test('从表格贴来的认出单号与时间，剩下的是说法；没写单号的跟着上一行，表头不要', () => {
  deepEqual(pasted('单号\t时间\t状态\nSYN1Z0001\t2026-12-08 10:22\tReceived at depot\n\t2026/12/8 18:05:30\tDelivered, front door\n'), [
    ['SYN1Z0001', '2026-12-08T02:22:00Z', 'Received at depot', undefined],
    ['SYN1Z0001', '2026-12-08T10:05:30Z', 'Delivered, front door', undefined],
  ]);
  // 日子和钟点分在两格、单号中间带空格的也认；带着时区的不再按选的时区算。
  deepEqual(pasted('2026-12-08\t10:22\t9400 1000 0000 0000 0000 08\t到达'), [['9400100000000000000008', '2026-12-08T02:22:00Z', '到达', undefined]]);
  deepEqual(pasted('2026-12-08T10:22:00Z Delivered', 'SYN1Z0001'), [['SYN1Z0001', '2026-12-08T10:22:00Z', 'Delivered', undefined]]);
  deepEqual(pasted('2026-12-08 10:22:00-05:00 Delivered', 'SYN1Z0001')[0][1], '2026-12-08T15:22:00Z');
});
test('英文月份、上下午都认；月日分不清的、只有日子的留空，把原字写给人看', () => {
  deepEqual(pasted('December 8, 2026, 10:22 pm\tDELIVERED', 'SYN1Z0001'), [['SYN1Z0001', '2026-12-08T14:22:00Z', 'DELIVERED', undefined]]);
  equal(pasted('8 Dec 2026 12:05 am Arrived', 'SYN1Z0001')[0][1], '2026-12-07T16:05:00Z');
  deepEqual(pasted('12/08/2026 10:22\tDelivered', 'SYN1Z0001'), [['SYN1Z0001', '', 'Delivered', '12/08/2026 10:22']]);
  deepEqual(pasted('2026-12-08\tDelivered', 'SYN1Z0001'), [['SYN1Z0001', '', 'Delivered', '2026-12-08']]);
  equal(pasted('2026-13-40 10:22 Delivered', 'SYN1Z0001')[0][1], '', '没有这一天的不滚到下个月去');
});
test('时间后面、前面、表头上写着时区的照它，不按选的时区算；一样写法几处在用的不猜', () => {
  const at = (text: string) => pasted(text, 'SYN1Z0001')[0].slice(1);
  deepEqual(at('2026-12-08 10:22 UTC Delivered'), ['2026-12-08T10:22:00Z', 'Delivered', undefined]);
  deepEqual(at('2026/12/08\t10:22\t+0000\tDelivered'), ['2026-12-08T10:22:00Z', 'Delivered', undefined]);
  deepEqual(at('2026-12-08 10:22:00-05 Delivered'), ['2026-12-08T15:22:00Z', 'Delivered', undefined]);
  deepEqual(at('December 8, 2026, 10:22 pm EST\tDELIVERED'), ['2026-12-09T03:22:00Z', 'DELIVERED', undefined]);
  deepEqual(at('2026-07-08 10:22 (ET) Delivered'), ['2026-07-08T14:22:00Z', 'Delivered', undefined]);
  deepEqual(at('2026-12-08 10:22 Pacific Time Delivered'), ['2026-12-08T18:22:00Z', 'Delivered', undefined]);
  deepEqual(at('2026-12-08 10:22 (UTC+5:30) Delivered'), ['2026-12-08T04:52:00Z', 'Delivered', undefined]);
  deepEqual(at('北京时间 2026-12-08 10:22 已签收'), ['2026-12-08T02:22:00Z', '已签收', undefined]);
  deepEqual(at('2026-12-08 10:22 CST Delivered'), ['', 'Delivered', '2026-12-08 10:22 CST']);
  deepEqual(at('2026-12-08 10:22 +1 Delivered'), ['', 'Delivered', '2026-12-08 10:22 +1']);
  deepEqual(linesFrom('2026-12-08 10:22 CST Delivered', 'America/Chicago', newKey, 'SYN1Z0001')[0].at, '2026-12-08T16:22:00Z');
  deepEqual(pasted('Tracking\tTime (UTC)\tStatus\nSYN1Z0001\t2026-12-08 10:22\tDelivered\nSYN1Z0001\t2026-12-08 11:22 +08:00\tSigned').map(([, moment]) => moment), ['2026-12-08T10:22:00Z', '2026-12-08T03:22:00Z']);
  // 后面跟着的字不是时区的，留在说法里；时间前面的州名不当时区。
  deepEqual(at('2026-12-08 10:22 OUT FOR DELIVERY'), ['2026-12-08T02:22:00Z', 'OUT FOR DELIVERY', undefined]);
  deepEqual(at('Arrived HARTFORD CT 2026-12-08 10:22'), ['2026-12-08T02:22:00Z', 'Arrived HARTFORD CT', undefined]);
});
test('上午下午写在钟点前后都认；对不上的留空', () => {
  const at = (text: string) => pasted(text, 'SYN1Z0001')[0].slice(1);
  deepEqual(at('2026/12/8 6:05 下午\t派送中'), ['2026-12-08T10:05:00Z', '派送中', undefined]);
  deepEqual(at('2026年12月8日 下午6:05 派送中'), ['2026-12-08T10:05:00Z', '派送中', undefined]);
  deepEqual(at('2026/12/8 上午 12:05 派送中'), ['2026-12-07T16:05:00Z', '派送中', undefined]);
  deepEqual(at('2026/12/8 上午 13:05 派送中'), ['', '派送中', '2026/12/8 上午 13:05']);
  deepEqual(at('2026/12/8 晚上12:05 派送中'), ['', '派送中', '2026/12/8 晚上12:05']);
});
test('写着却认不出的单号留空写给人看，不记到上一行那件货上；底下空着的也跟着它', () => {
  const numbers = (text: string, credential = '') => linesFrom(text, zone, newKey, credential).map(({ credential: number, status, odd }) => [number, status, odd]);
  deepEqual(numbers('SYN1Z0001\t2026-12-08 10:22\tA\n9.4001E+21\t2026-12-08 11:22\tB\n\t2026-12-08 12:22\tC\nSYN1Z0002\t2026-12-08 13:22\tD'), [
    ['SYN1Z0001', 'A', undefined],
    ['', 'B', '9.4001E+21'],
    ['', 'C', undefined],
    ['SYN1Z0002', 'D', undefined],
  ]);
  // 那一列里短的、带斜杠的照抄：对不上包裹时系统会答没有对到。
  deepEqual(numbers('SYN1Z0001\t2026-12-08 10:22\tA\nSF1234\t2026-12-08 11:22\tB\nSF/1234_5\t2026-12-08 11:22\tC\n同上\t2026-12-08 11:22\tD').map(([number, , odd]) => [number, odd]), [['SYN1Z0001', undefined], ['SF1234', undefined], ['SF/1234_5', undefined], ['', '同上']]);
  deepEqual(numbers('1Z 999 AA1 01 2345 6784\t2026-12-08 10:22\tA'), [['1Z999AA10123456784', 'A', undefined]]);
  // 说法里的长号码不当单号；单号列照表头认。
  deepEqual(numbers('运单号\t时间\t状态\nSF1234\t2026-12-08 10:22\tRef 12345678', 'SYN1Z0001'), [['SF1234', 'Ref 12345678', undefined]]);
  for (const row of ['9.4001E+21\t2026-12-08 10:22\tB', '9.4001E+21 2026-12-08 10:22 B', 'SF12,2026-12-08 10:22,B', '1Z 999 AA1 01 2345 6784 2026-12-08 10:22 B', '2026-12-08 10:22 SF_12345 B']) {
    const [[number, status, odd]] = numbers(row, 'SYN1Z0001');
    deepEqual([number, status], ['', 'B'], row);
    ok(odd, row);
  }
  deepEqual(numbers('Arrived at MEMPHIS TN\t2026-12-08 10:22\n2026-12-08 11:22\tDeparted MEMPHIS TN 38118', 'SYN1Z0001'), [['SYN1Z0001', 'Arrived at MEMPHIS TN', undefined], ['SYN1Z0001', 'Departed MEMPHIS TN 38118', undefined]]);
});
test('认不出的单号点名，填上就不点；更正不写时间的拦下', () => {
  const ask = (lines: EntryLine[], correctionOf?: string) => entryIssues({ source: 'SYN-SRC', original: 'SYN-MAIL', lines, correctionOf }, () => undefined);
  const odd = line({ credential: '', odd: '9.4001E+21' });
  match(ask([odd]).lines.get(odd.key)?.credential ?? '', /9\.4001E\+21/);
  equal(entryWrong(ask([{ ...odd, credential: 'SYN1Z0001' }])), false);
  equal(entryWrong(ask([line({ at: '' })])), false);
  const blank = line({ at: '' });
  match(ask([blank], 'SYN-EVENT').lines.get(blank.key)?.at ?? '', /换不掉/);
});
const line = (extra: Partial<EntryLine> = {}): EntryLine => ({ key: newKey(), credential: 'SYN1Z0001', at: '2026-12-08T02:22:00Z', status: 'Delivered', ...extra });
test('贴进来的接在写着的后面，空着的那一行让出来', () => {
  const [blank, own, added] = [line({ at: '', status: '' }), line(), line()];
  deepEqual(linesWith([blank, own], [added]), [own, added]);
});
test('没给时间的能录；认不准的、一模一样的、超过一次收的条数的点名', () => {
  const ask = (lines: EntryLine[]) => entryIssues({ source: 'SYN-SRC', original: 'SYN-MAIL', lines }, () => undefined);
  equal(entryWrong(ask([line({ at: '' })])), false);
  const unsure = line({ at: '', raw: '12/08/2026' });
  match(ask([unsure]).lines.get(unsure.key)?.at ?? '', /12\/08\/2026/);
  const [one, twin] = [line(), line()];
  deepEqual([...ask([one, twin]).lines.keys()], [twin.key]);
  ok(ask(Array.from({ length: 201 }, (_, i) => line({ status: `S${i}` }))).count);
  ok(ask([]).count);
  equal(entryWrong(entryIssues({ source: '', original: '', lines: [line()] }, () => undefined)), true);
});
test('一批里录上的去掉，没录上的留着写明缘故；没有时间的只留底，也算办完', async () => {
  const lines = [line({ status: 'A' }), line({ status: 'B' }), line({ status: 'C', at: '' }), line({ status: 'D', credential: 'SYN-WRONG-9999' })];
  let left: EntryLine[] = [];
  const sent = answers({
    outcome: 'ENTRIES_PROCESSED',
    entries: [
      { index: 0, outcome: 'TRACKING_FACT_ADOPTED_PENDING_JUDGMENT' },
      { index: 1, outcome: 'DUPLICATE_DELIVERY' },
      { index: 2, outcome: 'MATERIAL_LEFT_UNADOPTED', reason: 'OCCURRED_AT_NOT_GIVEN_BY_SOURCE' },
      { index: 3, outcome: 'MATERIAL_LEFT_UNADOPTED', reason: 'CREDENTIAL_UNKNOWN' },
    ],
  });
  const reading = await entriesJob({ source: 'SYN-SRC', original: 'SYN-MAIL', lines }, (next) => (left = next)).run(pressed);
  equal(reading.done, false);
  match(reading.text, /1 条录好了.*1 条以前录过.*1 条没有时间.*1 条没录上/);
  deepEqual(left.map(({ status, why }) => [status, !!why]), [['D', true]]);
  const entries = sent[0].body.entries as Record<string, unknown>[];
  equal('occurredAt' in entries[2], false, '没给时间的不拿录入时间顶替');
  equal('correctionOf' in entries[0], false);
  equal(leftOf(lines, []).length, 4, '没等到答复的一条都不当成录上了');
});
test('更正带上原来那一条的事件号', async () => {
  const sent = answers({ outcome: 'ENTRIES_PROCESSED', entries: [{ index: 0, outcome: 'TRACKING_FACT_ADOPTED_PENDING_JUDGMENT' }] });
  equal((await entriesJob({ source: 'SYN-SRC', original: 'SYN-MAIL', correctionOf: 'E1', lines: [line()] }, () => undefined).run(pressed)).done, true);
  equal((sent[0].body.entries as Record<string, unknown>[])[0].correctionOf, 'E1');
});

// ── 预计到达 ──

const eta = (extra: Partial<ETAPredictionRecord>): ETAPredictionRecord => ({ parcel: 'P1', milestone: 'DELIVERED', source: 'CARRIER_PROVIDED', version: 'E1', inputs: '', model: '', rangeFrom: '2026-12-10T00:00:00Z', rangeTo: '2026-12-11T00:00:00Z', confidence: 'HIGH', predictedAt: '2026-12-08T00:00:00Z', ...extra });
test('一件登了几条的先说几时签收；到了的、过了没到的分得开', () => {
  equal(mainEta([eta({ version: 'E2', milestone: 'ARRIVED', predictedAt: '2026-12-09T00:00:00Z' }), eta({})])?.version, 'E1');
  equal(mainEta([]), undefined);
  const [before, after] = [Date.parse('2026-12-09T00:00:00Z'), Date.parse('2026-12-12T00:00:00Z')];
  const moving = { standing: 'MOVING', entries: [entry({ milestone: 'ARRIVED' })] };
  equal(etaStanding(eta({}), moving, before), 'ahead');
  equal(etaStanding(eta({}), moving, after), 'late');
  equal(etaStanding(eta({ milestone: 'ARRIVED' }), moving, after), 'reached');
  equal(etaStanding(eta({}), { standing: 'CONCLUDED', entries: [entry({ kind: 'effective-delivery' })] }, after), 'reached');
  equal(etaStanding(eta({}), { standing: 'CONCLUDED', entries: [entry({ kind: 'final-outcome-adopted' })] }, after), 'over', '退回、灭失的没有到');
});
const etaDraft = (extra: Partial<EtaDraft> = {}): EtaDraft => ({ parcel: '', numbers: 'SYN-YD-1\nSYN-YD-2', milestone: 'DELIVERED', source: 'CARRIER_PROVIDED', from: '2026-12-10T00:00:00Z', to: '2026-12-11T00:00:00Z', confidence: 'HIGH', original: 'SYN-MAIL', ...extra });
test('时间还空着、没填全的，备那一笔时不报错，点名才出得来', () => {
  const readers = { parcels: async () => null, units: async () => null };
  equal(etaJob(etaDraft({ from: '', to: '2026-13' }), readers).key, 'eta');
  equal(entriesJob({ source: '', original: '', lines: [line({ at: '2026-13' })] }, () => undefined).key, 'entries');
});
test('最晚要晚于最早；号没认全的一件都不登', async () => {
  deepEqual(Object.keys(etaIssues(etaDraft())), []);
  deepEqual(Object.keys(etaIssues(etaDraft({ to: '2026-12-10T00:00:00Z', source: '', numbers: '' }))).sort(), ['numbers', 'source', 'to']);
  const sent = answers({ outcome: 'ETA_FORMED' });
  const readers = parcelsOnly({ parcels: async (numbers) => numbers.filter((number) => number === 'SYN-YD-1').map((number) => ({ number, kind: 'DOCUMENT_NUMBER', parcel: 'P1', shipmentRequestId: 'S1' }) as never), units: async () => null });
  const reading = await etaJob(etaDraft(), readers).run(pressed);
  equal(reading.done, false);
  match(reading.text, /SYN-YD-2/);
  equal(sent.length, 0);
});
test('一次登几件，各送一笔；换掉原来的、和原来一样的各说清楚', async () => {
  const both = parcelsOnly({ parcels: async (numbers) => numbers.filter((number) => number.startsWith('SYN-YD')).map((number) => ({ number, kind: 'DOCUMENT_NUMBER', parcel: `P-${number}`, shipmentRequestId: number }) as never), units: async () => null });
  const sent = answers({ outcome: 'ETA_FORMED' }, { outcome: 'ETA_REFRESHED' });
  const reading = await etaJob(etaDraft(), both).run(pressed);
  deepEqual([reading.done, reading.text], [true, '登好了 2 件，其中 1 件换掉了原来登的。']);
  deepEqual(sent.map(({ body }) => body.parcel), ['P-SYN-YD-1', 'P-SYN-YD-2']);
  answers({ outcome: 'ETA_EXISTING_RESULT' });
  match((await etaJob(etaDraft({ parcel: 'P1' }), both).run(pressed)).text, /没有再登/);
  answers({ outcome: 'SOMETHING_NEW' });
  equal((await etaJob(etaDraft({ parcel: 'P1' }), both).run(pressed)).done, false, '不认得的答复不当成登上了');
  answers({ outcome: 'ETA_EXISTING_SUPERSEDED' });
  equal((await etaJob(etaDraft({ parcel: 'P1' }), both).run(pressed)).done, false);
});

// ── 来源 ──

const rule: TimeRuleRecord = { version: 'V1', sourceTimeMeaning: 'EVENT_OCCURRENCE', anchor: 'OCCURRED_AT', offsetSeconds: 7200, recordedAt: pressed };
test('新登的规则一样都不替人选；改的带出现行，版本号往下排', async () => {
  const blank = ruleDraftOf('SYN-SRC');
  deepEqual([blank.meaning, blank.anchor, blank.shift, blank.version], ['', '', '', 'V1']);
  deepEqual(Object.keys(ruleIssues(blank)).sort(), ['anchor', 'meaning', 'shift']);
  const next = ruleDraftOf('SYN-SRC', rule);
  deepEqual([next.version, next.shift, offsetOf(next)], ['V2', 'later', 7200]);
  ok(ruleIssues(next, rule).meaning, '和现行一样的不登');
  deepEqual(ruleIssues({ ...next, shift: 'earlier' }, rule), {});
  equal(nextVersion('rule-09'), 'rule-10');
  equal(nextVersion('first'), 'first-2');
  const sent = answers({ outcome: 'CONTENT_CONFLICT' });
  equal((await ruleJob({ ...next, shift: 'earlier' }).run(pressed)).done, false);
  equal(sent[0].body.offsetSeconds, -7200);
  equal(ruleText(rule), '照它给的时间，再往后挪 2 小时');
  equal(ruleText({ anchor: 'RECEIVED_AT', offsetSeconds: 0 }), '照我们收到的时间');
});
test('接口九格都要填，没有默认；凭据变量名要带本公司那一截', async () => {
  const blank = endpointDraftOf('SYN-SRC', 'syn-tenant.01');
  equal(blank.credentialVar, 'IDP_PARCEL_TRACKING_SYN_TENANT_01__');
  deepEqual(Object.keys(endpointIssues(blank, 'syn-tenant.01')).sort(), ['assigner', 'batch', 'credentialVar', 'endpoint', 'every', 'kind', 'timeout', 'window']);
  const full = { ...blank, kind: 'USPS', assigner: 'C1', endpoint: 'https://example.invalid/tracking', credentialVar: `${credentialPrefix('syn-tenant.01')}USPS`, timeout: '10', every: { value: '1', unit: 'HOUR' }, window: { value: '30', unit: 'DAY' }, batch: '50' } as const;
  deepEqual(endpointIssues(full, 'syn-tenant.01'), {});
  ok(endpointIssues({ ...full, window: { value: '30', unit: 'MINUTE' } }, 'syn-tenant.01').window);
  ok(endpointIssues({ ...full, endpoint: 'http://example.invalid' }, 'syn-tenant.01').endpoint);
  const sent = answers({ outcome: 'ENDPOINT_REGISTERED' });
  equal((await endpointJob(full).run(pressed)).done, true);
  deepEqual([sent[0].body.timeoutMs, sent[0].body.pullIntervalSeconds, sent[0].body.pullWindowSeconds, sent[0].body.maxSubjectsPerBeat], [10000, 3600, 2592000, 50]);
  equal(connectorText({ kind: 'USPS', pullIntervalSeconds: 3600 }), '系统每 1 小时去 USPS 问一次');
});
test('来源按编码、承运商名字搜', () => {
  const rows = [{ source: 'SYN-A', pending: 0 }, { source: 'SYN-B', pending: 1, endpoint: { assigner: 'C1', kind: 'USPS' } }] as TrackingSourceRecord[];
  deepEqual(sourcesFor(rows, '甲', () => '甲承运').map(({ source }) => source), ['SYN-B']);
  equal(sourcesFor(rows, ' ', () => '').length, 2);
});
