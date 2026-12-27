import { afterEach, test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { manualConsolidationDecision } from '../operator-grants';
import type { ParcelNumberMatch } from '../shipment-request/api';
import { runShipmentJobs, type Settled, type ShipmentJob } from '../shipment-request/shipment-draft';
import { bagSteps, closeBagJob, openBagJob, packJob, packLineIssues, sealJob, slipIssues, takeOutJob, unsealJob, type BagSlip } from './bag-draft';
import type { HandlingUnit } from './handling-units';
import { findPackGoods, type PackGoods, type PackReaders } from './pack-goods';
import type { ConsolidationUnitRecord } from './records-api';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
/** 依次答这几份；记下送了什么。 */
function answering(...bodies: object[]) {
  const sent: Record<string, unknown>[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    equal(String(input), '/node-operations/manual-consolidation-work');
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(JSON.stringify(bodies[Math.min(sent.length, bodies.length) - 1]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return sent;
}
const pressed = '2026-12-27T03:00:00Z';
const slip: BagSlip = { performedBy: ' 装袋员甲 ', slip: ' SYN-SLIP-1 ', at: '' };
const run = (job: ShipmentJob) => job.run(pressed);

const unit = (tag: string, rest: Partial<HandlingUnit> & { mark?: string } = {}): HandlingUnit =>
  ({ unit: tag, nextStep: 'NONE', waitingSince: '', receivedAt: '', control: { node: 'SYN-NODE-1', kind: 'NODE_INTAKE', establishedAt: '' }, measured: 0, heads: [{ externalMark: rest.mark, candidates: [], serviceMarkers: [] }], ...rest }) as unknown as HandlingUnit;
const bagRow = (unitId: string, rest: Partial<ConsolidationUnitRecord> = {}): ConsolidationUnitRecord => ({ unitId, asset: unitId, phase: 'OPEN', memberCount: 0, sealCount: 0, openedSourceId: 'SYN-W', openedBy: '甲', ...rest });
/** 照生产读口的筛法答：点名的标签与包裹原词相等，q 是包含。 */
function readers({ parcels = [], units = [], bags = [] }: { parcels?: ParcelNumberMatch[]; units?: HandlingUnit[]; bags?: ConsolidationUnitRecord[] }): PackReaders {
  return {
    parcels: (numbers) => Promise.resolve(parcels.filter((each) => numbers.includes(each.number))),
    units: (conditions) => {
      const { unit: tags, parcel } = conditions.filters ?? {};
      return Promise.resolve(units.filter((each) => (tags ? tags.includes(each.unit) : parcel ? parcel.includes(each.parcel ?? '') : each.heads.some((head) => head.externalMark?.includes(conditions.q ?? '')))));
    },
    bags: (number) => Promise.resolve(bags.filter((each) => each.unitId.includes(number))),
  };
}
const parcel = (number: string, id: string, rest: Partial<ParcelNumberMatch> = {}): ParcelNumberMatch => ({ number, kind: 'CUSTOMER_PARCEL_NUMBER', parcel: id, shipmentRequestId: 'SYN-SR', documentNumber: `SYN-NO-${id}`, ...rest });
const textOf = (goods: PackGoods | undefined) => (goods?.kind === 'wrong' ? goods.text : '');

test('装袋认货：内部标签、货上的号、包裹对得上的号都认成收货时那一件，没认出来的照货上的号找', async () => {
  const read = readers({
    parcels: [parcel('SYN-CUST-1', 'SYN-P-1'), parcel('SYN-NO-SYN-P-1', 'SYN-P-1', { kind: 'DOCUMENT_NUMBER' })],
    units: [unit('SYN-HU-1', { parcel: 'SYN-P-1' }), unit('SYN-HU-2', { mark: 'SYN-MARK-2' }), unit('SYN-HU-3', { mark: 'SYN-MARK-22' })],
  });
  const found = await findPackGoods([' SYN-HU-1', 'SYN-CUST-1', 'SYN-NO-SYN-P-1', 'SYN-MARK-2', ''], 'SYN-BAG-1', read);
  deepEqual(found?.get('SYN-HU-1'), { kind: 'goods', member: 'SYN-HU-1', note: '运单 SYN-NO-SYN-P-1' });
  deepEqual(found?.get('SYN-CUST-1'), { kind: 'goods', member: 'SYN-HU-1', note: '运单 SYN-NO-SYN-P-1' });
  deepEqual(found?.get('SYN-NO-SYN-P-1'), { kind: 'goods', member: 'SYN-HU-1', note: '' });
  deepEqual(found?.get('SYN-MARK-2'), { kind: 'goods', member: 'SYN-HU-2', note: '还没认出来是谁的', warn: true });
  equal(found?.size, 4);
  // 只扫了内部标签的，也说得出是哪张运单、取消了没有。
  const tagged = readers({ parcels: [parcel('SYN-P-7', 'SYN-P-7', { kind: 'PARCEL_ID', cancelled: true })], units: [unit('SYN-HU-7', { parcel: 'SYN-P-7' })] });
  deepEqual((await findPackGoods(['SYN-HU-7'], '', tagged))?.get('SYN-HU-7'), { kind: 'goods', member: 'SYN-HU-7', note: '运单 SYN-NO-SYN-P-7 · 运单已经取消了', warn: true });
});

test('装不进去的，动手之前就说为什么', async () => {
  const read = readers({
    parcels: [parcel('SYN-C-NOT-HERE', 'SYN-P-9'), parcel('SYN-C-TWO', 'SYN-P-1'), parcel('SYN-C-TWO', 'SYN-P-2'), parcel('SYN-C-BACK', 'SYN-P-4'), parcel('SYN-C-GONE', 'SYN-P-5', { cancelled: true })],
    units: [
      unit('SYN-HU-1', { parcel: 'SYN-P-1' }),
      unit('SYN-HU-2', { parcel: 'SYN-P-2' }),
      unit('SYN-HU-IN', { containedIn: 'SYN-BAG-1' }),
      unit('SYN-HU-OTHER', { containedIn: 'SYN-BAG-2' }),
      unit('SYN-HU-4-OLD', { parcel: 'SYN-P-4', control: { node: 'N', kind: 'NODE_INTAKE', establishedAt: '', releasedAt: '2026-12-01T00:00:00Z' } }),
      unit('SYN-HU-4', { parcel: 'SYN-P-4' }),
      unit('SYN-HU-5', { parcel: 'SYN-P-5', control: { node: 'N', kind: 'NODE_INTAKE', establishedAt: '', releasedAt: '2026-12-01T00:00:00Z' } }),
    ],
    bags: [bagRow('SYN-BAG-1'), bagRow('SYN-SMALL'), bagRow('SYN-SMALL-OLD', { phase: 'CLOSED' })],
  });
  const found = await findPackGoods(['SYN-NOTHING', 'SYN-C-NOT-HERE', 'SYN-C-TWO', 'SYN-HU-IN', 'SYN-HU-OTHER', 'SYN-C-BACK', 'SYN-C-GONE', 'SYN-BAG-1', 'SYN-SMALL', 'SYN-SMALL-OLD'], 'SYN-BAG-1', read);
  match(textOf(found?.get('SYN-NOTHING')), /没有收过这个号的货/);
  match(textOf(found?.get('SYN-C-NOT-HERE')), /还没收进网点/);
  match(textOf(found?.get('SYN-C-TWO')), /对上 2 件/);
  match(textOf(found?.get('SYN-HU-IN')), /已经在这个袋子里/);
  match(textOf(found?.get('SYN-HU-OTHER')), /装在 SYN-BAG-2 里/);
  match(textOf(found?.get('SYN-BAG-1')), /袋子自己的号/);
  match(textOf(found?.get('SYN-SMALL-OLD')), /拆完关掉/);
  // 交出去又收回来的认还在手上的那一件；只剩交出去的、运单取消的照样能登，只是提醒。
  deepEqual(found?.get('SYN-C-BACK'), { kind: 'goods', member: 'SYN-HU-4', note: '运单 SYN-NO-SYN-P-4' });
  deepEqual(found?.get('SYN-C-GONE'), { kind: 'goods', member: 'SYN-HU-5', note: '运单 SYN-NO-SYN-P-5 · 册上这件已经交出去了 · 运单已经取消了', warn: true });
  deepEqual(found?.get('SYN-SMALL'), { kind: 'goods', member: 'SYN-SMALL', note: '一个小袋子', nested: true });
});

test('一个号对上几件的，不挑收到的、认出来的那一件：贴着同一个号还没认出来的、同一票里还没收到的都算', async () => {
  const read = readers({
    parcels: [parcel('SYN-MARK-1', 'SYN-P-1'), parcel('SYN-NO-3', 'SYN-P-31'), parcel('SYN-NO-3', 'SYN-P-32'), parcel('SYN-NO-3', 'SYN-P-33'), parcel('SYN-P-31', 'SYN-P-31')],
    units: [unit('SYN-HU-1', { parcel: 'SYN-P-1', mark: 'SYN-MARK-1' }), unit('SYN-HU-9', { mark: 'SYN-MARK-1' }), unit('SYN-HU-31', { parcel: 'SYN-P-31' })],
  });
  const found = await findPackGoods(['SYN-MARK-1', 'SYN-HU-1', 'SYN-NO-3', 'SYN-HU-31', 'SYN-P-31'], '', read);
  match(textOf(found?.get('SYN-MARK-1')), /对上 2 件货/);
  match(textOf(found?.get('SYN-NO-3')), /对着 3 件货，收到的只有 1 件/);
  deepEqual(['SYN-HU-1', 'SYN-HU-31', 'SYN-P-31'].map((number) => found?.get(number)?.kind), ['goods', 'goods', 'goods']);
});

test('有一口没读到就是没读到，不说成没有这件货', async () => {
  const all = readers({ units: [unit('SYN-HU-1')] });
  for (const broken of ['parcels', 'units', 'bags'] as const) equal(await findPackGoods(['SYN-X'], '', { ...all, [broken]: () => Promise.resolve(null) }), null);
});

test('装袋表单：同一个号、认成同一件货的只装一次；登上了的那几行不再挑错', () => {
  const lines = ['SYN-A', '', 'SYN-A', 'SYN-B', 'SYN-C'].map((mark, at) => ({ id: String(at), mark }));
  const known = new Map<string, PackGoods>([['SYN-A', { kind: 'goods', member: 'SYN-HU-1', note: '' }], ['SYN-B', { kind: 'goods', member: 'SYN-HU-1', note: '' }], ['SYN-C', { kind: 'wrong', text: '没有收过' }]]);
  deepEqual([...packLineIssues(lines, known)], [['2', '和上面一件是同一件货'], ['3', '和上面一件是同一件货'], ['4', '没有收过']]);
  deepEqual([...packLineIssues(lines, known, ({ id }) => id !== '4')], [['4', '没有收过']]);
  deepEqual(slipIssues({ performedBy: ' ', slip: '', at: '' }), { performedBy: '填动手的那个人', slip: '填装袋单的编号' });
});

test('一个袋子接着能办什么：跟着封没封、里面有没有货走；没有授予的一样都不给', () => {
  const may = (decision: string): boolean => decision === manualConsolidationDecision;
  const steps = (phase: string, memberCount: number, allowed = may) => bagSteps({ phase, memberCount }, allowed).map(({ step }) => step);
  deepEqual(steps('OPEN', 0), ['pack', 'close']);
  deepEqual(steps('OPEN', 3), ['seal', 'pack', 'takeOut', 'close']);
  deepEqual(steps('SEALED', 3), ['unseal']);
  deepEqual(steps('CLOSED', 0), []);
  deepEqual(steps('OPEN', 3, () => false), []);
});

test('六步各送自己的格；装袋单号既是凭据也是原件，没填时间按按下去那一刻', async () => {
  const common = { unit: 'SYN-BAG-1', performedBy: '装袋员甲', originalDocument: 'SYN-SLIP-1', occurredAt: pressed };
  for (const [job, outcome, body] of [
    [openBagJob('1', ' SYN-BAG-1 ', '', slip), 'OPENED', { sourceId: 'MANUAL-BAG-1', action: 'OPEN_UNIT', asset: 'SYN-BAG-1' }],
    [openBagJob('1', 'SYN-BAG-1', ' SYN-CAGE-7 ', slip), 'OPENED', { sourceId: 'MANUAL-BAG-1', action: 'OPEN_UNIT', asset: 'SYN-CAGE-7' }],
    [packJob({ id: '2', mark: 'SYN-MARK' }, 'SYN-BAG-1', 'SYN-HU-1', slip), 'MEMBER_ADDED', { sourceId: 'MANUAL-BAG-2', action: 'ADD_MEMBER', member: 'SYN-HU-1' }],
    [takeOutJob('3', 'SYN-BAG-1', 'SYN-HU-1', '运单 X', slip), 'MEMBER_REMOVED', { sourceId: 'MANUAL-BAG-3', action: 'REMOVE_MEMBER', member: 'SYN-HU-1' }],
    [sealJob('4', 'SYN-BAG-1', ' SYN-SEAL ', slip), 'SEALED', { sourceId: 'MANUAL-BAG-4', action: 'SEAL_UNIT', seal: 'SYN-SEAL', basis: 'SYN-SLIP-1' }],
    [unsealJob('5', 'SYN-BAG-1', ' 到站分拣 ', slip), 'UNSEALED', { sourceId: 'MANUAL-BAG-5', action: 'UNSEAL_UNIT', basis: '到站分拣' }],
    [closeBagJob('6', 'SYN-BAG-1', '', slip), 'CLOSED', { sourceId: 'MANUAL-BAG-6', action: 'CLOSE_UNIT' }],
    [closeBagJob('6', 'SYN-BAG-1', '整袋交走', slip), 'CLOSED', { sourceId: 'MANUAL-BAG-6', action: 'CLOSE_UNIT', basis: '整袋交走' }],
  ] as const) {
    const sent = answering({ outcome, unit: { unitId: 'SYN-BAG-1', phase: 'OPEN', memberCount: 2 } });
    ok((await run(job)).done, outcome);
    deepEqual(sent, [{ ...body, ...common }]);
  }
});

test('牌号开过了就停下，一件都不装进别人那一袋；换了牌号再按才接着装', async () => {
  const landed = new Map<string, Settled>();
  const pack = (bag: string) => [openBagJob('o', bag, '', slip), packJob({ id: '1', mark: 'SYN-A' }, bag, 'SYN-HU-1', slip)];
  let sent = answering({ outcome: 'EXISTING', unit: { unitId: 'SYN-BAG-1', phase: 'SEALED', memberCount: 5 } });
  match(await runShipmentJobs(pack('SYN-BAG-1'), pressed, landed), /已经开过了/);
  equal(sent.length, 1);
  ok(!landed.get('bag/o')?.unsure);
  sent = answering({ outcome: 'OPENED' }, { outcome: 'MEMBER_ADDED' });
  equal(await runShipmentJobs(pack('SYN-BAG-9'), pressed, landed), '');
  deepEqual(sent.map(({ action, unit: bag }) => [action, bag]), [['OPEN_UNIT', 'SYN-BAG-9'], ['ADD_MEMBER', 'SYN-BAG-9']]);
});

test('装进去的照样记着，可要人留意的说出来；装在别处的说在哪一袋', async () => {
  const pack = packJob({ id: '1', mark: 'SYN-A' }, 'SYN-BAG-1', 'SYN-HU-1', slip);
  const said = async (body: object) => {
    answering(body);
    return run(pack);
  };
  const basis = (identity: string, serviceResult: object) => ({ outcome: 'MEMBER_ADDED', directionalBasis: { identity: { answer: identity }, serviceResult } });
  deepEqual(await said(basis('ESTABLISHED', { answer: 'ESTABLISHED' })), { done: true, text: '装进去了。' });
  match((await said(basis('ESTABLISHED', { answer: 'MISSING', reasons: ['CANCELLED'] }))).text, /运单已经取消/);
  match((await said(basis('ESTABLISHED', { answer: 'MISSING', reasons: ['FINAL'] }))).text, /服务已经结束/);
  match((await said(basis('MISSING', { answer: 'NOT_JUDGED' }))).text, /还没认出来/);
  answering(basis('MISSING', { answer: 'NOT_JUDGED' }));
  equal((await run(packJob({ id: '1', mark: 'SYN-SMALL' }, 'SYN-BAG-1', 'SYN-SMALL', slip, true))).text, '装进去了。');
  const elsewhere = await said({ outcome: 'MEMBER_ELSEWHERE_CONTAINED', elsewhere: 'SYN-BAG-2' });
  ok(!elsewhere.done && /SYN-BAG-2/.test(elsewhere.text));
});

test('时间比前一步早：说前一步是什么时候；单上只写到分、和前一步同一分钟的，照前一步那一刻登', async () => {
  const early = { outcome: 'EARLIER_THAN_PRECEDING_STEP', notBefore: '2026-12-27T02:50:40Z' };
  let sent = answering(early);
  const refused = await run(takeOutJob('3', 'SYN-BAG-1', 'SYN-HU-1', '', { ...slip, at: '2026-12-27T02:20:00Z' }));
  ok(!refused.done && /前一步是 .*改成那以后/.test(refused.text), refused.text);
  equal(sent.length, 1);
  sent = answering(early, { outcome: 'MEMBER_REMOVED' });
  ok((await run(takeOutJob('3', 'SYN-BAG-1', 'SYN-HU-1', '', { ...slip, at: '2026-12-27T02:50:00Z' }))).done);
  deepEqual(sent.map(({ occurredAt }) => occurredAt), ['2026-12-27T02:50:00Z', '2026-12-27T02:50:40Z']);
});
