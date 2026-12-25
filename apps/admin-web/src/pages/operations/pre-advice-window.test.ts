import { afterEach, test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { windowAt, windowIssues, windowJob, windowText, type PreAdviceWindow } from './pre-advice-window';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
function answering(...bodies: object[]) {
  const asked: { url: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(bodies[asked.length - 1]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return asked;
}
const row = (over: Partial<PreAdviceWindow> = {}): PreAdviceWindow => ({ leadMinutes: 1440, graceMinutes: 360, effectiveFrom: '2026-12-01T00:00:00Z', basis: 'SYN-BASIS', registeredAt: '2026-12-01T00:00:00Z', ...over });
const now = Date.parse('2026-12-24T00:00:00Z');
const draft = { lead: '24', grace: '1.5', from: '', basis: '说好的' };

test('此刻照哪一条：没到起算的、收过口的都不算；两头各说各的', () => {
  const closed = row({ effectiveFrom: '2026-11-01T00:00:00Z', closure: { closedAt: '2026-12-01T00:00:00Z', basis: '', registeredAt: '' } });
  const standing = row();
  equal(windowAt([row({ effectiveFrom: '2027-01-01T00:00:00Z' }), standing, closed], now), standing);
  equal(windowAt([closed], now), undefined);
  equal(windowText(row({ leadMinutes: 1530 })), '早到 1 天 1 小时 30 分钟以内、晚到 6 小时以内');
  equal(windowText(row({ graceMinutes: 0 })), '早到 1 天以内、不能晚到');
});

test('两个时长按小时填，零也要写出来；起算不能压在以前定过的上面', () => {
  deepEqual(windowIssues(draft, [], now), {});
  deepEqual(Object.keys(windowIssues({ lead: '', grace: 'a', from: '', basis: ' ' }, [], now)), ['lead', 'grace', 'basis']);
  deepEqual(windowIssues({ ...draft, grace: '0' }, [row()], now), {});
  deepEqual(Object.keys(windowIssues({ ...draft, from: '2026-12-01T00:00:00Z' }, [row()], now)), ['from']);
  const closed = row({ closure: { closedAt: '2026-12-10T00:00:00Z', basis: '', registeredAt: '' } });
  deepEqual(windowIssues({ ...draft, from: '2026-12-10T00:00:00Z' }, [closed], now), {});
  deepEqual(Object.keys(windowIssues({ ...draft, from: '2026-12-09T00:00:00Z' }, [closed], now)), ['from']);
});

test('先收还开着的那一条，再登新的；收的那一步没成就不登新的', async () => {
  const pressed = '2026-12-24T03:00:00Z';
  const asked = answering({ outcome: 'PRE_ADVICE_WINDOW_CLOSED', window: row() }, { outcome: 'PRE_ADVICE_WINDOW_REGISTERED', window: row() });
  equal((await windowJob(draft, [row()]).run(pressed)).done, true);
  deepEqual(asked, [
    { url: '/node-operations-pre-advice-window-closures', body: { windowEffectiveFrom: '2026-12-01T00:00:00Z', closedAt: pressed, basis: '说好的' } },
    { url: '/node-operations-pre-advice-window-registrations', body: { leadMinutes: 1440, graceMinutes: 90, basis: '说好的', effectiveFrom: pressed } },
  ]);
  const first = answering({ outcome: 'PRE_ADVICE_WINDOW_REGISTERED', window: row() });
  await windowJob({ ...draft, from: '2026-12-20T00:00:00Z' }, []).run(pressed);
  deepEqual(first.map(({ url }) => url), ['/node-operations-pre-advice-window-registrations']);
  // 往前补一段：后面已经定过的不动，新的只管到它起算。
  const before = answering({ outcome: 'PRE_ADVICE_WINDOW_REGISTERED', window: row() });
  await windowJob({ ...draft, from: '2026-11-20T00:00:00Z' }, [row()]).run(pressed);
  deepEqual(before.map(({ body }) => body), [{ leadMinutes: 1440, graceMinutes: 90, basis: '说好的', effectiveFrom: '2026-11-20T00:00:00Z', effectiveUntil: '2026-12-01T00:00:00Z' }]);
  // 同事先收在了别的时刻：不接着登，叫人重看。
  const lost = answering({ outcome: 'EXISTING_PRE_ADVICE_WINDOW_CLOSURE', window: row({ closure: { closedAt: '2026-12-23T00:00:00Z', basis: '', registeredAt: '' } }) });
  const told = await windowJob(draft, [row()]).run(pressed);
  deepEqual([told.done, told.over, lost.length], [false, true, 1]);
  // 断了再按：上回已经收在这一刻，接着登新的。
  const resumed = answering({ outcome: 'EXISTING_PRE_ADVICE_WINDOW_CLOSURE', window: row({ closure: { closedAt: pressed, basis: '', registeredAt: '' } }) }, { outcome: 'PRE_ADVICE_WINDOW_REGISTERED', window: row() });
  equal((await windowJob(draft, [row()]).run(pressed)).done, true);
  equal(resumed.length, 2);
});
