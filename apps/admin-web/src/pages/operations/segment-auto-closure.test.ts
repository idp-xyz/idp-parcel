import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import type { ApiResult } from '../catalogue-api';
import {
  autoClosureDueAt,
  autoClosureNote,
  dueSegmentCount,
  quietHoursProblem,
  quietHoursText,
  segmentAutoClosureAnswerOf,
  segmentAutoClosureLabel,
  segmentAutoClosureStateOf,
  type SegmentAutoClosureRegistrationBody,
} from './segment-auto-closure';
import type { SegmentAutoClosureRuleRecord, SegmentBodyByRegistry } from './segment-records';

const rule = (version: number, quietHours?: number): SegmentAutoClosureRuleRecord => ({
  version,
  enabled: quietHours !== undefined,
  ...(quietHours === undefined ? {} : { quietHours }),
  registeredBy: 'https://id.syn.example/dex#SYN-OPERATOR-01',
  recordedAt: '2026-12-01T00:00:00Z',
});

const listed = (rules: SegmentAutoClosureRuleRecord[]) =>
  ({ kind: 'outcome', body: { outcome: 'SEGMENT_AUTO_CLOSURE_RULES_LISTED', rules, page: { next: null } } }) as unknown as ApiResult<
    SegmentBodyByRegistry['segment-auto-closure-rule']
  >;

// Covers: 第一行是此刻生效的那一版——停用之后不把停用之前的时长当成还开着；没登记过版次是 0；读不到不说成没开。
test('此刻的规则取最近一版，读不到另说', () => {
  const on = segmentAutoClosureStateOf(listed([rule(2, 72), rule(1, 24)]));
  assert.deepEqual([on.known, on.version, on.quietHours], [true, 2, 72]);
  assert.equal(segmentAutoClosureLabel(on), '自动关段：离段满 72 小时');

  const stopped = segmentAutoClosureStateOf(listed([rule(3), rule(2, 72)]));
  assert.deepEqual([stopped.version, stopped.quietHours], [3, undefined]);
  assert.equal(segmentAutoClosureLabel(stopped), '自动关段：没开');

  assert.equal(segmentAutoClosureStateOf(listed([])).version, 0);
  for (const unread of [null, { kind: 'transport', message: '' } as ApiResult<never>]) {
    const state = segmentAutoClosureStateOf(unread);
    assert.equal(state.known, false);
    assert.equal(segmentAutoClosureLabel(state), '自动关段');
  }
});

test('时长只收一年以内的整小时', () => {
  for (const typed of ['1', ' 72 ', '8760']) assert.equal(quietHoursProblem(typed), null, typed);
  for (const typed of ['', '0', '8761', '1.5', '-3', '三天']) assert.notEqual(quietHoursProblem(typed), null, typed);
  assert.equal(quietHoursText(72), '72 小时（3 天）');
  assert.equal(quietHoursText(36), '36 小时');
});

// Covers: 说不出从哪一刻起等的段（货全部改判失效）系统不关，数「会关几段」时不算，单据页上也不说几时自动关。
test('会关几段与几时关，按离段时刻算', () => {
  const now = Date.parse('2026-12-10T00:00:00Z');
  const rows = [{ awaitingClosureSince: '2026-12-07T00:00:00Z' }, { awaitingClosureSince: '2026-12-07T00:00:01Z' }, {}];
  assert.equal(dueSegmentCount(rows, 72, now), 1);
  assert.equal(autoClosureDueAt('2026-12-07T00:00:00Z', 72), '2026-12-10T00:00:00.000Z');
  assert.equal(autoClosureDueAt('2026-12-07T00:00:00Z', undefined), undefined);
  assert.equal(autoClosureDueAt(undefined, 72), undefined);
  const note = (dueAt: string | undefined) => autoClosureNote(dueAt, now, (instant) => instant);
  assert.equal(note('2026-12-10T00:00:01Z'), '；最早 2026-12-10T00:00:01Z 自动关');
  assert.equal(note('2026-12-09T00:00:00Z'), '；已满自动关段的时长，稍后自动关');
  assert.equal(note(undefined), '');
});

const answered = (body: SegmentAutoClosureRegistrationBody) => segmentAutoClosureAnswerOf({ kind: 'outcome', body } as ApiResult<SegmentAutoClosureRegistrationBody>);

// Covers: 别人先改了这一格也要重读，人手里那份旧了；未受理照读口给的缘由说；没有授予说清要哪一种。
test('登记的各种答复各说各的', () => {
  const landed = answered({ outcome: 'AUTO_CLOSURE_RULE_REGISTERED', rule: rule(1, 72) });
  assert.deepEqual([landed.reread, landed.tone], [true, 'success']);
  assert.match(landed.words, /离段满 72 小时（3 天）自动关/);
  assert.match(answered({ outcome: 'AUTO_CLOSURE_RULE_REGISTERED', rule: rule(2) }).words, /已停用/);

  const raced = answered({ outcome: 'AUTO_CLOSURE_RULE_CHANGED_MEANWHILE', rule: rule(2, 48) });
  assert.equal(raced.reread, true);
  assert.match(raced.words, /48 小时.*没有生效/);

  const refused = answered({ outcome: 'INPUT_NOT_ACCEPTED', cause: '停用时不填时长', field: 'quietHours' });
  assert.deepEqual([refused.reread, refused.words], [false, '没有受理：停用时不填时长。']);

  const ungranted = segmentAutoClosureAnswerOf({ kind: 'callerProblem', status: 403, code: 'OPERATOR_NOT_GRANTED' } as ApiResult<SegmentAutoClosureRegistrationBody>);
  assert.match(ungranted.words, /运段关闭/);
});
