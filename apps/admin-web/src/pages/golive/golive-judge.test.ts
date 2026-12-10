import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { checkStateOf, nextPageOf, nextStepIndex, nextStepSentence, progressOf, stepStateOf, type CheckState } from './golive-judge';

const met: CheckState = { kind: 'met' };
const unmet: CheckState = { kind: 'unmet' };
const denied: CheckState = { kind: 'denied' };

test('读口答了才判做到没有；读不到三种各归各的，不当没做', () => {
  const judge = (body: { rows: number }) => ({ met: body.rows > 0, fact: `已登 ${body.rows} 条` });
  deepEqual(checkStateOf({ kind: 'outcome', body: { rows: 2 } }, judge), { kind: 'met', fact: '已登 2 条' });
  deepEqual(checkStateOf({ kind: 'outcome', body: { rows: 0 } }, judge), { kind: 'unmet', fact: '已登 0 条' });
  equal(checkStateOf({ kind: 'notGranted' }, judge).kind, 'denied');
  equal(checkStateOf({ kind: 'unconfigured' }, judge).kind, 'unconfigured');
  equal(checkStateOf({ kind: 'transport' }, judge).kind, 'unavailable');
  equal(checkStateOf(null, judge).kind, 'loading');
});

test('一步：必做全做到才完成，有一项没做是待做，只差看不见的是判断不了；可选的不挡', () => {
  equal(stepStateOf([{ state: met }, { state: met }]), 'done');
  equal(stepStateOf([{ state: met }, { state: unmet }]), 'todo');
  equal(stepStateOf([{ state: met }, { state: denied }]), 'unknown');
  equal(stepStateOf([{ state: denied }, { state: unmet }]), 'todo');
  equal(stepStateOf([{ state: met }, { state: unmet, optional: true }]), 'done');
  equal(stepStateOf([]), 'done');
});

test('下一步是按次序第一个待做的；判断不了的不挡在前面，只剩它们时答第一个；全做完答空', () => {
  equal(nextStepIndex(['done', 'todo', 'todo']), 1);
  equal(nextStepIndex(['done', 'unknown', 'todo']), 2);
  equal(nextStepIndex(['unknown', 'done', 'unknown']), 0);
  equal(nextStepIndex(['done', 'loading', 'todo']), 1);
  equal(nextStepIndex(['done', 'done']), null);
});

test('下一步先去没做到的那一页，其次看不见的那一页', () => {
  const checks = [
    { page: 'a', state: met },
    { page: 'b', state: denied },
    { page: 'c', state: unmet },
  ];
  equal(nextPageOf(checks, 'z'), 'c');
  equal(nextPageOf([{ page: 'a', state: met }, { page: 'b', state: denied }], 'z'), 'b');
  equal(nextPageOf([{ page: 'a', state: met }], 'z'), 'z');
  deepEqual(progressOf(['done', 'todo', 'done']), { done: 2, total: 3 });
});

test('下一步那句：待做说还差什么并带事实；判断不了说看不到哪几项；可选的不提', () => {
  equal(
    nextStepSentence({
      state: 'todo',
      checks: [
        { label: '至少一家公司主体可开票', state: { kind: 'unmet', fact: '已登 2 家，没有一家可开票' } },
        { label: '启用币种', state: met },
        { label: '报价已发出', optional: true, state: unmet },
      ],
    }),
    '还差：至少一家公司主体可开票（已登 2 家，没有一家可开票）。',
  );
  const unknown = nextStepSentence({ state: 'unknown', checks: [{ label: '对账单已发布', state: denied }, { label: '费用', state: met }] });
  equal(unknown.startsWith('这几项判断不了：对账单已发布。'), true);
});
