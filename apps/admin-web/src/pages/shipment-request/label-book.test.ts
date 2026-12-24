import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { LabelManifestRow, LabelTransactionRow, UnlabelledParcelRow } from './api';
import {
  awaitsResult,
  batchesOf,
  formOf,
  labelActions,
  labelTransactionId,
  manifestActions,
  mayStep,
  parcelPill,
  tiedDecisionOf,
  transactionPill,
  transactionsOf,
  whyText,
  whyUnlabelled,
  whysOf,
} from './label-book';

const row = (parcelId: string, extra: Partial<LabelTransactionRow> = {}): LabelTransactionRow => ({
  transactionId: 'SYN-LT-1',
  parcelId,
  channelServicer: 'SYN-SUP',
  channelAccount: 'SYN-ACCT',
  accountHolder: 'SYN-HOLDER',
  settlementCounterparty: 'SYN-SUP',
  contract: 'SYN-AGR/v1',
  rate: 'SYN-PLAN/v1',
  responsibilityBasis: 'SYN-CLO',
  transactionResult: 'SUCCEEDED',
  finalized: true,
  hasParcelResult: true,
  parcelAccepted: true,
  parcelIdentifier: `NO-${parcelId}`,
  followUpKinds: [],
  continuedAttemptOpen: true,
  continuedAttemptDecided: false,
  establishedAt: '2026-08-01T00:00:00Z',
  labelDocuments: [],
  shipmentRequestId: 'SHR-SYN-1',
  ...extra,
});
const one = (...rows: LabelTransactionRow[]) => transactionsOf(rows)[0];
const steps = (transaction: ReturnType<typeof one>, connected = false) => labelActions(transaction, connected).map((action) => action.step);

test('按件摊开的几行收回一笔，次序照读口给的', () => {
  const made = transactionsOf([row('A'), row('B'), row('C', { transactionId: 'SYN-LT-2' })]);
  deepEqual(made.map((each) => [each.id, each.parcels.length]), [['SYN-LT-1', 2], ['SYN-LT-2', 1]]);
});

// Covers: 结果没回来的不能写成渠道没收；作废、换掉的不再写「出好了」。
test('一件与一笔走到哪', () => {
  equal(parcelPill(row('A', { hasParcelResult: false, parcelAccepted: false })).label, '还没结果');
  equal(parcelPill(row('A', { parcelAccepted: false })).label, '渠道没收');
  equal(parcelPill(row('A', { followUpKinds: ['CHANNEL_REFUND'] })).label, '出好了');
  equal(transactionPill(one(row('A'), row('B'))).label, '出好了');
  equal(transactionPill(one(row('A'), row('B', { parcelAccepted: false }))).label, '出好了 1 件，共 2 件');
  equal(transactionPill(one(row('A', { followUpKinds: ['CHANNEL_VOID'] }))).label, '作废了');
  equal(transactionPill(one(row('A', { followUpKinds: ['CHANNEL_VOID'] }), row('B', { parcelAccepted: false }))).label, '没有一张算数');
  equal(transactionPill(one(row('A', { transactionResult: 'RESULT_UNCERTAIN', finalized: false }))).label, '说不清收没收');
  equal(awaitsResult(one(row('A', { finalized: false }))), true);
});

// Covers: 接了接口的才给「发往渠道」与「查一次」；还没提交的录结果要两种授予（先替人标成已提交）；有了结局的件不给换。
test('一笔此刻能做的，与各要什么授予', () => {
  const made = one(row('A', { transactionResult: 'ESTABLISHED', finalized: false }));
  deepEqual(steps(made), ['result']);
  deepEqual(steps(made, true), ['dispatch', 'result']);
  const [result] = labelActions(made, false);
  equal(mayStep(result, (decision) => decision === 'LABEL_CHANNEL_RESULT_ENTRY'), false);
  equal(mayStep(result, () => true), true);
  deepEqual(steps(one(row('A', { transactionResult: 'SUBMITTED_TO_CHANNEL', finalized: false })), true), ['result', 'uncertain']);
  deepEqual(steps(one(row('A', { transactionResult: 'RESULT_UNCERTAIN', finalized: false })), true), ['result', 'settle']);
  deepEqual(steps(one(row('A'))), ['upload', 'replace', 'void', 'refund']);
  deepEqual(steps(one(row('A', { continuedAttemptOpen: false }))), ['upload', 'void', 'refund']);
  deepEqual(steps(one(row('A', { shipmentRequestId: undefined }))), ['upload', 'void', 'refund']);
  deepEqual(steps(one(row('A', { followUpKinds: ['CHANNEL_VOID'] }))), ['refund']);
  deepEqual(steps(one(row('A', { transactionResult: 'FAILED', parcelAccepted: false }))), []);
  const made2 = one(row('A'));
  const replace = labelActions(made2, false).find((action) => action.step === 'replace')!;
  deepEqual(formOf(replace, made2), { kind: 'issue', shipments: ['SHR-SYN-1'], replaces: made2 });
});

const parcel = (parcelId: string, extra: Partial<UnlabelledParcelRow> = {}): UnlabelledParcelRow => ({ parcelId, ...extra });
const last = (extra: Partial<NonNullable<UnlabelledParcelRow['lastTransaction']>> = {}) => ({ transactionId: 'SYN-LT-9', transactionResult: 'FAILED', channelAccount: 'SYN-ACCT', establishedAt: '2026-08-02T00:00:00Z', parcelAccepted: false, followUpKinds: [], ...extra });
const chosen = (conclusion: string, decidedAt = '2026-08-03T00:00:00Z') => ({ decisionId: 'SYN-CSDN-1', conclusion, mapping: 'SYN-MAP', decidedAt });

// Covers: 最近的一次说了算——比价比出单晚的照比价说，出单更晚的照那一笔说。
test('一件为什么还没有面单', () => {
  equal(whyUnlabelled(parcel('A')).kind, 'never');
  equal(whyUnlabelled(parcel('A', { lastSelection: chosen('TIED') })).kind, 'tied');
  equal(whyUnlabelled(parcel('A', { lastSelection: chosen('NONE_QUALIFIED') })).kind, 'none');
  equal(whyUnlabelled(parcel('A', { lastSelection: chosen('SELECTED') })).kind, 'stuck');
  equal(whyUnlabelled(parcel('A', { lastTransaction: last({ parcelResultReason: '地址不全' }), lastSelection: chosen('SELECTED', '2026-08-01T23:59:59Z') })).text, '渠道没收：地址不全');
  equal(whyUnlabelled(parcel('A', { lastTransaction: last({ parcelAccepted: true, followUpKinds: ['CHANNEL_VOID'] }) })).text, '上一张作废了');
  equal(whyUnlabelled(parcel('A', { lastTransaction: last({ parcelAccepted: true, followUpKinds: ['REPLACEMENT'] }) })).text, '上一张换掉了');
});

test('一票里几件缘故不同的分开数，要人先动手的在前', () => {
  const shipment = { parcels: [parcel('A'), parcel('B'), parcel('C', { lastSelection: chosen('TIED') })] };
  deepEqual(whysOf(shipment).map((why) => [why.kind, why.parcels.length]), [['tied', 1], ['never', 2]]);
  equal(whyText(shipment), '1 件几家一样便宜，等人定用哪家；2 件还没出过');
  equal(whyText({ parcels: [parcel('A'), parcel('B')] }), '还没出过');
  equal(tiedDecisionOf(shipment), 'SYN-CSDN-1');
  equal(tiedDecisionOf({ parcels: [parcel('A')] }), '');
});

// Covers: 一笔只照头一件比价，重量尺寸不同的不能并在一笔；没读到重量的各归各；照哪一笔再出的也分开。
test('一票分成几笔出', () => {
  const box = { length: '20', width: '15', height: '10', unit: 'CM' };
  const measured = [
    { parcelId: 'A', declaredWeightValue: '1.00', declaredWeightUnit: 'KG', dimensions: box },
    { parcelId: 'B', declaredWeightValue: '1.00', declaredWeightUnit: 'KG', dimensions: box },
    { parcelId: 'C', declaredWeightValue: '2.00', declaredWeightUnit: 'KG', dimensions: box },
  ];
  deepEqual(batchesOf(['A', 'B', 'C'], measured, []).map((batch) => batch.parcels), [['A', 'B'], ['C']]);
  deepEqual(batchesOf(['A', 'B'], [], []).map((batch) => batch.parcels), [['A'], ['B']]);
  const again = batchesOf(['A', 'B', 'C'], measured, [parcel('A', { lastTransaction: last() }), parcel('C', { lastTransaction: last({ transactionId: 'SYN-LT-8', parcelAccepted: true, followUpKinds: ['CHANNEL_VOID'] }) })]);
  deepEqual(again.map((batch) => [batch.parcels, batch.prior]), [
    [['A'], { transaction: 'SYN-LT-9', link: 'RETRY' }],
    [['B'], undefined],
    [['C'], { transaction: 'SYN-LT-8', link: 'REPLACEMENT' }],
  ]);
});

test('面单交易的号带着运单号，不带认不得的字符', () => {
  equal(labelTransactionId('IDP2026 /01', () => 0), 'LT-IDP202601-AAAAA');
});

test('有了结果的清单不再给办；没接接口的只给录结果', () => {
  const manifest = (state: string) => ({ manifest: 'SYN-MF-1', state }) as LabelManifestRow;
  const labels = (state: string, connected: boolean, may = () => true) => manifestActions(manifest(state), connected, may).map((action) => action.label);
  deepEqual(labels('ESTABLISHED', true), ['发往渠道', '录结果']);
  deepEqual(labels('ESTABLISHED', false), ['录结果']);
  deepEqual(labels('RESULT_UNCERTAIN', true), ['录结果']);
  deepEqual(labels('ACCEPTED', true), []);
  deepEqual(labels('ESTABLISHED', true, () => false), []);
  ok(!labels('REJECTED', true).length);
});
