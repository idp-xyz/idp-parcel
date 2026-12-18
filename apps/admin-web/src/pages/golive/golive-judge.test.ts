import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import {
  checkStateOf,
  checkTallyOf,
  missingItemParts,
  missingItemsOf,
  nextTargetOf,
  nextStepIndex,
  nextStepSentence,
  outstandingOf,
  progressOf,
  stepStateOf,
  type CheckState,
} from './golive-judge';
import { goLivePhases, phaseOfStep } from './golive-phases';
import { checkGuidance } from './golive-guidance';
import { goLiveSteps } from './golive-steps';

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
  equal(nextTargetOf(checks, 'z').page, 'c');
  equal(nextTargetOf([{ page: 'a', state: met }, { page: 'b', state: denied }], 'z').page, 'b');
  equal(nextTargetOf([{ page: 'a', state: met }], 'z').page, 'z');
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
    '未完成：至少一家公司主体可开票（已登 2 家，没有一家可开票）。',
  );
  const unknown = nextStepSentence({ state: 'unknown', checks: [{ label: '对账单已发布', state: denied }, { label: '费用', state: met }] });
  equal(unknown.startsWith('以下各项无法判断：对账单已发布。'), true);
});

// Covers: 步骤栏每一步后面的「做到几项 / 共几项」与页顶「还差几项」只数必做的；读不到的不是没做，不数进「还差」。
test('一步的点数只数必做；各步合计的还差只数读口答了没做到的', () => {
  const checks = [{ state: met }, { state: unmet }, { state: denied }, { state: unmet, optional: true }, { state: { kind: 'loading' } as CheckState }];
  deepEqual(checkTallyOf(checks), { required: 4, met: 1, unmet: 1, hidden: 1, loading: 1 });
  equal(outstandingOf([{ checks }, { checks: [{ state: unmet }, { state: unmet }] }, { checks: [{ state: denied }] }]), 3);
});

// Covers: 「缺：」那一句拆成逐项——括号里的顿号不拆，句尾的「等 N 个」是总数；别的事实不拆。
test('缺的那一句拆成逐项', () => {
  deepEqual(missingItemsOf('缺：SYN-A、SYN-B'), { lead: '缺少', items: ['SYN-A', 'SYN-B'], total: 2 });
  deepEqual(missingItemsOf('缺：SYN-A / SYN-LE（应付账户、审核授权）、SYN-B / SYN-LE（升级上限）'), {
    lead: '缺少',
    items: ['SYN-A / SYN-LE（应付账户、审核授权）', 'SYN-B / SYN-LE（升级上限）'],
    total: 2,
  });
  deepEqual(missingItemsOf('缺：SYN-A、SYN-B 等 7 个'), { lead: '缺少', items: ['SYN-A', 'SYN-B'], total: 7 });
  deepEqual(missingItemsOf('缺：本位币换算（在用价卡有 CNY、USD）'), { lead: '缺少', items: ['本位币换算（在用价卡有 CNY、USD）'], total: 1 });
  deepEqual(missingItemsOf('多个版本同时在用：SYN-PLAN（v1、v2）'), { lead: '多个版本同时在用', items: ['SYN-PLAN（v1、v2）'], total: 1 });
  equal(missingItemsOf('已登 0 条'), null);
  equal(missingItemsOf(undefined), null);
});

// Covers: 阶段只是归组——每一步恰好落在一段里，段与段内的步都照步的次序。
test('每一步恰好落在一个阶段里，次序不变', () => {
  deepEqual(
    goLivePhases.flatMap((phase) => [...phase.steps]),
    goLiveSteps.map((step) => step.number),
  );
  equal(phaseOfStep(0)?.title, goLivePhases[0]?.title);
  equal(phaseOfStep(-1), undefined);
});

// Covers: 每项判据都说得出没做到的影响与去哪里做；说明表里没有对不上判据的孤条；每一步都写了建议负责。
test('每项判据都有影响与操作路径，说明表没有多出来的条目，每步都有建议负责', () => {
  const labels = goLiveSteps.flatMap((step) => step.checks.map((check) => check.label));
  deepEqual(
    goLiveSteps.flatMap((step) => step.checks.filter((check) => !check.why || !check.how).map((check) => check.label)),
    [],
  );
  deepEqual(
    Object.keys(checkGuidance).filter((label) => !labels.includes(label)),
    [],
  );
  deepEqual(
    goLiveSteps.filter((step) => step.owner.trim() === '').map((step) => step.number),
    [],
  );
});

// Covers: 缺的一项拆成对象与括注两格；括注里再套括号、没有括注、整项只是一对括号，都不拆错。
test('缺的一项拆成对象与句尾的括注', () => {
  deepEqual(missingItemParts('SYN-A / SYN-LE（应付账户、审核授权）'), { subject: 'SYN-A / SYN-LE', detail: '应付账户、审核授权' });
  deepEqual(missingItemParts('SYN-C/v1（结算政策 SYN-P（预付）尚无应收结算账户）'), { subject: 'SYN-C/v1', detail: '结算政策 SYN-P（预付）尚无应收结算账户' });
  deepEqual(missingItemParts('SYN_CODE'), { subject: 'SYN_CODE', detail: null });
  deepEqual(missingItemParts('（只有括注）'), { subject: '（只有括注）', detail: null });
});
