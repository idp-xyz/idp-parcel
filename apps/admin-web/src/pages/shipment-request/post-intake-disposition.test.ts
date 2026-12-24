import { test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import {
  directionOptions,
  manualNodeBlockedReason,
  manualNodeChoiceOf,
  manualResultDraftOf,
  requesterLabel,
  parcelStopLineOf,
  chainEntryLineOf,
  completionDraftOf,
  completionOptionsOf,
  whereaboutsText,
} from './post-intake-disposition';
import { mayMakeDecision, heldGrantsOf, postIntakeDispositionDecision, postIntakeManualItemDecision } from '../operator-grants';
import type { PostIntakeManualItemRow } from './api';

// 本文件钉收寄后处置在运单上的说法与草案(UC-PS-006;ADR-0332、ADR-0341)。屏上的话是运营的话:码不进正文。

function itemOf(overrides: Partial<PostIntakeManualItemRow> = {}): PostIntakeManualItemRow {
  return {
    parcelId: 'DPCL-PARCEL1', decisionVersion: 1, owner: 'NODE_OPERATIONS', action: 'HOLD_AT_CONTROL', direction: 'INTERCEPT',
    decidedAt: '2026-10-27T10:00:00Z', currentVersion: 1, supersededByLaterDecision: false,
    nodeQuestion: 'HANDLED_AT', whereabouts: [{ node: 'SYN-NODE-SIN', since: '2026-10-27T09:00:00Z' }], ...overrides,
  };
}

test('请求方:客服代录的操作者示姓名,没登姓名示账号标识那一截,不摆发行方那一长串', () => {
  const issuer = 'http://issuer.example/dex';
  const names = new Map([[`${issuer}#SYN-SUB-ANNA`, '合成甲']]);
  equal(requesterLabel(`${issuer}#SYN-SUB-ANNA`, names), '代录 合成甲');
  equal(requesterLabel(`${issuer}#SYN-SUB-BO`, names), '代录 SYN-SUB-BO');
  equal(requesterLabel(`OPERATOR_ON_BEHALF:${issuer}#SYN-SUB-ANNA`, names), '代录 合成甲');
  equal(requesterLabel('CUSTOMER_ACCOUNT:SYN-ACCOUNT-01', names), '客户 SYN-ACCOUNT-01');
});

test('运单详情:客户收寄后要停的那一件说得出何时要停、现在定的是什么去向;都没有答 null', () => {
  const at = (instant: string) => `@${instant}`;
  equal(parcelStopLineOf({}, at), null);
  equal(parcelStopLineOf({ stopRequestedAt: 'T1' }, at), '客户 @T1 要停，货已经收寄，等着定去向');
  equal(
    parcelStopLineOf({ stopRequestedAt: 'T1', disposition: { direction: 'RETURN', version: 2, decidedAt: 'T2' } }, at),
    '客户 @T1 要停；已定退运（第 2 次决定 · @T2）',
  );
  // 运营自己发起的处置没有客户申请那半句。
  equal(parcelStopLineOf({ disposition: { direction: 'INTERCEPT', version: 1, decidedAt: 'T3' } }, at), '已定拦截（第 1 次决定 · @T3）');
});

test('去向恰是五种;链上一行说清第几次、去向、谁、为什么', () => {
  deepEqual(directionOptions.map((o) => o.id), ['CONTINUE', 'INTERCEPT', 'REDIRECT', 'RETURN', 'TERMINATE_SERVICE']);
  const chain = [
    { version: 1, supersedes: 0, direction: 'RETURN', source: 'CUSTOMER_REQUEST', requestKey: 'RK-1', decidedBy: 'https://issuer#SYN-SUB-ANNA', basis: '客户要退', decidedAt: '2026-12-09T05:27:19Z' },
    { version: 2, supersedes: 1, direction: 'INTERCEPT', source: 'OPERATOR_INITIATED', decidedBy: 'https://issuer#SYN-SUB-BO', basis: '先扣住', decidedAt: '2026-12-09T06:00:00Z' },
  ];
  const line = chainEntryLineOf(chain[0], new Map([['https://issuer#SYN-SUB-ANNA', '合成甲']]));
  match(line, /^第 1 次 · 退运 · /);
  match(line, /合成甲（回应客户申请）：客户要退$/);
  match(chainEntryLineOf(chain[1]), /SYN-SUB-BO（运营发起）：先扣住$/);
});

test('写入口按授予收起:明确没有才收起,不知道就摆;两种运营决定分开授予', () => {
  equal(mayMakeDecision(undefined, postIntakeDispositionDecision), true);
  const held = heldGrantsOf({ kind: 'outcome', status: 200, body: { outcome: 'OPERATOR_GRANTS_RESOLVED', grants: [], decisions: [postIntakeDispositionDecision] } });
  equal(mayMakeDecision(held, postIntakeDispositionDecision), true);
  equal(mayMakeDecision(held, postIntakeManualItemDecision), false);
});

// Covers: 处置收尾——能登哪几种由现行处置定，登的是现行那一版。
test('登记办完:结果随现行处置定', () => {
  const entry = (version: number, direction: string) => ({
    version, supersedes: version - 1, direction, source: 'OPERATOR_INITIATED', decidedBy: 'x', basis: 'b', decidedAt: '2026-12-01T00:00:00Z',
  });
  deepEqual(completionOptionsOf([entry(1, 'TERMINATE_SERVICE'), entry(2, 'RETURN')]).map((option) => option.id), ['RETURN_COMPLETED']);
  deepEqual(completionOptionsOf([entry(1, 'TERMINATE_SERVICE')]).map((option) => option.id), ['SERVICE_TERMINATED', 'PARCEL_LOST']);
  deepEqual(completionOptionsOf([entry(1, 'INTERCEPT')]), []);
  deepEqual(completionDraftOf('DPCL-1', [entry(1, 'RETURN'), entry(3, 'RETURN')], 'RETURN_COMPLETED', ' SYN-1 ', '2026-12-02T00:00:00Z'), {
    parcel: 'DPCL-1', dispositionVersion: 3, outcome: 'RETURN_COMPLETED', evidence: 'SYN-1', occurredAt: '2026-12-02T00:00:00Z',
  });
});

test('登记:货在哪先摆出来;已办要选货所在的网点,决定之前就离开的只能登办不了', () => {
  const nameOf = (code: string) => (code === 'SYN-NODE-SIN' ? '新加坡网点' : code);
  match(whereaboutsText(itemOf(), nameOf), /^货在哪：新加坡网点（/);
  match(whereaboutsText(itemOf({ whereabouts: [] }), nameOf), /没有这件货的记录/);

  const here = manualNodeChoiceOf(itemOf(), nameOf)!;
  deepEqual(here.options, ['SYN-NODE-SIN']);
  match(manualNodeBlockedReason(here, 'HANDLED', '')!, /在哪个网点办的/);
  equal(manualNodeBlockedReason(here, 'HANDLED', 'SYN-NODE-SIN'), undefined);
  equal(manualNodeBlockedReason(here, 'UNABLE', ''), undefined);

  const leftBefore = itemOf({ whereabouts: [{ node: 'SYN-NODE-SIN', since: '2026-10-27T08:00:00Z', leftAt: '2026-10-27T09:30:00Z' }] });
  match(manualNodeBlockedReason(manualNodeChoiceOf(leftBefore, nameOf), 'HANDLED', '')!, /离开了新加坡网点/);
  const leftAfter = itemOf({ whereabouts: [{ node: 'SYN-NODE-SIN', since: '2026-10-27T08:00:00Z', leftAt: '2026-10-27T11:30:00Z' }] });
  deepEqual(manualNodeChoiceOf(leftAfter, nameOf)!.options, ['SYN-NODE-SIN']);

  // 装车交出之后货到了下一个网点:先前那个网点照样选得到,摆的仍是此刻在哪;先前选的网点不在选项里就要重选。
  const movedOn = itemOf({
    whereabouts: [
      { node: 'SYN-NODE-KUL', since: '2026-10-27T15:00:00Z' },
      { node: 'SYN-NODE-SIN', since: '2026-10-27T08:00:00Z', leftAt: '2026-10-27T11:30:00Z' },
    ],
  });
  deepEqual(manualNodeChoiceOf(movedOn, nameOf)!.options, ['SYN-NODE-KUL', 'SYN-NODE-SIN']);
  equal(whereaboutsText(movedOn, nameOf).includes('新加坡'), false);
  match(manualNodeBlockedReason(here, 'HANDLED', 'SYN-NODE-KUL')!, /在哪个网点办的/);
  ok(manualNodeChoiceOf(itemOf({ whereabouts: [] }), nameOf)!.unknown);

  // 规划路线:货在路上时没有起运网点可报;不用报网点的动作不问。
  equal(manualNodeChoiceOf({ ...leftAfter, nodeQuestion: 'DEPARTS_FROM' }, nameOf), null);
  equal(manualNodeChoiceOf(itemOf({ nodeQuestion: undefined }), nameOf), null);

  deepEqual(manualResultDraftOf(itemOf(), 'HANDLED', ' 已扣留 ', 'SYN-NODE-SIN'), { node: 'SYN-NODE-SIN', parcel: 'DPCL-PARCEL1', decisionVersion: 1, owner: 'NODE_OPERATIONS', action: 'HOLD_AT_CONTROL', outcome: 'HANDLED', note: '已扣留' });
  equal('node' in manualResultDraftOf(itemOf(), 'UNABLE', '现场找不到', 'SYN-NODE-SIN'), false);
});
