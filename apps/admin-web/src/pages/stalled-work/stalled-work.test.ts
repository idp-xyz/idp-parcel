import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import { entryLinkOf } from '../../templates/entry-link';
import { stalledGoodsHash, stalledHash, stalledTabOf } from './stalled-address';
import type { StalledObjectRecord, UndecidedRequestEntry } from './api';
import { sinceText, stalledObjectText, stalledObjectTurn, undecidedCause, undecidedTurn } from './stalled-work';

const names = { party: (code: string) => `〔${code}〕`, place: (code: string) => `〈${code}〉` };

function request(over: Partial<UndecidedRequestEntry>): UndecidedRequestEntry {
  return {
    shipmentRequestId: 'SHR-SYN-1',
    customerAccountId: 'SYN-ACC-1',
    source: 'SYN',
    sourceRequestKey: 'SYN-KEY',
    state: 'SUBMITTED',
    submissionVersionId: 'V1',
    declaredParcelCount: 1,
    submittedAt: '2026-08-01T00:00:00Z',
    waitingSince: '2026-08-01T00:00:00Z',
    ...over,
  };
}

function goods(over: Partial<StalledObjectRecord>): StalledObjectRecord {
  return { kind: 'NO_NEWS_FROM_CARRIER', object: 'DPCL-SYN1', since: '2026-08-01T00:00:00Z', ...over };
}

test('久等不决：每种等待各归各的人，缺配置的不叫客服去催客户', () => {
  equal(undecidedTurn(request({ waitingOn: 'CUSTOMER_SUPPLEMENT' })).who, '客服');
  const config = undecidedTurn(request({ waitingOn: 'OPERATOR_REGISTRATION' }));
  equal(config.who, '管配置的人');
  match(config.todo, /不用找客户/);
  equal(undecidedTurn(request({ waitingOn: 'MANUAL_REVIEW' })).hash, '#/acceptance-review');
  equal(undecidedTurn(request({ waitingOn: 'AUTHORIZED_DISPOSITION' })).hash, '#/authorized-disposition');
  for (const waitingOn of [undefined, 'INTERNAL_RETRY']) match(undecidedTurn(request({ waitingOn })).todo, /重新受理/);
  equal(undecidedTurn(request({ waitingOn: 'SOMETHING_NEW' })).hash, '#/shipment-request-inquiry/SHR-SYN-1');
});

test('停在哪：结算答的细原因优先，一次都没记下的照实说', () => {
  equal(undecidedCause(request({})), '没有留下原因');
  equal(undecidedCause(request({ lastAttemptReason: 'REACHABILITY_AUTHORITY_UNAVAILABLE' })), '可达性判断调不通');
  equal(
    undecidedCause(request({ lastAttemptReason: 'FINANCIAL_CONTROL_NOT_FORMED', lastAttemptSettlementReason: 'ESTIMATE_PRICE_CARD_NOT_CONFIGURED' })),
    '没有在用价卡',
  );
});

test('停在路上的货：话里带承运商与目的地的名称，不带编码', () => {
  equal(
    stalledObjectText(goods({ carrier: 'C1', onwardNode: 'N1' }), names),
    '交给〔C1〕去〈N1〉，之后没有到达，也没有新轨迹',
  );
  equal(stalledObjectText(goods({ carrier: 'C1' }), names), '交给〔C1〕之后没有签收，也没有新轨迹');
  equal(
    stalledObjectText(goods({ kind: 'DELIVERY_WINDOW_PASSED', carrier: 'C1', lastOutcome: 'NO_ONE_TO_RECEIVE' }), names),
    '〔C1〕派过一次没送成：没人签收',
  );
  equal(
    stalledObjectText(goods({ kind: 'DELIVERY_TASK_NOT_FORMED', missing: ['DELIVERY_WINDOW', 'DELIVERY_CONDITION'] }), names),
    '承运商已经接货，缺派送时间、交付条件，派送任务没建起来',
  );
});

test('停在路上的货：没送成的归客服重约，没有结果的归调度去要', () => {
  const turn = (over: Partial<StalledObjectRecord>) => stalledObjectTurn(goods(over)).who;
  equal(turn({ onwardNode: 'N1' }), '调度');
  equal(turn({ kind: 'DELIVERY_WINDOW_PASSED' }), '调度');
  equal(turn({ kind: 'DELIVERY_WINDOW_PASSED', lastOutcome: 'WRONG_ADDRESS' }), '客服');
  equal(turn({ kind: 'DELIVERY_WINDOW_PASSED', lastOutcome: 'PENDING_CONFIRMATION' }), '调度');
  equal(turn({ kind: 'DELIVERY_TASK_NOT_FORMED', missing: ['DELIVERY_PLACE'] }), '客服');
  equal(turn({ kind: 'DELIVERY_TASK_NOT_FORMED', missing: ['DELIVERY_WINDOW'] }), '调度');
});

test('去办的那一页：表单带着这件货已知的几格，派送任务没建起来的先回运单', () => {
  const arrived = entryLinkOf(stalledObjectTurn(goods({ carrier: 'C1', onwardNode: 'N1' })).hash);
  deepEqual(arrived, { targetId: 'handover', values: { objects: ['DPCL-SYN1'], releasedBy: 'C1', receivedBy: 'N1', receivingNode: 'N1' } });
  const late = entryLinkOf(stalledObjectTurn(goods({ kind: 'DELIVERY_WINDOW_PASSED', task: 'T1', place: 'P1' })).hash);
  deepEqual(late, { targetId: 'delivery-attempt', values: { task: 'T1', place: 'P1' } });
  const unformed = goods({ kind: 'DELIVERY_TASK_NOT_FORMED', missing: ['DELIVERY_WINDOW'] });
  equal(stalledObjectTurn(unformed, 'SHR-SYN-1').hash, '#/shipment-request-inquiry/SHR-SYN-1');
  equal(entryLinkOf(stalledObjectTurn(unformed).hash)?.targetId, 'dispatch-task');
});

test('停了多久与页内位置', () => {
  const now = Date.parse('2026-08-05T00:00:00Z');
  equal(sinceText('2026-08-01T00:00:00Z', now), '4 天');
  equal(sinceText('读不懂', now), '说不出多久');
  deepEqual([stalledTabOf('#/stalled-work'), stalledTabOf(stalledGoodsHash)], ['requests', 'goods']);
  equal(stalledHash(stalledGoodsHash, 'requests'), '#/stalled-work');
});
