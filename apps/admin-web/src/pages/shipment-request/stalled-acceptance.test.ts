import { test } from 'node:test';
import { equal, match } from 'node:assert/strict';
import { rerunOutcomeText, stalledCauseText } from './stalled-acceptance';

test('原因：结算答的未形成优先，一次都没记下的如实说没有原因', () => {
  equal(stalledCauseText({}), '没有留下原因：提交后受理没有跑起来，系统没记下停在哪一步');
  match(stalledCauseText({ lastAttemptReason: 'SYN-UNKNOWN-REASON' }), /SYN-UNKNOWN-REASON/);
  const settlement = stalledCauseText({ lastAttemptReason: 'FINANCIAL_CONTROL_NOT_FORMED', lastAttemptSettlementReason: 'SYN-UNKNOWN' });
  match(settlement, /^财务控制没形成：SYN-UNKNOWN$/);
});

test('重新受理的四种答复各说各的，只有记下请求那一格叫人等结果', () => {
  match(rerunOutcomeText({ outcome: 'ACCEPTANCE_RERUN_REQUESTED' }), /过几秒看结果/);
  match(rerunOutcomeText({ outcome: 'VERSION_SUPERSEDED' }), /新的提交版本/);
  match(rerunOutcomeText({ outcome: 'ACCEPTANCE_STILL_IN_PROGRESS' }), /不到十分钟/);
  equal(/看结果/.test(rerunOutcomeText({ outcome: 'NOT_STALLED', requestState: 'ACCEPTED' })), false);
  match(rerunOutcomeText({ outcome: 'NOT_STALLED', requestState: 'SUBMITTED' }), /不停在这里/);
});
