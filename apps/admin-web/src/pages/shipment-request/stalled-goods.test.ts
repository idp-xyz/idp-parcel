import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { entryLinkOf } from '../../templates/entry-link';
import { stalledObjectText, stalledObjectTurn } from './stalled-goods';
import type { StalledObjectRecord } from './stalled-goods-api';

const names = { party: (code: string) => `〔${code}〕`, place: (code: string) => `〈${code}〉` };

function goods(over: Partial<StalledObjectRecord>): StalledObjectRecord {
  return { kind: 'NO_NEWS_FROM_CARRIER', object: 'DPCL-SYN1', since: '2026-08-01T00:00:00Z', ...over };
}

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
