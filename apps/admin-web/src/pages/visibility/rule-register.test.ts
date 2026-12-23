// Covers: 整版登一本册：别人刚登过的停下、没等到答复的认得出自己那一版
import { afterEach, test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import { contentOf, registerVersion, type Pressed } from './rule-register';

const at = '2026-12-20T00:00:00.000Z';
const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});
const entries = [{ source: 'NODE_OPERATIONS', factKind: 'node-intake', milestone: 'PICKED_UP' }];
/** 册上现有几版；`answer` 是登记口怎么答，'lost' 是登上了而答复没回来。 */
function stub(rows: object[], answer: object | 'lost' = { outcome: 'REGISTERED' }) {
  const posts: Record<string, unknown>[] = [];
  globalThis.fetch = (async (_: unknown, init?: { method?: string; body?: string }) => {
    const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (init?.method !== 'POST') return json(200, { outcome: 'VISIBILITY_CATALOGUES_LISTED', kind: 'MILESTONE_MAPPING', catalogues: rows, page: { size: 200, next: null, total: rows.length } });
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    posts.push(body);
    if (answer === 'lost') {
      rows.push(body);
      throw new TypeError('断了');
    }
    return json(201, answer);
  }) as typeof fetch;
  return posts;
}
const row = (version: string, over: object = {}) => ({ version, effectiveFrom: '2026-01-01T00:00:00Z', approvedBy: 'S', entries, ...over });
const register = (pressed: { current: Pressed | null }, seen: string | undefined, over: object = {}) => registerVersion({ kind: 'MILESTONE_MAPPING', what: '状态归类', seen, entries, at, now: false, approvedBy: 'SYN-甲', pressed, ...over });

test('头一版排 V1，之后接着排', async () => {
  let posts = stub([]);
  deepEqual(await register({ current: null }, undefined), { issue: '', version: 'V1' });
  posts = stub([row('SYN-V1')]);
  equal((await register({ current: null }, 'SYN-V1')).version, 'SYN-V2');
  deepEqual(posts, [{ version: 'SYN-V2', approvedBy: 'SYN-甲', effectiveFrom: at, entries }]);
});

test('照着改的那一版后面有人登过新的：停下，不盖掉', async () => {
  const posts = stub([row('SYN-V1'), row('SYN-V2', { effectiveFrom: '2026-12-01T00:00:00Z' })]);
  match((await register({ current: null }, 'SYN-V1')).issue, /刚有人登了新的一版 SYN-V2/);
  equal(posts.length, 0);
});

test('没等到答复再按：同样的内容认出来不再登；改过的接在自己那一版后面', async () => {
  const pressed = { current: null as Pressed | null };
  const rows: object[] = [row('SYN-V1')];
  stub(rows, 'lost');
  match((await register(pressed, 'SYN-V1')).issue, /./);
  let posts = stub(rows);
  deepEqual(await register(pressed, 'SYN-V1'), { issue: '', version: 'SYN-V2' });
  equal(posts.length, 0);
  posts = stub(rows);
  equal((await register(pressed, 'SYN-V1', { entries: [{ ...entries[0], milestone: 'DEPARTED' }] })).version, 'SYN-V3');
  equal(posts.length, 1);
});

test('没等到答复、改了起用时间再按：登上的还是上一次的时间，照实说', async () => {
  const pressed = { current: null as Pressed | null };
  const rows: object[] = [row('SYN-V1')];
  stub(rows, 'lost');
  await register(pressed, 'SYN-V1');
  const posts = stub(rows);
  const later = await register(pressed, 'SYN-V1', { at: '2027-03-01T00:00:00.000Z' });
  match(later.note ?? '', /SYN-V2，2026-12-20 00:00 起/);
  equal(posts.length, 0);
  // 两次都选马上：已经在用了，不算有出入。
  equal((await register(pressed, 'SYN-V1', { at: new Date().toISOString(), now: true })).note, undefined);
});

test('自己那一版后面又有人登过：内容一样也停下', async () => {
  const pressed = { current: { version: 'SYN-V2', content: contentOf(entries), approvedBy: 'SYN-甲' } };
  stub([row('SYN-V1'), row('SYN-V2', { effectiveFrom: '2026-12-01T00:00:00Z', approvedBy: 'SYN-甲' }), row('SYN-V3', { effectiveFrom: '2026-12-02T00:00:00Z', approvedBy: 'SYN-乙' })]);
  match((await register(pressed, 'SYN-V1')).issue, /SYN-V3/);
  // 页面重读过、对着那一版看过了，再登就接在它后面。
  equal((await register(pressed, 'SYN-V3')).version, 'SYN-V4');
});

test('服务端没收的说清楚，不当成登过', async () => {
  const pressed = { current: null as Pressed | null };
  stub([row('SYN-V1')], { outcome: 'REFUSED', refusalReason: 'VERSION_OVERLAPS_EXISTING' });
  match((await register(pressed, 'SYN-V1')).issue, /[一-龥]/);
  equal(pressed.current, null);
});

test('几格的次序、几条的次序都不算内容', () => {
  equal(contentOf([{ a: 1, b: 2 }, { a: 3 }]), contentOf([{ a: 3 }, { b: 2, a: 1 }]));
});
