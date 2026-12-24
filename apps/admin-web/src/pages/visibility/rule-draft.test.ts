// Covers: 三页共用的「先改后登」：改动怎么记、版本号怎么接、哪一版在用、一步一步登
import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import type { ApiResult } from '../catalogue-api';
import type { RegistrationResponseBody } from '../../components/registration';
import { caughtUp, changesOf, dropped, fromTheStart, landedWith, mergeList, nextVersion, put, queued, refusal, runRules, sinceText, spanText, standingOf, withEdits, type EditState, type RuleProgress, type RuleStep } from './rule-draft';

const same = (a: string, b: string) => a === b;
const held = new Map([['A', '1'], ['B', '2']]);

const fresh = (base: ReadonlyMap<string, string> = held): EditState<string> => ({ base, version: 'V1', edits: new Map(), clashes: new Set(), sending: null });
const read = (rows: [string, string][], version = 'V2') => ({ held: new Map(rows), version });

test('改回原样的不算改；加一格、改一格、去掉一格都列得出来', () => {
  let state = put(fresh(), [['A', '9'], ['C', '3'], ['B', null]], same);
  deepEqual([...withEdits(state.base, state.edits)], [['A', '9'], ['C', '3']]);
  deepEqual(changesOf(state.base, state.edits, same).map((c) => [c.key, c.before, c.after]).sort(), [['A', '1', '9'], ['B', '2', undefined], ['C', undefined, '3']]);
  equal(dropped(state, ['A']).edits.size, 2);
  equal(dropped(state).edits.size, 0);
  state = put(state, [['A', '1'], ['C', null], ['B', '2']], same);
  equal(state.edits.size, 0);
});

test('册子重读：别人改了别的格不碰；恰好改成一样的不再算改；同一格改得不一样的留自己的、标出来', () => {
  const mine = put(fresh(), [['A', '9']], same);
  const beside = caughtUp(mine, read([['A', '1'], ['B', '7']]), same);
  deepEqual([[...withEdits(beside.base, beside.edits)], beside.clashes.size, beside.version], [[['A', '9'], ['B', '7']], 0, 'V2']);
  equal(caughtUp(mine, read([['A', '9'], ['B', '2']]), same).edits.size, 0);
  const crossed = caughtUp(mine, read([['A', '5'], ['B', '2']]), same);
  deepEqual([[...crossed.edits], [...crossed.clashes]], [[['A', '9']], ['A']]);
  // 再重读一遍还记着；人对着新的又定了一次，就不用再提。
  equal(caughtUp(crossed, read([['A', '5'], ['B', '2']]), same).clashes.size, 1);
  equal(put(crossed, [['A', '8']], same).clashes.size, 0);
  equal(dropped(crossed, ['A']).clashes.size, 0);
});

test('登上了、别人随后又改掉：早登过的那一处不会再冒出来', () => {
  const mine = put(fresh(), [['A', '9']], same);
  const after = caughtUp(mine, read([['A', '9'], ['B', '2']]), same);
  equal(caughtUp(after, read([['A', '1'], ['B', '2']], 'V3'), same).edits.size, 0);
  // 登上的那一版没来得及读到，下一次读到的已经是别人的：照送出去的那一份认。
  equal(caughtUp(landedWith(mine, mine.edits, 'V2', same), read([['A', '5'], ['B', '2']], 'V3'), same).edits.size, 0);
});

test('等答复的时候又改的几处，登上以后还留着', () => {
  const pressed = put(fresh(), [['A', '9'], ['B', '6']], same);
  let state: EditState<string> = { ...pressed, sending: pressed.edits };
  state = put(state, [['C', '3'], ['A', '1'], ['B', '7']], same);
  state = caughtUp(landedWith(state, pressed.edits, 'V2', same), read([['A', '9'], ['B', '6']]), same);
  deepEqual([...state.edits].sort(), [['A', '1'], ['B', '7'], ['C', '3']]);
  equal(state.clashes.size, 0);
  // 只补了怎么通知、没出新版的，照着改的还是原来那一版。
  equal(landedWith(fresh(), new Map(), '', same).version, 'V1');
});

test('一份名单两边各加各减都算；自己清空的、合到一个不剩的不替人定', () => {
  deepEqual(mergeList(['a', 'b'], ['a', 'b', 'x'], ['b', 'y'])?.to, ['b', 'y', 'x']);
  equal(mergeList(['a'], [], ['a', 'y']), null);
  equal(mergeList(['a', 'b'], ['a'], ['b']), null);
  const lists = { base: new Map([['K', ['a']]]), edits: new Map([['K', ['a', 'x']]]), clashes: new Set<string>(), sending: null } as EditState<readonly string[]>;
  const met = caughtUp(lists, { held: new Map([['K', ['a', 'y']]]) }, (one, other) => one.join() === other.join(), mergeList);
  deepEqual([met.edits.get('K'), met.clashes.size], [['a', 'y', 'x'], 0]);
});

test('排着两版将来的：说清改的是最晚那一版', () => {
  const of = (version: string, effectiveFrom: string) => ({ version, effectiveFrom, approvedBy: 'S' });
  const [one, two, three] = [of('V1', '2026-01-01T00:00:00Z'), of('V2', '2027-01-01T00:00:00Z'), of('V3', '2027-02-01T00:00:00Z')];
  const at = Date.parse('2026-12-20T00:00:00Z');
  equal(queued(standingOf([one], at)), '');
  match(queued(standingOf([one, two], at)), /V2 定在.*改的都是它$/);
  match(queued(standingOf([one, two, three], at)), /V2 定在.*改的都是 V3$/);
});

test('版本号接着最近一版末尾的数字排，撞上用过的往后让', () => {
  equal(nextVersion(undefined, []), 'V1');
  equal(nextVersion(undefined, ['V1']), 'V2');
  equal(nextVersion('SYN-MAP-V9', []), 'SYN-MAP-V10');
  equal(nextVersion('SYN-2026-009', ['SYN-2026-010']), 'SYN-2026-011');
  equal(nextVersion('首版', []), '首版-V2');
});

test('哪一版在用、哪一版排着、最近是哪一版', () => {
  const versions = [
    { version: 'V2', effectiveFrom: '2026-12-01T00:00:00Z', effectiveTo: '2027-01-01T00:00:00Z', approvedBy: 'S' },
    { version: 'V1', effectiveFrom: '2026-01-01T00:00:00Z', effectiveTo: '2026-12-01T00:00:00Z', approvedBy: 'S' },
    { version: 'V3', effectiveFrom: '2027-01-01T00:00:00Z', approvedBy: 'S' },
  ];
  const at = (iso: string) => Object.values(standingOf(versions, Date.parse(iso))).map((v) => v?.version ?? '');
  deepEqual(at('2026-12-20T00:00:00Z'), ['V2', 'V3', 'V3']);
  // 起点那一刻就算在用，终点那一刻起不算。
  deepEqual(at('2027-01-01T00:00:00Z'), ['V3', '', 'V3']);
  deepEqual(at('2025-01-01T00:00:00Z'), ['', 'V1', 'V3']);
  deepEqual(Object.values(standingOf([], 0)), [null, null, null]);
});

test('头一版写「从头算起」，别的写到分钟', () => {
  equal(sinceText(fromTheStart), '从头算起');
  equal(spanText('2026-12-01T00:00:00Z'), '2026-12-01 00:00 起');
  equal(spanText('2026-12-01T00:00:00Z', '2026-12-02T08:30:00Z'), '2026-12-01 00:00 起，到 2026-12-02 08:30');
});

const answered = (body: object): ApiResult<RegistrationResponseBody> => ({ kind: 'outcome', status: 201, body }) as unknown as ApiResult<RegistrationResponseBody>;
const lost = { kind: 'noAnswer' } as unknown as ApiResult<RegistrationResponseBody>;
const step = (key: string, answers: ApiResult<RegistrationResponseBody>[], there: boolean | null = false) => {
  const calls: string[] = [];
  const it: RuleStep = { what: key, key, post: async () => (calls.push('post'), answers.shift() ?? answered({ outcome: 'REGISTERED' })), landed: async () => (calls.push('landed'), there) };
  return { it, calls };
};

test('一步一步登：停下的再按一次从那一步接着，登过的不再登', async () => {
  const progress: RuleProgress = new Map();
  const [a, b] = [step('甲', []), step('乙', [answered({ outcome: 'REFUSED', refusalReason: 'REPLACED_VERSION_STALE' })])];
  match(await runRules([a.it, b.it], progress), /^乙：/);
  equal(await runRules([a.it, b.it], progress), '');
  deepEqual([a.calls, b.calls], [['post'], ['post', 'post']]);
});

test('登到一半关了表单选「停下」，后面的几步不再登', async () => {
  const [a, b] = [step('甲', []), step('乙', [])];
  equal(await runRules([a.it, b.it], new Map(), () => !a.calls.length), '停下了');
  deepEqual([a.calls, b.calls], [['post'], []]);
});

test('没等到答复的再按一次先去查：登上了就算，没登上重送，查不到停下', async () => {
  const landed = step('甲', [lost], true);
  let progress: RuleProgress = new Map();
  match(await runRules([landed.it], progress), /./);
  equal(await runRules([landed.it], progress), '');
  deepEqual(landed.calls, ['post', 'landed']);
  const absent = step('甲', [lost], false);
  progress = new Map();
  await runRules([absent.it], progress);
  equal(await runRules([absent.it], progress), '');
  deepEqual(absent.calls, ['post', 'landed', 'post']);
  const unknown = step('甲', [lost], null);
  progress = new Map();
  await runRules([unknown.it], progress);
  match(await runRules([unknown.it], progress), /还没查到/);
  deepEqual(unknown.calls, ['post', 'landed']);
});

test('没登上的原因说中文，这一步自己有说法的照自己的说', () => {
  equal(refusal({ outcome: 'REGISTERED' } as RegistrationResponseBody), '');
  const refused = { outcome: 'REFUSED', refusalReason: 'VERSION_NOT_OVERWRITABLE' } as unknown as RegistrationResponseBody;
  match(refusal(refused), /版本号/);
  equal(refusal(refused, { VERSION_NOT_OVERWRITABLE: '已经有了' }), '已经有了');
});
