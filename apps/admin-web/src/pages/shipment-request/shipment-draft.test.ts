import { afterEach, test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import { cancelJobs, completeJob, directionJobs, itemJob, redirectJob, rejectJob, releaseJob, reviewedJob, runShipmentJobs, withdrawJob, type Settled, type ShipmentJob } from './shipment-draft';
import type { PostIntakeDispositionRequestRow, PostIntakeManualItemRow } from './api';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

interface Sent {
  path: string;
  body: Record<string, unknown>;
}
/** 按次序答；答一个字符串就是断网。 */
function answering(...answers: ({ status?: number; body: unknown } | 'down')[]): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ path: String(input), body: init?.body ? JSON.parse(String(init.body)) : {} });
    const next = answers.shift();
    if (!next || next === 'down') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return sent;
}
const run = (jobs: ShipmentJob[], landed = new Map<string, Settled>(), at = '2026-08-05T00:00:00.000Z') => runShipmentJobs(jobs, at, landed).then((stopped) => ({ stopped, landed }));
const request = { shipmentRequestId: 'SHR-SYN-1', submissionVersionId: 'SHR-SYN-1/v1' };
const stop = (parcelId: string, currentVersion = 0): PostIntakeDispositionRequestRow => ({ parcelId, requestKey: `RK-${parcelId}`, origin: 'BOUNDARY_CROSSED_AT_REQUEST', recordedAt: '2026-08-01T00:00:00Z', currentVersion });

test('几件一起取消：断在半路只接着办剩下的，没答复的那件沿用原来的时刻', async () => {
  const instruction = { reason: ' 客户不寄了 ', original: ' SYN-MAIL-1 ' };
  const jobs = cancelJobs('SHR-SYN-1', ['DPCL-A', 'DPCL-B'], (id) => id, instruction);
  const first = answering({ status: 201, body: { outcome: 'PARCEL_CANCELLED' } }, 'down');
  const { stopped, landed } = await run(jobs);
  match(stopped, /再按一次接着办/);
  equal(first.length, 2);
  const again = answering({ body: { outcome: 'DISPOSITION_PENDING' } });
  const { stopped: done } = await run(jobs, landed, '2026-08-05T01:00:00.000Z');
  equal(done, '');
  deepEqual(again.map((s) => s.body.parcelId), ['DPCL-B']);
  equal(again[0].body.requestedAt, first[1].body.requestedAt);
  deepEqual([...landed.values()].map((s) => s.done), [true, true]);
  match(landed.get('cancel|DPCL-B')!.text, /已经收寄，取消不了/);
});

test('没登录、没授予的明明白白没收；先前没等到答复的那一次，还是说不准', async () => {
  const jobs = cancelJobs('SHR-SYN-1', ['DPCL-A'], (id) => id, { reason: '不寄了', original: 'SYN-1' });
  const denied = { status: 403, body: { error: { code: 'OPERATOR_NOT_GRANTED' } } };
  const expired = { status: 401, body: { error: { code: 'OPERATOR_CREDENTIAL_REJECTED' } } };
  const unsure = (landed: Map<string, Settled>) => [...landed.values()].map((each) => [each.done, !!each.unsure]);
  answering(denied);
  const fresh = await run(jobs);
  match(fresh.stopped, /没有办这件事的权限/);
  deepEqual(unsure(fresh.landed), [[false, false]]);
  answering('down', expired);
  const { landed } = await run(jobs);
  deepEqual(unsure(landed), [[false, true]]);
  match((await run(jobs, landed)).stopped, /登录过期/);
  deepEqual(unsure(landed), [[false, true]]);
  const other = cancelJobs('SHR-SYN-1', ['DPCL-A'], (id) => id, { reason: '换了个说法', original: 'SYN-1' });
  answering(denied);
  await run(other, landed);
  deepEqual(unsure(landed), [[false, false]]);
});

test('取消成立而通知没发出去：原样再交一次就是重发；还没发出去的不算办成，下一次接着发', async () => {
  const jobs = cancelJobs('SHR-SYN-1', ['DPCL-A'], (id) => id, { reason: '不寄了', original: 'SYN-1' });
  const stuck = { body: { outcome: 'PARCEL_CANCELLED', cancellationId: 'C-1', handoffReference: 'H-1' } };
  const resent = answering(stuck, { body: { outcome: 'EXISTING_RESULT', cancellationId: 'C-1' } });
  deepEqual([...(await run(jobs)).landed.values()].map((s) => [s.done, s.text]), [[true, '取消了，不再寄送']]);
  deepEqual(resent[0].body, resent[1].body);
  answering(stuck, { body: { ...stuck.body, outcome: 'EXISTING_RESULT' } });
  const { landed } = await run(jobs);
  equal(landed.get('cancel|DPCL-A')!.done, false);
  match(landed.get('cancel|DPCL-A')!.text, /取消成立了，只是通知还没发出去/);
});

test('几件一起办时报到第几件；办成过的不再数进去', async () => {
  const at: number[] = [];
  const jobs = cancelJobs('SHR-SYN-1', ['DPCL-A', 'DPCL-B'], (id) => id, { reason: '不寄了', original: 'SYN-1' });
  answering({ body: { outcome: 'PARCEL_CANCELLED' } }, { body: { outcome: 'PARCEL_CANCELLED' } });
  await runShipmentJobs(jobs, '2026-08-05T00:00:00.000Z', new Map(), () => true, (n) => at.push(n));
  deepEqual(at, [1, 2]);
});

test('处置要办的事已经登过：照册上那一份说，一样的算办好，不一样的说清是什么', async () => {
  const item: PostIntakeManualItemRow = { parcelId: 'DPCL-A', decisionVersion: 1, owner: 'NODE_OPERATIONS', action: 'LOAD_FOR_RETURN', direction: 'RETURN', decidedAt: '2026-08-01T00:00:00Z', currentVersion: 1, supersededByLaterDecision: false, whereabouts: [] };
  const kept = { body: { outcome: 'POST_INTAKE_MANUAL_ITEMS_LISTED', pendingCount: 0, truncated: false, items: [{ ...item, result: { outcome: 'UNABLE', note: 'SYN 已装车', handledBy: 'x', handledAt: '2026-08-02T00:00:00Z' } }] } };
  const clash = { status: 409, body: { code: 'POST_INTAKE_MANUAL_ITEM_RESULT_CONFLICT' } };
  const asked = answering(clash, kept);
  deepEqual([...(await run([itemJob(item, 'UNABLE', '另一种写法', '')])).landed.values()].map((s) => [s.done, s.text]), [[true, '之前已经登过办不了了，照那一次写的：SYN 已装车']]);
  equal(asked[1].path, '/post-intake-disposition-manual-items?parcel=DPCL-A');
  answering(clash, kept);
  deepEqual([...(await run([itemJob(item, 'HANDLED', '装好了', '')])).landed.values()].map((s) => [s.done, s.text]), [[false, '这一项已经登成了办不了（SYN 已装车），这次没有记。']]);
});

test('一件没让取消不拦后面的；换过原因的到运单上看它现在怎样', async () => {
  answering(
    { body: { outcome: 'CANCELLATION_REFUSED' } },
    { body: { outcome: 'REQUEST_CONFLICT' } },
    { body: { outcome: 'REQUEST_VIEW', request: { ...request, state: 'ACCEPTED', declaredParcels: [{ parcelId: 'DPCL-B', cancelledAt: '2026-08-01T00:00:00Z' }] } } },
  );
  const { stopped, landed } = await run(cancelJobs('SHR-SYN-1', ['DPCL-A', 'DPCL-B'], (id) => id, { reason: '不寄了', original: 'SYN-1' }));
  equal(stopped, '');
  deepEqual([...landed.values()].map((s) => [s.done, s.text]), [
    [false, '按现在的规则取消不了：没授权取消，或者承运商已经收件'],
    [true, '之前已经取消了'],
  ]);
});

test('几件一起定去向：各回应各的要求，只有改送带目的地；你打开以后又有人定过的不算办成', async () => {
  const jobs = directionJobs([stop('DPCL-A'), stop('DPCL-B', 2)], (id) => id, 'RETURN', '不该带', ' 客户要退 ');
  const sent = answering({ status: 201, body: { outcome: 'DECIDED', decision: { version: 1, direction: 'RETURN', ownerRequests: [{ owner: 'NODE_OPERATIONS', action: 'LOAD_FOR_RETURN' }] } } }, { body: { outcome: 'PREDECESSOR_MOVED' } });
  const { landed } = await run(jobs);
  deepEqual(sent.map((s) => s.body), [
    { parcel: 'DPCL-A', supersedes: 0, direction: 'RETURN', requestKey: 'RK-DPCL-A', basis: '客户要退' },
    { parcel: 'DPCL-B', supersedes: 2, direction: 'RETURN', requestKey: 'RK-DPCL-B', basis: '客户要退' },
  ]);
  const [first, second] = [...landed.values()];
  match(first.text, /定了退运，接着网点要退运装车/);
  equal(second.done, false);
  match(second.text, /又有人定过了/);
});

test('改去向照链上最新那一次接着定，不带客户的要求；登办完也认那一次', () => {
  const entry = (version: number, direction: string) => ({ version, supersedes: version - 1, direction, source: 'OPERATOR_INITIATED', decidedBy: 'x', basis: 'b', decidedAt: '2026-08-01T00:00:00Z' });
  const chain = [entry(1, 'RETURN'), entry(2, 'TERMINATE_SERVICE')];
  deepEqual(redirectJob('DPCL-A', chain, 'REDIRECT', ' 新地址 ', '改送').content, { parcel: 'DPCL-A', supersedes: 2, direction: 'REDIRECT', destination: '新地址', basis: '改送' });
  equal((completeJob('DPCL-A', chain, 'PARCEL_LOST', 'SYN-1', '2026-08-02T00:00:00Z').content as { dispositionVersion: number }).dispositionVersion, 2);
});

test('看过了、拒绝：已经有结果的照实说，之前就拒绝了的算办好', async () => {
  answering({ body: { outcome: 'TASK_ALREADY_CLOSED', decisionKind: 'ACCEPTED' } }, { body: { outcome: 'TASK_ALREADY_CLOSED', decisionKind: 'REJECTED' } }, { body: { outcome: 'VERSION_SUPERSEDED' } });
  const one = async (job: ShipmentJob) => [...(await run([job])).landed.values()][0];
  const accepted = await one(rejectJob(request, 'x'));
  equal(accepted.done, false);
  match(accepted.text, /已经有结果了（已受理）/);
  equal((await one(rejectJob(request, 'x'))).done, true);
  match((await one(reviewedJob(request, 'x'))).text, /新的一版/);
});

test('放钱：结算又没放的什么都没记；看不见的说清单上没有了，不露码', async () => {
  const row = { ...request, controlResultId: 'C1', customerAccountId: 'SYN-ACC', scopeRecorded: true, reason: 'X', recordedAt: '2026-08-01T00:00:00Z' };
  answering({ body: { outcome: 'RELEASE_REFUSED_AGAIN' } }, { status: 404, body: { code: 'SHIPMENT_REQUEST_NOT_VISIBLE' } });
  const first = [...(await run([releaseJob(row, 'RELEASE_AT_SETTLEMENT', '核过')])).landed.values()][0];
  equal(first.done, false);
  match(first.text, /什么都没记/);
  const second = [...(await run([releaseJob(row, 'MARK_HANDLED', '核过')])).landed.values()][0];
  match(second.text, /已经没有这一笔/);
});

test('撤回换过原因：运单已经撤回的算办好，还没撤成的叫人改回原来的原因', async () => {
  const job = withdrawJob('SHR-SYN-1', { reason: '改期', original: 'SYN-1' });
  answering({ body: { outcome: 'SOURCE_CONFLICT' } }, { body: { outcome: 'REQUEST_VIEW', request: { ...request, state: 'WITHDRAWN' } } });
  equal([...(await run([job])).landed.values()][0].done, true);
  answering({ body: { outcome: 'SOURCE_CONFLICT' } }, { body: { outcome: 'REQUEST_VIEW', request: { ...request, state: 'SUBMITTED' } } });
  match([...(await run([job])).landed.values()][0].text, /原因改回那一次/);
});

test('认不得的结果照实报出来，不当成办好了；登录过期整张停下', async () => {
  answering({ body: { outcome: 'SYN_NEW_OUTCOME' } });
  const unknown = await run([rejectJob(request, 'x')]);
  deepEqual([unknown.stopped, [...unknown.landed.values()][0].done], ['', false]);
  match([...unknown.landed.values()][0].text, /SYN_NEW_OUTCOME/);
  answering({ status: 401, body: { code: 'OPERATOR_CREDENTIAL_REJECTED' } });
  match((await run([rejectJob(request, 'x')])).stopped, /登录过期/);
});
