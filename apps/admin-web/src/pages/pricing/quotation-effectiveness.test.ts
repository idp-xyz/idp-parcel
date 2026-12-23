// Covers: 客户接受以后要走的几步怎么摆：差在哪一步、前面的算办好、后面的还没轮到；发布规则怎么说。
import { test } from 'node:test';
import { deepEqual, match } from 'node:assert/strict';
import { quotationPublicationRequirementText, stepsOf } from './quotation-effectiveness';
import type { UseStanding, UseStep } from './quote-book';

const statesOf = (step: UseStep, more: Partial<UseStanding> = {}) => stepsOf({ use: { step, why: '', ...more } }).map((s) => s.state);

test('差在哪一步，前面的都办好了，后面的还没轮到', () => {
  deepEqual(statesOf('account'), ['done', 'now', 'wait', 'wait', 'wait']);
  deepEqual(statesOf('contract'), ['done', 'done', 'now', 'wait', 'wait']);
  deepEqual(statesOf('publish'), ['done', 'done', 'done', 'now', 'wait']);
  deepEqual(statesOf('stopped'), ['done', 'done', 'done', 'done', 'now']);
  deepEqual(statesOf('using'), ['done', 'done', 'done', 'done', 'done']);
  deepEqual(stepsOf({}), []);
});

test('等日子的分得清是等合同还是等价卡', () => {
  deepEqual(statesOf('later'), ['done', 'done', 'done', 'done', 'now']);
  deepEqual(statesOf('later', { contract: {} as UseStanding['contract'] }), ['done', 'done', 'now', 'wait', 'wait']);
});

test('发布前要不要先有客户接受：定了哪种照说，没定的说没定', () => {
  match(quotationPublicationRequirementText('REQUIRED'), /要先有客户接受/);
  match(quotationPublicationRequirementText('NOT_REQUIRED'), /也可以先发布/);
  match(quotationPublicationRequirementText('UNCONFIGURED'), /还没定/);
});
