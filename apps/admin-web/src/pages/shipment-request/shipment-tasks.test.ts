import { test } from 'node:test';
import { deepEqual, equal, match, notEqual, ok } from 'node:assert/strict';
import type { AcceptanceReviewQueueEntry, AuthorizedDispositionQueueEntry, ControlReleaseRefusalRow, PostIntakeDispositionRequestRow, ShipmentRequestSummary } from './api';
import { shipmentTasks } from './shipment-address';
import type { StalledAcceptanceEntry } from './stalled-acceptance';
import type { StalledObjectRecord } from './stalled-goods-api';
import { awaitsSystem, dutyActions, dutyKey, dutySince, dutyText, dutyTrace, dutyWaitsFor, mayTake, taskLabel, taskWords, waitedText, waitingWord, type Duty } from './shipment-tasks';

const names = { party: (code: string) => `〔${code}〕`, place: (code: string) => `〈${code}〉` };
const request: ShipmentRequestSummary = {
  shipmentRequestId: 'SHR-SYN-1',
  customerAccountId: 'SYN-ACC-1',
  source: 'SYN',
  sourceRequestKey: 'SYN-KEY',
  state: 'SUBMITTED',
  submissionVersionId: 'SHR-SYN-1/v1',
  declaredParcelCount: 1,
  submittedAt: '2026-08-01T00:00:00Z',
};
const review = (over: Partial<AcceptanceReviewQueueEntry> = {}): Duty => ({ kind: 'review', row: { ...request, reviewCompleted: false, ...over } });
const stop = (over: Partial<PostIntakeDispositionRequestRow> = {}): Duty => ({
  kind: 'stop',
  row: { requestKey: 'RK-1', parcelId: 'DPCL-SYN1', origin: 'BOUNDARY_CROSSED_AT_REQUEST', recordedAt: '2026-08-02T00:00:00Z', currentVersion: 0, ...over },
});
const release = (over: Partial<ControlReleaseRefusalRow> = {}): Duty => ({
  kind: 'release',
  row: {
    shipmentRequestId: 'SHR-SYN-1',
    submissionVersionId: 'SHR-SYN-1/v1',
    controlResultId: 'C1',
    customerAccountId: 'SYN-ACC-1',
    scopeRecorded: true,
    occupationScope: { legalEntity: 'LE-1', settlementAccount: 'SYN-SA-1', currency: 'CNY' },
    reason: 'X',
    recordedAt: '2026-08-03T00:00:00Z',
    ...over,
  },
});
const goods = (over: Partial<StalledObjectRecord> = {}, shipment?: { shipmentRequestId: string }): Duty => ({ kind: 'goods', row: { kind: 'NO_NEWS_FROM_CARRIER', object: 'DPCL-SYN1', since: '2026-08-01T00:00:00Z', ...over }, shipment });

test('每一队都说得出为什么、空了怎么说；胶囊上带着件数', () => {
  for (const task of shipmentTasks) {
    match(taskWords[task].text(3), /^3 (票|件|笔)/);
    ok(taskWords[task].why && taskWords[task].none, task);
  }
});

test('复核过的不再叫人复核，还没定下来时照样拒绝得了；看过了与拒绝是两种授予', () => {
  deepEqual(dutyActions(review()).map((a) => [a.label, a.decision]), [['看过了', 'MANUAL_REVIEW_COMPLETION'], ['拒绝', 'ACTIVE_REJECTION']]);
  const reviewed = review({ reviewCompleted: true, reviewReviewer: 'iss#SYN-SUB-ANNA', reviewCompletedAt: '2026-08-01T02:00:00Z' });
  deepEqual(dutyActions(reviewed).map((a) => a.label), ['拒绝']);
  match(dutyTrace(reviewed, new Map([['iss#SYN-SUB-ANNA', '合成甲']])), /^合成甲 .* 记下看过了$/);
  match(dutyTrace(review({ reviewCompleted: true, reviewEvidence: 'SYN 对过发票' })), /记下看过了：SYN 对过发票$/);
  ok(awaitsSystem(reviewed) && !awaitsSystem(review()));
  equal(dutyWaitsFor(reviewed), '');
  equal(dutyTrace(review()), '');
});

test('去向定过、重跑请求过的，说现在走到哪，不照旧记录说还在等人', () => {
  const supplement: Duty = {
    kind: 'supplement',
    row: { ...request, waitingOn: 'CUSTOMER_SUPPLEMENT', lastAttemptReason: 'AUTHORIZED_DISPOSITION_PENDING' },
    disposed: { choice: 'CUSTOMER_SUPPLEMENT', disposer: 'iss#SYN-SUB-ANNA', reason: 'SYN', disposedAt: '2026-08-01T02:00:00Z' },
  };
  equal(dutyText(supplement, names), '付款检查没过，定了让客户补');
  match(dutyTrace(supplement, new Map([['iss#SYN-SUB-ANNA', '合成甲']])), /^合成甲 .* 定的$/);
  const rerun: Duty = { kind: 'stalled', row: { ...request, waitingSince: '2026-08-01T00:00:00Z', rerunRequestedAt: '2026-08-01T02:00:00Z', rerunRequestedBy: 'OPERATOR/iss#SYN-SUB-ANNA', rerunReason: '补登了' } };
  equal(dutyText(rerun, names), '已经请求过重新受理，等系统再跑');
  match(dutyTrace(rerun, new Map([['iss#SYN-SUB-ANNA', '合成甲']])), /^合成甲 .* 请求重新受理：补登了$/);
});

test('没过的检查逐条写；一条都没有的说数据不对，不当成没事', () => {
  const restricted = (restrictedItems: AuthorizedDispositionQueueEntry['restrictedItems']): Duty => ({ kind: 'restricted', row: { ...request, controlResultId: 'C1', restrictedItems } });
  match(dutyText(restricted([{ kind: 'CREDIT_CHECK', order: 1, basis: 'AVAILABLE_CREDIT_INSUFFICIENT' }]), names), /信用检查没过：可用额度不足/);
  match(dutyText(restricted([]), names), /数据不对/);
});

test('占着的钱写出占在哪；没记下的说先在结算那边放掉', () => {
  equal(dutyText(release(), names), '占在 〔LE-1〕 的账户 SYN-SA-1（CNY）');
  match(dutyText(release({ scopeRecorded: false, occupationScope: undefined }), names), /没记下占在哪个账户/);
  notEqual(dutyKey(release()), dutyKey(release({ controlResultId: 'C2' })));
});

test('客户要停：写为什么、处置过几次；谁提的、几时提的另起一句', () => {
  equal(dutyText(stop({ reason: '客户改主意', currentVersion: 2 }), names), '申请取消时货已收寄；客户改主意；已处置过 2 次');
  match(dutyTrace(stop({ requester: 'iss#SYN-SUB-ANNA' }), new Map([['iss#SYN-SUB-ANNA', '合成甲']])), /^代录 合成甲 .* 提的$/);
});

test('缺登记的不叫客服去催客户：缺价卡的指到价格表，别的说清等谁', () => {
  const registration = (reason?: string): Duty => ({ kind: 'registration', row: { ...request, waitingSince: '2026-08-01T01:00:00Z', lastAttemptReason: 'FINANCIAL_CONTROL_NOT_FORMED', lastAttemptSettlementReason: reason } });
  equal(dutyActions(registration('ESTIMATE_PRICE_CARD_NOT_CONFIGURED'))[0].label, '去价格表');
  deepEqual(dutyActions(registration('SYN-OTHER')), []);
  match(dutyWaitsFor(registration()), /管配置的人/);
  equal(dutySince(registration()), '2026-08-01T01:00:00Z');
});

test('停在路上的：派送任务没建起来又认得出运单的在运单上补，其余去运输那一页；一种授予都没有的不摆', () => {
  const unformed = goods({ kind: 'DELIVERY_TASK_NOT_FORMED', missing: ['DELIVERY_WINDOW'] }, { shipmentRequestId: 'SHR-SYN-1' });
  const [look] = dutyActions(unformed);
  ok(look.open && !look.hash);
  const [act] = dutyActions(goods({ carrier: 'C1' }));
  ok(act.hash);
  equal(mayTake(goods(), act, () => false), false);
  equal(mayTake(goods(), act, (decision) => decision === 'MANUAL_TRANSPORT_FACT_ENTRY'), true);
  equal(mayTake(unformed, look, () => false), true);
  notEqual(dutyKey(goods({ task: 'T1' })), dutyKey(goods({ task: 'T2' })));
});

test('不归我办的写清等哪一种授予', () => {
  match(dutyWaitsFor(review()), /要有「.+」授予的人来办/);
  match(dutyWaitsFor(goods()), /^调度：/);
});

test('列表状态底下那一句：只有还没受理的写在等谁，旧后端没答从何时等起的不写', () => {
  const row = (over: Partial<StalledAcceptanceEntry>) => waitingWord({ state: 'SUBMITTED', waitingSince: '2026-08-01T00:00:00Z', ...over });
  equal(row({ waitingOn: 'MANUAL_REVIEW' }), '等人复核');
  equal(row({ waitingOn: 'CUSTOMER_SUPPLEMENT' }), '等客户补资料');
  equal(row({ waitingOn: 'OPERATOR_REGISTRATION' }), '缺登记');
  equal(row({ waitingOn: 'AUTHORIZED_DISPOSITION' }), '付款检查没过');
  equal(row({}), '受理没跑完');
  equal(row({ waitingSince: undefined }), '');
  equal(row({ state: 'ACCEPTED' }), '');
});

test('等了多久：读不懂的时刻不写，不写成 0', () => {
  const now = Date.parse('2026-08-05T00:00:00Z');
  match(waitedText('2026-08-01T00:00:00Z', now), /^4 天/);
  equal(waitedText('读不懂', now), '');
});

test('件数没读到时只写这一队叫什么，不写成 0', () => {
  for (const task of shipmentTasks) ok(!/^\d/.test(taskLabel(task, null)) && taskLabel(task, null).length > 2, taskLabel(task, null));
  match(taskLabel('goods', 0), /^0 件/);
});
