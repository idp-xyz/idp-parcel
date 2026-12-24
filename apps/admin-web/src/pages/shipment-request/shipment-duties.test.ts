import { afterEach, test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { ShipmentRequestDetail } from './api';
import { parcelsAsked, readShipmentQueue, shipmentQueues } from './shipment-queues';
import { readShipmentDuties } from './use-shipment-duties';
import { stepWord } from './use-shipment-steps';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
/** 按路径答；没写的答空清单，写 null 的断网。 */
function serving(answers: Record<string, unknown>): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    const path = url.split('?')[0];
    if (answers[path] === null) throw new TypeError('fetch failed');
    const given = answers[path];
    const said = typeof given === 'function' ? given(new URL(url, 'http://syn').searchParams) : given;
    const empty = { page: { size: 200, next: null, total: 0 }, entries: [], requests: [], items: [], conflicts: [], refusals: [], objects: [], decisions: [] };
    return new Response(JSON.stringify({ outcome: 'ANY', ...empty, ...(said as object) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return urls;
}
const view = (over: Partial<ShipmentRequestDetail>): ShipmentRequestDetail => ({
  shipmentRequestId: 'SHR-SYN-1',
  customerAccountId: 'SYN-ACC-1',
  source: 'SYN',
  sourceRequestKey: 'SYN-KEY',
  state: 'SUBMITTED',
  submissionVersionId: 'SHR-SYN-1/v1',
  declaredParcelCount: 1,
  submittedAt: '2026-08-01T00:00:00Z',
  batchId: 'B',
  occurredAt: '2026-08-01T00:00:00Z',
  receivedAt: '2026-08-01T00:00:00Z',
  declaredParcels: [{ parcelId: 'DPCL-A' }],
  priorVersionCount: 0,
  acceptanceTask: { state: 'RUNNING' },
  ...over,
});
const caseOf = (waitingOn?: string) => ({ outcome: 'REVIEW_CASE', review: { completed: false, waitingOn }, recordedJudgments: { reachability: [] } });

test('没受理的一票只在一队里：在等谁照复核那一口现在的说法，别的票不混进来', async () => {
  serving({ '/acceptance-review-queue': caseOf('MANUAL_REVIEW') });
  deepEqual((await readShipmentDuties(view({}))).duties.map((d) => d.kind), ['review']);
  serving({ '/acceptance-review-queue': caseOf('CUSTOMER_SUPPLEMENT') });
  deepEqual((await readShipmentDuties(view({}))).duties.map((d) => d.kind), ['supplement']);
  serving({ '/acceptance-review-queue': caseOf(), '/stalled-acceptance-queue': { entries: [{ shipmentRequestId: 'SHR-SYN-1' }, { shipmentRequestId: 'SHR-OTHER' }] } });
  deepEqual((await readShipmentDuties(view({}))).duties.map((d) => d.kind), ['stalled']);
});

test('没读到的写出名字，不当成没有', async () => {
  serving({ '/acceptance-review-queue': null, '/control-release-refusals': null });
  const { duties, unread } = await readShipmentDuties(view({ acceptanceTask: { state: 'RUNNING', lastAttemptResumePath: 'OPERATOR_REGISTRATION' } }));
  deepEqual(duties.map((d) => d.kind), ['registration']);
  deepEqual(unread, ['复核记录', '占着的钱']);
});

test('已受理的：客户要停、要人去办、停在路上按包裹挑出来，定过去向的带上历次；走完的不再问停在路上', async () => {
  const decision = { version: 1, supersedes: 0, direction: 'RETURN', source: 'CUSTOMER_REQUEST', decidedBy: 'x', basis: 'b', decidedAt: '2026-08-01T00:00:00Z' };
  const urls = serving({
    '/post-intake-disposition-requests': { requests: [{ parcelId: 'DPCL-A', requestKey: 'R1' }, { parcelId: 'DPCL-OTHER', requestKey: 'R2' }] },
    '/post-intake-disposition-manual-items': { items: [{ parcelId: 'DPCL-B', decisionVersion: 1, owner: 'NODE_OPERATIONS', action: 'LOAD_FOR_RETURN' }] },
    '/post-intake-disposition-chains': { parcelId: 'DPCL-B', decisions: [decision] },
    '/stalled-transport-objects': { objects: [{ kind: 'NO_NEWS_FROM_CARRIER', object: 'DPCL-A', since: 'x' }, { kind: 'DELIVERY_TASK_NOT_FORMED', object: 'DPCL-A', since: 'x' }] },
  });
  const accepted = view({
    state: 'ACCEPTED',
    declaredParcels: [
      { parcelId: 'DPCL-A', stopRequestedAt: '2026-08-01T00:00:00Z' },
      { parcelId: 'DPCL-B', disposition: { direction: 'RETURN', version: 1, decidedAt: '2026-08-01T00:00:00Z' } },
    ],
  });
  const found = await readShipmentDuties(accepted);
  deepEqual(found.duties.map((d) => d.kind), ['stop', 'items', 'goods']);
  deepEqual(found.chains.map((c) => c.parcelId), ['DPCL-B']);
  ok(!urls.some((url) => url.startsWith('/acceptance-review-queue')));
  const later = serving({});
  await readShipmentDuties({ ...accepted, completion: { state: 'COMPLETED', finalized: 2, cancelled: 0, delivered: 2, total: 2 } });
  ok(!later.some((url) => url.startsWith('/stalled-transport-objects')));
});

test('要人去办的登了办不了：那一项连同原因跟着去向一起摆出来', async () => {
  const decision = { version: 1, supersedes: 0, direction: 'INTERCEPT', source: 'CUSTOMER_REQUEST', decidedBy: 'x', basis: 'b', decidedAt: '2026-08-01T00:00:00Z' };
  const item = { parcelId: 'DPCL-A', decisionVersion: 1, owner: 'NODE_OPERATIONS', action: 'HOLD_AT_CONTROL' };
  serving({
    '/post-intake-disposition-chains': { parcelId: 'DPCL-A', decisions: [decision] },
    '/post-intake-disposition-manual-items': (asked: URLSearchParams) => (asked.has('parcel') ? { items: [{ ...item, result: { outcome: 'UNABLE', note: 'SYN 已装车' } }, { ...item, action: 'LOAD_FOR_RETURN' }] } : { items: [] }),
  });
  const { chains } = await readShipmentDuties(view({ state: 'ACCEPTED', declaredParcels: [{ parcelId: 'DPCL-A', disposition: { direction: 'INTERCEPT', version: 1, decidedAt: '2026-08-01T00:00:00Z' } }] }));
  deepEqual(chains[0].results.map((each) => [each.action, each.result?.note]), [['HOLD_AT_CONTROL', 'SYN 已装车']]);
});

test('停在路上：一票几件的逐件问，件数多的整册读到末页再认；哪一件都不漏', async () => {
  const stuck = (object: string) => ({ kind: 'NO_NEWS_FROM_CARRIER', object, since: '2026-08-01T00:00:00Z' });
  const few = serving({ '/stalled-transport-objects': (asked: URLSearchParams) => ({ objects: [stuck(asked.get('q')!)] }) });
  const answer = await shipmentQueues.goods.load(parcelsAsked(['DPCL-A', 'DPCL-B']));
  equal(answer.kind, 'outcome');
  deepEqual(answer.kind === 'outcome' && shipmentQueues.goods.dutiesOf(answer.body).map((duty) => (duty.kind === 'goods' ? duty.row.object : '')), ['DPCL-A', 'DPCL-B']);
  equal(few.length, 2);
  const many = Array.from({ length: 30 }, (_, n) => ({ parcelId: `DPCL-${n}` }));
  const read = serving({
    '/stalled-transport-objects': (asked: URLSearchParams) =>
      asked.get('after') === 'c2' ? { objects: [stuck('DPCL-29')], page: { size: 200, next: null, total: 2 } } : { objects: [stuck('DPCL-OTHER')], page: { size: 200, next: 'c2', total: 2 } },
  });
  const { duties } = await readShipmentDuties(view({ state: 'ACCEPTED', declaredParcels: many }));
  deepEqual(duties.map((duty) => (duty.kind === 'goods' ? duty.row.object : '')), ['DPCL-29']);
  equal(read.filter((url) => url.startsWith('/stalled-transport-objects')).length, 2);
});

test('等客户补、缺登记两队从运单列表按在等谁筛，提交最早的在前；读不到不报 0', async () => {
  const urls = serving({ '/shipment-request-views': { requests: [view({ waitingSince: '2026-08-02T00:00:00Z' })], page: { size: 200, next: null, total: 9 } } });
  deepEqual(await readShipmentQueue('supplement'), { kind: 'count', total: 9, since: ['2026-08-02T00:00:00Z'] });
  equal(urls[0], '/shipment-request-views?sort=submittedAt&waitingOn=CUSTOMER_SUPPLEMENT');
  await shipmentQueues.registration.load({ q: 'SYN' }, 'c1');
  equal(urls[1], '/shipment-request-views?sort=submittedAt&waitingOn=OPERATOR_REGISTRATION&q=SYN&after=c1');
  serving({ '/shipment-request-views': null });
  equal((await readShipmentQueue('supplement')).kind, 'unavailable');
});

test('走到哪一步：都在同一步的带时刻，走散了的各写几件，走得最靠后的在前；还没有动态的不写', () => {
  const at = (parcel: string, milestone: string | undefined, occurredAt: string) =>
    ({ parcel, version: 'PV-1', derivedAt: occurredAt, entries: milestone ? [{ source: 'TRANSPORT_FULFILLMENT', fact: `F-${parcel}`, factVersion: '1', milestone, occurredAt }] : [] }) as unknown as Parameters<typeof stepWord>[0][number];
  equal(stepWord([at('A', undefined, '')]), '');
  ok(/^\S+ \d\d-\d\d /.test(stepWord([at('A', 'IN_TRANSIT', '2026-08-01T00:00:00Z'), at('B', 'IN_TRANSIT', '2026-08-02T00:00:00Z')])));
  const apart = stepWord([at('A', 'IN_TRANSIT', '2026-08-01T00:00:00Z'), at('B', 'DELIVERED', '2026-08-03T00:00:00Z'), at('C', 'IN_TRANSIT', '2026-08-02T00:00:00Z')]);
  ok(/^\S+ 1 件、\S+ 2 件$/.test(apart), apart);
});
