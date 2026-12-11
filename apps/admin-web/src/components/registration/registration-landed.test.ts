import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { ApiResult } from '../../pages/catalogue-api';
import type { RegistrationResponseBody } from './RegistrationPanel';
import { answerWhileReloading, noticeRegistration, outcomeLanded, registeredFor, registrationLanded } from './registration-landed';

const answered = (status: number, body: RegistrationResponseBody): ApiResult<RegistrationResponseBody> => ({ kind: 'outcome', status, body });

// Covers: 落了的登记（新登、重放、把一件事登下了）才叫同页重读；未受理、冲突、拒绝、未决与没答成业务答案的都不叫。
test('新登与重放算落了：201 一律算，200 看答复码', () => {
  equal(registrationLanded(answered(201, { outcome: 'REGISTERED' })), true);
  for (const outcome of ['RECORDED', 'EXISTING', 'EXISTING_VERSION', 'ALREADY_REGISTERED', 'REPLAYED', 'DRAFT_REPLAYED', 'PUBLISHED_EFFECTIVE']) {
    equal(registrationLanded(answered(200, { outcome })), true, outcome);
  }
  // 把一件「没办成」的事登下了：答复码里有冲突、作废的词，可它收在登下了上。
  for (const outcome of ['IDENTITY_CONFLICT_RECORDED', 'INVALIDATION_RECORDED', 'OCCURRENCE_INVALIDATED', 'EXISTING_INVALIDATION']) {
    equal(outcomeLanded(outcome), true, outcome);
  }
});

test('未受理、冲突、拒绝、未决、找不到都不算；答复体带着拒绝的格也不算', () => {
  for (const outcome of [
    'INPUT_NOT_ACCEPTED',
    'CONTENT_CONFLICT',
    'VERSION_CONFLICT',
    'REFUSED',
    'UNDECIDED',
    'NOT_FOUND',
    'CURRENCY_NOT_ENABLED',
    'SETTLEMENT_MOMENT_UNCONFIGURED',
    'VOIDED_AT_CHANNEL_NOT_RECORDED',
    'CANNOT_START',
    'RESULT_UNCERTAIN',
  ]) {
    equal(registrationLanded(answered(200, { outcome })), false, outcome);
  }
  equal(registrationLanded(answered(200, { outcome: 'ACCEPTED', refusalReason: 'TIMEZONE_MISSING' })), false);
  equal(registrationLanded(answered(200, { outcome: 'ACCEPTED', field: 'currency' })), false);
  equal(registrationLanded(answered(200, { outcome: '' })), false);
});

test('没答成业务答案的不算', () => {
  equal(registrationLanded({ kind: 'callerProblem', status: 400, code: 'MALFORMED_REQUEST' }), false);
  equal(registrationLanded({ kind: 'noAnswer', status: 500, code: 'NO_ANSWER_FORMED' }), false);
  equal(registrationLanded({ kind: 'transport', message: '断了' }), false);
  equal(registrationLanded({ kind: 'outcome', status: 202, body: { outcome: 'RECORDED' } }), false);
});

// Covers: 面板上的钩子——落了先叫所在的范围、再调页面给的 onRegistered（带答复体）；没落谁也不叫。多册面板带上选中那一口的选册键，
// 那一口自己给的照调。
test('面板的钩子：落了叫范围与 onRegistered，没落谁也不叫；多册面板带选册键', () => {
  const calls: string[] = [];
  const scope = () => calls.push('scope');
  const onRegistered = (body: RegistrationResponseBody) => calls.push(`page:${body.outcome}`);
  equal(noticeRegistration(answered(201, { outcome: 'REGISTERED' }), scope, onRegistered), true);
  equal(noticeRegistration(answered(200, { outcome: 'INPUT_NOT_ACCEPTED', field: 'currency' }), scope, onRegistered), false);
  equal(noticeRegistration({ kind: 'transport', message: '断了' }, scope, onRegistered), false);
  equal(noticeRegistration(answered(200, { outcome: 'ALREADY_REGISTERED' }), scope), true);
  deepEqual(calls, ['scope', 'page:REGISTERED', 'scope']);

  const multi: string[] = [];
  registeredFor('settlement-account', (body) => multi.push(`own:${body.outcome}`), (id, body) => multi.push(`${id}:${body.outcome}`))({ outcome: 'RECORDED' });
  registeredFor('settlement-account', undefined, undefined)({ outcome: 'RECORDED' });
  deepEqual(multi, ['own:RECORDED', 'settlement-account:RECORDED']);
});

// Covers: 按 reloadKey 重问的读（不经 useCatalogueCursor 的那几处）——悄悄重读时垫着手上那份，按了重试回加载中，答回来就换新的。
test('按 reloadKey 重问的读：悄悄重读垫着旧的，重试不垫', () => {
  const before = { reloadKey: 0, answer: 'old' };
  equal(answerWhileReloading(before, 0, false), 'old');
  equal(answerWhileReloading(before, 1, true), 'old');
  equal(answerWhileReloading(before, 1, false), null);
  equal(answerWhileReloading({ reloadKey: 1, answer: 'new' }, 1, true), 'new');
  equal(answerWhileReloading(null, 0, true), null);
});
