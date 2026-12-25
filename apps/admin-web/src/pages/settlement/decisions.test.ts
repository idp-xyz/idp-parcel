import { formFieldLabels, notAcceptedTail } from '../../components/registration/answer-rows';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { settlementDecisionEndpoints, settlementDecisionHints, statementDecisionTargets } from './decisions';

test('账务的每个运营决定口都有路径与填写提示', () => {
  for (const path of Object.values(settlementDecisionEndpoints)) match(path, /^\/settlement-[a-z-]+$/);
  for (const [kind, hint] of Object.entries(settlementDecisionHints)) ok(hint.includes('请填'), kind);
});

test('对账页挂发布、作废与两种纳入', () => {
  deepEqual(
    statementDecisionTargets.map((target) => target.endpoint),
    [
      'POST /settlement-statement-publications',
      'POST /settlement-statement-voids',
      'POST /settlement-late-charge-inclusions',
      'POST /settlement-adjustment-inclusions',
    ],
  );
  equal(new Set(statementDecisionTargets.map((target) => target.id)).size, 4);
});

test('后到费用纳入经登记面板示未受理：原因之后那一格按表单上的名字说', () => {
  const labels = formFieldLabels(statementDecisionTargets.find((target) => target.id === 'late-charge-inclusion')?.form) ?? {};
  ok(labels.charge && labels.charge !== 'charge');
  equal(
    notAcceptedTail({ outcome: 'SOURCE_NOT_ACCEPTED', cause: '册上没有这笔费用：SYN-CHG-9', field: 'charge' }, labels),
    `原因：册上没有这笔费用：SYN-CHG-9；不成立的那一格：${labels.charge}`,
  );
});
