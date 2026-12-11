import { formFieldLabels, notAcceptedTail } from '../../components/registration/answer-rows';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { chargeDecisionTargets, settlementDecisionEndpoints, settlementDecisionHints, statementDecisionTargets } from './decisions';

test('账务的每个运营决定口都有路径与填写提示', () => {
  for (const kind of Object.keys(settlementDecisionEndpoints) as (keyof typeof settlementDecisionEndpoints)[]) {
    match(settlementDecisionEndpoints[kind], /^\/settlement-[a-z-]+$/);
    ok(settlementDecisionHints[kind].includes('请填'), kind);
  }
});

test('费用页挂确认与调整，对账页挂发布、作废与两种纳入', () => {
  deepEqual(
    chargeDecisionTargets.map((target) => target.endpoint),
    ['POST /settlement-charge-confirmations', 'POST /settlement-charge-adjustments'],
  );
  deepEqual(
    statementDecisionTargets.map((target) => target.endpoint),
    [
      'POST /settlement-statement-publications',
      'POST /settlement-statement-voids',
      'POST /settlement-late-charge-inclusions',
      'POST /settlement-adjustment-inclusions',
    ],
  );
  equal(new Set([...chargeDecisionTargets, ...statementDecisionTargets].map((target) => target.id)).size, 6);
});

test('调整登记经登记面板示未受理：原因之后那一格按表单上的名字说', () => {
  const adjustment = chargeDecisionTargets.find((target) => target.id === 'charge-adjustment');
  const labels = formFieldLabels(adjustment?.form) ?? {};
  const field = ['charge', 'adjustment'].find((path) => labels[path] && labels[path] !== path);
  ok(field, '调整表上要有费用或调整标识那一格');
  equal(
    notAcceptedTail({ outcome: 'SOURCE_NOT_ACCEPTED', cause: '册上没有这笔费用：SYN-CHG-9', field }, labels),
    `原因：册上没有这笔费用：SYN-CHG-9；不成立的那一格：${labels[field]}`,
  );
});
