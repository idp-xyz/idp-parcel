import { test } from 'node:test';
import { equal, match } from 'node:assert/strict';
import { rerunOutcomeText, stalledAcceptanceCount, stalledCauseText, stalledWaitText } from './stalled-acceptance';

test('等了多久按量级换单位，读不懂的时刻不写 0', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  equal(stalledWaitText('2026-12-10T11:35:00Z', now), '已等 25 分钟');
  equal(stalledWaitText('2026-12-10T08:50:00Z', now), '已等 3 小时 10 分');
  equal(stalledWaitText('2026-12-07T09:00:00Z', now), '已等 3 天 3 小时');
  equal(stalledWaitText('不是时刻', now), '说不出等了多久');
});

test('原因：结算答的未形成优先，一次都没记下的如实说没有原因', () => {
  equal(stalledCauseText({}), '没有留下原因：提交后受理没有跑起来，系统没记下停在哪一步');
  match(stalledCauseText({ lastAttemptReason: 'SYN-UNKNOWN-REASON' }), /SYN-UNKNOWN-REASON/);
  const settlement = stalledCauseText({ lastAttemptReason: 'FINANCIAL_CONTROL_NOT_FORMED', lastAttemptSettlementReason: 'SYN-UNKNOWN' });
  match(settlement, /^财务控制没形成：SYN-UNKNOWN$/);
});

test('件数用读口给的总数，没给就数行', () => {
  equal(stalledAcceptanceCount({ entries: [{}, {}], page: { total: 7 } }), 7);
  equal(stalledAcceptanceCount({ entries: [{}, {}], page: { total: null } }), 2);
  equal(stalledAcceptanceCount({ entries: [] }), 0);
});

test('重新受理的四种答复各说各的，只有记下请求那一格叫人刷新', () => {
  match(rerunOutcomeText({ outcome: 'ACCEPTANCE_RERUN_REQUESTED' }), /刷新/);
  match(rerunOutcomeText({ outcome: 'VERSION_SUPERSEDED' }), /新的提交版本/);
  match(rerunOutcomeText({ outcome: 'ACCEPTANCE_STILL_IN_PROGRESS' }), /不到十分钟/);
  equal(/刷新/.test(rerunOutcomeText({ outcome: 'NOT_STALLED', requestState: 'ACCEPTED' })), false);
  match(rerunOutcomeText({ outcome: 'NOT_STALLED', requestState: 'SUBMITTED' }), /不停在这里/);
});
