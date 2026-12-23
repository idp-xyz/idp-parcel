// Covers: 登记口的一个答复怎么说——登上了不说话，同事先改过的说那一句，没等到答复的不说成没登上；发布以后几件怎么挨着办、断了留下哪几件。
import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { RegistrationResponseBody } from '../../components/registration';
import type { ApiResult } from '../catalogue-api';
import { newPublication, registrationIssue, settleJob, type AfterStep } from './publication-run';

const say = (answer: ApiResult<RegistrationResponseBody>) => registrationIssue(answer, '保存', '同事刚改过');
const answered = (outcome: string, cause?: string): ApiResult<RegistrationResponseBody> => ({ kind: 'outcome', status: 200, body: { outcome, cause } });

test('登上了、早就在册都算办成', () => {
  equal(say(answered('REGISTERED')), '');
  equal(say(answered('ALREADY_REGISTERED')), '');
});

test('册上已经有更新的一笔：内容冲突与只答一句修订号的，说的是同一件事', () => {
  equal(say(answered('CONTENT_CONFLICT')), '同事刚改过');
  equal(say(answered('NOT_ACCEPTED', '修订必须连续：册上最新为 2，收到 2')), '同事刚改过');
  equal(say(answered('NOT_ACCEPTED', '这笔授权已经撤销过了，不用再撤')), '这笔授权已经撤销过了，不用再撤');
});

test('没等到答复：说不确定，不说没登上', () => {
  equal(say({ kind: 'transport', message: 'SYN' }), '没等到答复，不确定保存成没成，请再试一次');
});

test('发布以后：互不相干的几件一件没成照办别的，只留没成的；要靠前一件的就停在前一件', async () => {
  const ran: string[] = [];
  const step = (left: string, issue: () => string, apart?: boolean): AfterStep => ({ doing: left, left, apart, run: async () => (ran.push(left), issue()) });
  let refused = true;
  const settle = async (after: AfterStep[]) => {
    ran.length = 0;
    const job = newPublication({ id: 'SYN', item: null, kind: 'SERVICE_PRODUCT', payload: () => { throw new Error('用不着'); }, startsAt: '2026-01-01T00:00:00Z', objectId: 'SYN-P', revises: '', fresh: '', after });
    return settleJob({ ...job, version: 'v3', stage: 'published' }, Date.parse('2026-03-01T00:00:00Z'), () => {});
  };
  const yields = [step('让 v1', () => (refused ? 'v1 收不了' : ''), true), step('让 v2', () => '', true)];
  const once = await settle(yields);
  deepEqual([ran, once.stage, once.issue, once.after.map((s) => s.left)], [['让 v1', '让 v2'], 'published', 'v1 收不了', ['让 v1']]);
  refused = false;
  const again = await settle(once.after as AfterStep[]);
  deepEqual([ran, again.stage, again.after], [['让 v1'], 'settled', []]);
  const broken = await settle([step('带渠道', () => '没带过来'), ...yields]);
  deepEqual([ran, broken.after.map((s) => s.left)], [['带渠道'], ['带渠道', '让 v1', '让 v2']], '渠道没带过来，旧版一个都不让');
});
