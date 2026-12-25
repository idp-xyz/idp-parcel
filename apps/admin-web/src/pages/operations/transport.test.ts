import { afterEach, test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { dispatchTaskDecision, manualTransportFactDecision, segmentAdoptionDecision, segmentClosureDecision } from '../operator-grants';
import type { ActualFulfillmentSegmentRecord } from './segment-records';
import { migrateTransportHash, transportHash, transportPlaceOf } from './transport-address';
import { adoptJob, agreementOf, agreementValue, dispatchIssues, dispatchJob, handoverIssues, handoverJob, handoverReading, handoverRequest, nodeSide, ownJob, partySide, releaseJob, resultIssues, resultJobs, resultRun, type HandoverDraft, type ResultDraft } from './transport-draft';
import { answerable, bookingPill, carrierWords, commissionLines, commissionLook, commissionPill, costWords, deliverer, deliveryNext, deliveryPill, documentLook, documentPill, otherSignings, segmentLook, segmentNote, segmentStep, sheetPill, taskText } from './transport-queues';
import type { DeliveryStandingRecord } from './transport-registers';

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
const pressed = '2026-09-11T02:00:00Z';
const nameOf = (object: string) => `单${object}`;

// ── 地址 ──

test('点名一队就到它所在的那种看法；班次与订舱里的几段各叫得出名字', () => {
  deepEqual(transportPlaceOf(transportHash({ task: 'sign' })), { show: 'deliveries', section: null, task: 'sign' });
  deepEqual(transportPlaceOf(transportHash({ task: 'uncosted' })), { show: 'commissions', section: null, task: 'uncosted' });
  deepEqual(transportPlaceOf(transportHash({ show: 'bookings' })), { show: 'schedules', section: 'bookings', task: '' });
  deepEqual(transportPlaceOf('#/transport-fulfillment-review?show=没有这种'), { show: 'segments', section: null, task: '' });
  equal(transportHash({ show: 'segments' }), '#/transport-fulfillment-review');
});

test('并进来的运输段页：带着段号的打开那一段，带着检索词的照样检索，别页的不动', () => {
  equal(migrateTransportHash('#/transport-segments'), '#/transport-fulfillment-review');
  equal(migrateTransportHash('#/transport-segments/SYN%252FSEG'), '#/transport-fulfillment-review?open=SYN%2FSEG');
  equal(migrateTransportHash('#/transport-segments?q=SYN-P1'), '#/transport-fulfillment-review?q=SYN-P1');
  equal(migrateTransportHash('#/transport-segments/%E0%A4%A'), '#/transport-fulfillment-review?open=%25E0%25A4%25A');
  equal(migrateTransportHash('#/route-plans?q=SYN'), '#/route-plans?q=SYN');
});

// ── 运输段 ──

const segment = (extra: Partial<ActualFulfillmentSegmentRecord>): ActualFulfillmentSegmentRecord => ({
  segment: 'SYN-SEG-01',
  serviceAction: 'LINEHAUL',
  establishedAt: pressed,
  standing: 'IN_CONTROL',
  objectCount: 3,
  inControl: 3,
  carrierStanding: 'IDENTIFIED',
  adoptionStanding: 'ADOPTED',
  ...(extra as object),
}) as ActualFulfillmentSegmentRecord;
const all = () => true;
const only = (...held: string[]) => (decision: string) => held.includes(decision);

// Covers: 两样都轮到的先定谁来运，站在等关那一队时给关段；没有授予的说等谁，不给按钮。
test('一段轮到做什么：先定谁来运，再关段；没有授予的只说等同事', () => {
  const both = segment({ standing: 'AWAITING_CLOSURE', adoptionStanding: 'NOT_ADOPTED', inControl: 0 });
  equal(segmentStep(both, all)?.act, 'adopt');
  equal(segmentStep(both, all, 'close')?.act, 'close');
  equal(segmentStep(both, only(segmentAdoptionDecision), 'close')?.act, undefined);
  equal(segmentStep(both, only(segmentClosureDecision))?.act, undefined);
  equal(segmentStep(segment({}), all), null);
  const left = segment({ standing: 'AWAITING_CLOSURE', inControl: 0, awaitingClosureSince: pressed });
  equal(segmentStep(left, all, '', 72), null);
  equal(segmentStep(left, all, 'close', 72)?.act, 'close');
  equal(segmentStep({ ...left, awaitingClosureSince: undefined }, all, '', 72)?.act, 'close');
});

test('段现在怎样下面那一句：还有几件在路上，几时自动关', () => {
  const at = () => '几点';
  equal(segmentNote(segment({ inControl: 1 }), { now: 0, at }), '3 件里还有 1 件');
  const left = segment({ standing: 'AWAITING_CLOSURE', inControl: 0, awaitingClosureSince: '2026-09-11T02:00:00Z' });
  equal(segmentNote(left, { now: 0, at }), '3 件');
  equal(segmentNote(left, { quietHours: 24, now: Date.parse('2026-09-11T03:00:00Z'), at }), '几点 自动关');
  equal(segmentNote(left, { quietHours: 24, now: Date.parse('2026-09-13T03:00:00Z'), at }), '稍后自动关');
  equal(segmentNote(segment({ standing: 'CLOSED', closedByRule: true } as never), { now: 0, at }), '3 件，自动关的');
  deepEqual(carrierWords({ carrierStanding: 'NOT_FORMED' }, nameOf), { name: '说不准', unsure: '还没有收寄证据' });
  deepEqual(carrierWords({ carrierStanding: 'NOT_FORMED', handedTo: 'A' }, nameOf), { name: '单A', unsure: '还没有收寄证据' });
});

test('认到了包裹就只按货点名，不和字面搜并着问', () => {
  const found = { term: 'YD0001', parcels: ['DPCL-1'] };
  const look = segmentLook(found, new Map(), { task: 'adopt', kind: '' });
  equal(look.q, undefined);
  deepEqual(look.filters?.object, ['DPCL-1']);
  deepEqual(look.filters?.adoptionStanding, ['NOT_ADOPTED']);
  deepEqual(look.filters?.goods, ['PRESENT']);
  const nobody = { term: '', parcels: [] };
  equal(segmentLook(nobody, new Map(), { task: 'close', kind: '' }).filters?.departure, undefined);
  deepEqual(segmentLook(nobody, new Map(), { task: 'close', kind: '', closesByItself: true }).filters?.departure, ['NONE']);
});

// ── 派送 ──

const row = (extra: Partial<DeliveryStandingRecord>): DeliveryStandingRecord => ({ object: 'P1', nextStep: 'RECORD_RESULT', waitingSince: pressed, updatedAt: pressed, attempts: 0, ...extra });
const task = { task: 'T1', state: 'OPEN', place: 'DPR-1', windowFrom: '2026-09-11T01:00:00Z', windowTo: '2026-09-11T09:00:00Z', conditions: '本人签收', openedAt: pressed, openedBy: 'SYN-OP' };

test('一件货派送到哪一步、轮到谁', () => {
  equal(deliveryPill(row({ nextStep: 'OPEN_TASK', pending: { segment: 'S1', missing: ['DELIVERY_WINDOW'], firstAnsweredAt: pressed, lastAskedAt: pressed } })).note, '缺派送时间');
  equal(deliveryNext(row({ nextStep: 'SIGN' }), all)?.act, 'sign');
  equal(deliveryNext(row({ nextStep: 'REDELIVER' }), only(manualTransportFactDecision))?.act, undefined);
  equal(deliveryNext(row({ nextStep: 'REDELIVER' }), only(dispatchTaskDecision))?.act, 'again');
  equal(deliveryNext(row({ nextStep: 'NONE' }), all), null);
  equal(deliveryPill(row({ nextStep: 'NONE', left: { kind: 'NEXT_HANDOVER', at: pressed } })).pill.label, '转给别家了');
  equal(taskText.sign.text(null), '没登签收的');
});

const result: ResultDraft = { id: 'ID', by: 'SYN-PARTY-01', at: '', slip: 'SLIP-1', method: 'HAND', recipient: '合成收件人', lines: { P2: { outcome: 'WRONG_ADDRESS', why: '' } } };
test('没送到的要写原因；全没送到的不要签收人', () => {
  deepEqual([...resultIssues(result, ['P1', 'P2']).lines], ['P2']);
  const none = resultIssues({ ...result, recipient: '', method: '', lines: { P2: { outcome: 'WRONG_ADDRESS', why: '门牌不对' } } }, ['P2']);
  equal(none.recipient, undefined);
  equal(none.lines.size, 0);
});

// Covers: 同一项派送任务里的几件合成一次派送；只有妥投的登签收；派送结果没登上时签收不送。
test('一张签收单：同一任务合成一次派送，妥投的接着登签收，结果没登上就不送签收', async () => {
  const draft: ResultDraft = { ...result, lines: { P2: { outcome: 'WRONG_ADDRESS', why: '门牌不对' } } };
  const goods = [row({ object: 'P1', task }), row({ object: 'P2', task })];
  const jobs = resultJobs(goods, draft, resultRun(), nameOf);
  deepEqual(jobs.map((job) => job.key), ['attempt/T1', 'sign/P1']);
  const sent = answers({ outcome: 'DELIVERY_ATTEMPT_UNDECIDED' }, { outcome: 'ATTEMPT_RECORDED' }, { outcome: 'DELIVERY_REGISTERED' });
  equal((await jobs[0].run(pressed)).done, false);
  equal((await jobs[1].run(pressed)).done, false);
  equal(sent.length, 1);
  equal((await jobs[0].run(pressed)).done, true);
  equal((await jobs[1].run(pressed)).done, true);
  equal(sent.length, 3);
  equal(sent[0].body.attempt, sent[1].body.attempt);
  equal(sent[2].body.attempt, sent[1].body.attempt);
  deepEqual(sent[1].body.objects, [
    { object: 'P1', outcome: 'DELIVERED', occurredAt: pressed },
    { object: 'P2', outcome: 'WRONG_ADDRESS', basis: '门牌不对', occurredAt: pressed },
  ]);
});

test('派送时间的尾要晚于头', () => {
  const draft = { id: 'ID', kind: 'DELIVERY' as const, objects: ['P1'], numbers: '', place: 'DPR-1', from: task.windowFrom, to: task.windowFrom, conditions: '本人签收' };
  deepEqual(dispatchIssues(draft), { to: '要晚于最早的时间' });
  deepEqual(dispatchIssues({ ...draft, to: task.windowTo }), {});
});

// ── 交接 ──

const handover: HandoverDraft = { id: 'ID', numbers: 'A1', from: nodeSide('SYN-NODE-A'), to: partySide('SYN-PARTY-01'), onward: 'SYN-NODE-B', verdict: 'HANDED_OVER', basis: '', slip: ' HS-1 ', at: '', action: 'LINEHAUL', segment: '', planned: '', rule: '' };

// Covers: 交给承运商的新开一段、带上接着去哪；交进网点的不开段；没交成的只记原因。
test('交接单送什么：交给承运商开一段，交进网点不开段，没交成的写原因', () => {
  const carried = handoverRequest(handover);
  equal(carried.segment, 'SEG-ID');
  equal(carried.releasingNode, 'SYN-NODE-A');
  equal(carried.onwardNode, 'SYN-NODE-B');
  equal(carried.originalDocument, 'HS-1');
  equal(carried.basis, undefined);
  const into = handoverRequest({ ...handover, from: partySide('SYN-PARTY-01'), to: nodeSide('SYN-NODE-B') });
  equal(into.segment, undefined);
  equal(into.onwardNode, undefined);
  equal(into.receivingNode, 'SYN-NODE-B');
  const refused = handoverRequest({ ...handover, verdict: 'REFUSED', basis: '外箱破了' });
  equal(refused.segment, undefined);
  equal(refused.basis, '外箱破了');
  deepEqual(handoverIssues(handover), {});
  deepEqual(Object.keys(handoverIssues({ ...handover, numbers: '', to: handover.from, slip: '' })).sort(), ['numbers', 'slip', 'to']);
  equal(handoverIssues({ ...handover, action: '' }).action, '选交给它做什么');
});

test('一张单各件的答复合成一句：没登完的再按一次，没进段与海关没放行的点名说', () => {
  const landed = { object: 'P1', outcome: 'HANDOVER_REGISTERED' };
  match(handoverReading([landed, { object: 'P2', outcome: 'HANDOVER_UNDECIDED' }], 3, nameOf).text, /登了 1 件，还有 4 件没登完/);
  equal(handoverReading([landed], 0, nameOf).done, true);
  const outside = handoverReading([{ ...landed, segmentEntryRefusal: 'SEGMENT_CLOSED' }], 0, nameOf);
  equal(outside.done, false);
  match(outside.text, /单P1 没有算进这一段：这一段已经关了/);
  match(handoverReading([{ ...landed, gateReading: { answer: 'BLOCKED' } }], 0, nameOf).text, /海关还没有放行/);
});

// Covers: 断在中间又按一次、单上的几件先后变了：各项任务还用原来的派送编号，签收仍登在自己那一次上。
test('登了一半再按：派送编号跟着任务走，不挪给别的货', async () => {
  const other = { ...task, task: 'T2' };
  const goods = [row({ object: 'P1', task }), row({ object: 'P2', task: other })];
  const run = resultRun();
  const sent = answers({ outcome: 'ATTEMPT_RECORDED' }, { outcome: 'DELIVERY_REGISTERED' }, { outcome: 'DELIVERY_ATTEMPT_UNDECIDED' }, { outcome: 'ATTEMPT_RECORDED' }, { outcome: 'DELIVERY_REGISTERED' });
  const draft: ResultDraft = { ...result, lines: {} };
  for (const job of resultJobs(goods, draft, run, nameOf)) await job.run(pressed);
  const again = resultJobs([...goods].reverse(), draft, run, nameOf);
  deepEqual(again.map((job) => job.key), ['attempt/T2', 'sign/P2', 'attempt/T1', 'sign/P1']);
  equal((await again[0].run(pressed)).done, true);
  equal((await again[1].run(pressed)).done, true);
  deepEqual(sent.map(({ body }) => body.attempt), ['ATT-ID-1', 'ATT-ID-1', 'ATT-ID-2', 'ATT-ID-2', 'ATT-ID-2']);
});

// Covers: 头一次其实建成了、没等到答复；中间改过的没有存，不能说成建好了。
test('建任务断了再按：原来那一项和这次的一样才算建好，改过的说清楚没有存', async () => {
  const draft = { id: 'ID', kind: 'DELIVERY' as const, objects: ['P1', 'P2'], numbers: '', place: 'DPR-1', from: task.windowFrom, to: task.windowTo, conditions: '本人签收' };
  const opened = { outcome: 'DISPATCH_TASK_ALREADY_OPEN', objects: ['P2', 'P1'], place: 'DPR-1', windowFrom: '2026-09-11T09:00:00+08:00', windowTo: task.windowTo, conditions: '本人签收' };
  answers(opened);
  equal((await dispatchJob(draft, {} as never).run(pressed)).done, true);
  const changed = await dispatchJob({ ...draft, to: '2026-09-12T09:00:00Z' }, {} as never).run(pressed);
  equal(changed.done, false);
  equal(changed.over, true);
  match(changed.text, /后来改的没有存/);
});
test('照派送单抄号建任务：认全了才送，上门去收的照实送是哪一种', async () => {
  const draft = { id: 'ID', kind: 'PICKUP' as const, objects: [], numbers: 'A1', place: '合成仓', from: task.windowFrom, to: task.windowTo, conditions: '点清件数' };
  deepEqual(Object.keys(dispatchIssues({ ...draft, numbers: ' ' })), ['objects']);
  const readers = { parcels: async (numbers: string[]) => numbers.map((number) => ({ number, kind: 'CUSTOMER_REFERENCE', parcel: 'DPCL-1', shipmentRequestId: 'SR-1' })), units: async () => [] } as never;
  const sent = answers({ outcome: 'DISPATCH_TASK_OPENED' });
  match((await dispatchJob(draft, readers).run(pressed)).text, /上门揽收的任务建好了，1 件/);
  deepEqual([sent[0].body.kind, sent[0].body.objects], ['PICKUP', ['DPCL-1']]);
});

test('谁在派：换了承运商说现在这家，不说上一次去派的那家', () => {
  const attempt = { executedBy: 'SYN-OLD' } as never;
  equal(deliverer({ handedTo: 'SYN-NEW', attempt }), 'SYN-NEW');
  equal(deliverer({ attempt }), 'SYN-OLD');
});
test('以前签收过的：眼前这一份不算，别的货不算，改过的只说最后那一版', () => {
  const signing = (extra: object) => ({ object: 'P1', attempt: 'A1', version: 'V1', recipient: '甲', ...extra }) as never;
  const rows = [signing({}), signing({ version: 'V2', correctsVersion: 'V1' }), signing({ attempt: 'A2' }), signing({ object: 'P9', attempt: 'A9' })] as never[];
  deepEqual(otherSignings(rows, 'P1', { attempt: 'A2' }).map(({ attempt, version }) => `${attempt}@${version}`), ['A1@V2']);
  equal(otherSignings(rows, 'P1', undefined).length, 2);
});

test('认不全的号一件都不送', async () => {
  const sent = answers({ outcome: 'X' });
  const readers = { parcels: async () => new Map(), units: async () => [] } as never;
  const reading = await handoverJob(handover, readers).run(pressed);
  equal(reading.done, false);
  equal(sent.filter(({ url }) => url.includes('handover-manual-entries')).length, 0);
});
test('办完说到一件货，照单上写的号叫；认不得的答复不当成登上了', async () => {
  const readers = { parcels: async (numbers: string[]) => numbers.map((number) => ({ number, kind: 'CUSTOMER_REFERENCE', parcel: 'DPCL-1', shipmentRequestId: 'SR-1' })), units: async () => [] } as never;
  answers({ outcome: 'ENTRIES_PROCESSED', entries: [{ index: 0, object: 'DPCL-1', outcome: 'SOURCE_CONFLICT' }] });
  match((await handoverJob({ ...handover, numbers: 'SYN-BOX-7' }, readers).run(pressed)).text, /^SYN-BOX-7 刚才已经登过/);
  answers({ outcome: 'SOMETHING_NEW' });
  equal((await handoverJob({ ...handover, numbers: 'SYN-BOX-7' }, readers).run(pressed)).done, false);
});

// ── 委托与成本 ──

const commission = { commission: 'TC-1', documentNumber: 'WT-0001', provider: 'SYN-PARTY-01', agreementObject: 'SYN-AGR@A', agreementVersion: 'v1', members: ['DPCL-1'], submittedAt: pressed, cancelled: false };
test('协议与版本合成一格选，交的时候拆得回来', () => {
  deepEqual(agreementOf(agreementValue('SYN-AGR@A', 'v2')), { object: 'SYN-AGR@A', version: 'v2' });
});
test('委托用上了没有：在运的、运完了的、还没有段用它的各说各的', () => {
  const used = (...segments: { closed: boolean; inControl?: boolean }[]) => commissionPill(commissionLines([commission], segments.map((each, index) => ({ segment: `S${index}`, objects: [], occurrences: 0, commission: 'TC-1', ...each })))[0]).label;
  equal(used({ closed: false, inControl: true }, { closed: true, inControl: false }), '在运 1 段');
  equal(used({ closed: false, inControl: false }, { closed: true, inControl: false }), '2 段运完了');
  equal(used({ closed: false }), '在运 1 段');
  equal(used(), '还没有段用它');
});
test('委托到服务端去搜：认成了包裹的只点名那几件，写承运商名称的换成编号', () => {
  deepEqual(commissionLook({ term: 'YD0001', parcels: ['DPCL-1'] }, new Map()), { q: '', object: ['DPCL-1'] });
  equal(commissionLook({ term: '合成承运商', parcels: null }, new Map([['SYN-PARTY-01', '合成承运商']])).q, 'SYN-PARTY-01');
});
test('改过的总单不再说有效；筛一种状态只看没再改过的那一版', () => {
  equal(documentPill({ standing: 'IN_FORCE' }).label, '有效');
  equal(documentPill({ standing: 'IN_FORCE', revised: true }).label, '改过了');
  deepEqual(documentLook('', 'IN_FORCE').filters, { standing: ['IN_FORCE'], revision: ['LATEST'] });
  deepEqual(documentLook('999', ''), { q: '999', filters: {} });
});
test('这一段的供应商成本到哪了', () => {
  const found = (extra: object) => ({ segment: 'S1', objects: [], closed: false, occurrences: 0, ...extra });
  const head = (invalidated: boolean) => ({ occurrence: 'O', version: 'v', agreement: 'a', journey: 'j', objects: [], invalidated });
  equal(costWords(segment({}), found({ unformed: 'NOT_CONFIGURED' })), '没算出来：协议那一版没写运完怎么收费');
  equal(costWords(segment({}), found({ heads: [head(false), head(true)] })), '算出来 1 笔，作废了 1 笔等重算');
  equal(costWords(segment({}), found({ heads: [head(true)] })), '作废了 1 笔，等重算');
  equal(costWords(segment({ adoptionStanding: 'NOT_ADOPTED' }), undefined), '先定谁来运，才算得出供应商成本');
});
test('照委托与自己运各数各的代次：取消委托改成自己运，不带委托那一代', async () => {
  const sent = answers({ outcome: 'SELF_PERFORMANCE_DECLARED' }, { outcome: 'COMMISSION_ADOPTED' }, { outcome: 'COMMISSION_ADOPTED' });
  const segment = { segment: 'S1', name: '段', adoption: { generation: 2, withdrawn: true } };
  await ownJob(segment, '派车单').run(pressed);
  await adoptJob(segment, 'TC-1', 'SYN-PARTY-01').run(pressed);
  await adoptJob({ segment: 'S1', name: '段', own: { generation: 1, withdrawn: true } }, 'TC-1', 'SYN-PARTY-01').run(pressed);
  deepEqual(sent.map(({ body }) => body.afterGeneration), [undefined, 2, undefined]);
});
test('取消委托与取消自营各走各的一口', async () => {
  const sent = answers({ outcome: 'ADOPTION_WITHDRAWN' }, { outcome: 'SELF_PERFORMANCE_WITHDRAWN' });
  ok((await releaseJob('S1', { commission: 'TC-1', generation: 2 }).run(pressed)).done);
  ok((await releaseJob('S1', { own: true, generation: 1 }).run(pressed)).done);
  deepEqual(sent.map(({ url }) => url), ['/transport-fulfillment-segment-commission-adoption-withdrawals', '/transport-fulfillment-segment-self-performance-withdrawals']);
  equal('commission' in sent[1].body, false);
});

test('整张交接单与订舱的说法', () => {
  equal(sheetPill({ standing: 'REFUSED', refused: 1, pending: 0, objects: 3 }).label, '1 件拒收');
  equal(sheetPill({ standing: 'PENDING_CONFIRMATION', refused: 0, pending: 1, objects: 1 }).label, '对不上');
  equal(bookingPill({ standing: 'CONFIRMED', cancelledAt: pressed } as never).label, '取消了');
  equal(answerable({ standing: 'WAITLISTED' } as never), true);
  equal(answerable({ standing: 'WAITLISTED', cancelledAt: pressed } as never), false);
});
