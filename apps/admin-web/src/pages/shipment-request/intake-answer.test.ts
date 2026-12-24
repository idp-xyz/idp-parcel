import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import type { ShipmentRequestSummary, SubmitOutcome } from './api';
import { intakeResultOf, recordedStanding, sameReference } from './intake-answer';

// 新建运单的答复：录上了、之前就录上了、同号不同内容、没录上，四种说法不混；没等到答复不能说没录上。
// Covers: UC-PS-001

const answered = (outcome: string) => intakeResultOf({ kind: 'outcome', status: 200, body: { outcome: outcome as SubmitOutcome, shipmentRequestId: 'SHR-1', documentNumber: 'SYN-NO-1' } }, 'SYN-SO-1');

test('录上了与之前就录上了都交回那一票；同号不同内容单说', () => {
  deepEqual(answered('SUBMITTED'), { kind: 'recorded', made: { id: 'SHR-1', number: 'SYN-NO-1', reference: 'SYN-SO-1' }, before: false, said: '运单 SYN-NO-1，系统接着判断能不能受理' });
  const again = answered('EXISTING_RESULT');
  equal(again.kind === 'recorded' && again.before, true);
  deepEqual(answered('INGRESS_CONFLICT'), { kind: 'taken' });
});

test('没录上的各说缘故；认不得的结果带着原码', () => {
  match((answered('ADMISSION_PAUSED') as { said: string }).said, /停收新单/);
  match((answered('SYN_NEW_CODE') as { said: string }).said, /SYN_NEW_CODE/);
});

test('断网与 5xx 都说可能已经录上，再按一次不会重复', () => {
  for (const answer of [{ kind: 'transport', message: 'x' }, { kind: 'noAnswer', status: 502, code: 'NO_ANSWER_FORMED' }] as const) {
    match((intakeResultOf(answer, 'S') as { said: string }).said, /可能已经录上了。再按一次/);
  }
});

test('刚录的一票：停下来等人的写等谁，没停的还在判断', () => {
  const row = (patch: Partial<ShipmentRequestSummary>) => ({ state: 'SUBMITTED', ...patch }) as ShipmentRequestSummary;
  deepEqual(recordedStanding(row({ state: 'ACCEPTED' })), { text: '已受理', tone: 'good', going: false });
  deepEqual(recordedStanding(row({ waitingOn: 'CUSTOMER_SUPPLEMENT', waitingSince: '2026-12-01T00:00:00Z' })), { text: '等客户补资料', tone: 'warn', going: false });
  equal(recordedStanding(row({})).going, true);
  equal(recordedStanding(undefined).text, '');
});

test('同号录过没有：代录过的再交不会多建，客户自己下的再录会多出一票；别家客户与只是包含的不算', () => {
  const row = (id: string, source: string, key = 'S-1', customerAccountId = 'A') => ({ shipmentRequestId: id, source, sourceRequestKey: key, customerAccountId }) as ShipmentRequestSummary;
  const own = row('1', 'CUSTOMER_API');
  const recorded = row('2', 'OPERATOR_ON_BEHALF');
  deepEqual(sameReference([own], 'A', 'S-1'), { row: own, doubles: true });
  deepEqual(sameReference([own, recorded], 'A', 'S-1'), { row: recorded, doubles: false });
  equal(sameReference([row('3', 'X', 'S-10'), row('4', 'X', 'S-1', 'B')], 'A', 'S-1'), null);
});
