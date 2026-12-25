import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { AdmissionJudgementBody, CustomsCaseBody, SubmissionVersionBody } from './api';
import { actOf, alsoOf, turnOf } from './case-acts';
import { accepted, caseOf, released, resultOf, unitOf, versionOf } from './case-samples';
import { basisText, caseNote, credentialPill, reviewWhy, sourceText, stuckOn, taskSteps, taskWords, weightMoved, weightText } from './case-words';
import { caseTasks } from './cases-address';
import { customsCaseClosureDecision, customsDeclarationSubmissionDecision, customsManualLodgementDecision, customsResultEntryDecision, customsSubmissionAuthorizationDecision } from '../operator-grants';

const at = '2026-12-22T00:00:00Z';
const on = (nextStep: CustomsCaseBody['nextStep'], results: ReturnType<typeof accepted>[] = [], over: Partial<CustomsCaseBody> = {}) => caseOf({ nextStep, units: [unitOf('DU-1', { results })], ...over });

test('每一队都有叫法；五步各对着一队', () => {
  for (const task of caseTasks) ok(taskWords[task].text && taskWords[task].why && taskWords[task].none, task);
  deepEqual(Object.values(taskSteps).sort(), ['AWAIT_RECEIPT', 'CLOSE', 'DECLARE', 'LODGE', 'REVIEW']);
});

test('走到哪一步说成一句：没读到登过什么就不说到那么细', () => {
  const declare = caseOf({ nextStep: 'DECLARE' });
  equal(caseNote(declare), '还没提交申报');
  equal(caseNote(declare, {}), '资料还没核对');
  equal(caseNote(declare, { readiness: { reference: 'R', statedAt: at } }), '资料齐了，等授权');
  equal(caseNote(declare, { readiness: { reference: 'R', statedAt: at, revokedAt: at } }), '资料还没核对');
  equal(caseNote(declare, { readiness: { reference: 'R', statedAt: at }, authority: { reference: 'A', statedAt: at } }), '资料齐了、授权了，等提交');
  equal(caseNote(on('AWAIT_RECEIPT')), '递过去了，等海关受理');
  equal(caseNote(on('AWAIT_RECEIPT', [accepted('DU-1')])), '海关受理了，等放行');
  equal(caseNote(on('CLOSE', [released('DU-1')])), '海关放行了，核对完就关');
  const seized = resultOf('DU-1', 'DISPOSITION_DECISION', { occurredAt: '2026-12-22T09:00:00Z' });
  ok(caseNote(on('CLOSE', [released('DU-1'), seized])).includes('处置决定'));
  const open = { registeredAt: at, items: [{ obligation: '缴税', scope: 'DU-1', state: 'UNRESOLVED', basis: '等', appliesFrom: at }] };
  ok(caseNote(on('CLOSE', [released('DU-1')], { checklist: open })).includes('1 项'));
  // 有一件没报、有一批撤销了，都说出来。
  const more = { parcels: ['DPCL-SYNNEW', 'DPCL-LEFT'].map((parcel) => ({ parcel, customer: 'SYN', sourceRef: 'SYN' })) };
  equal(caseNote(on('DECLARE', [released('DU-1')], more)), '还有 1 件没报');
  const gone = caseOf({ nextStep: 'DECLARE', units: [unitOf('DU-1', { readiness: { reference: 'R', statedAt: at, revokedAt: at } })] });
  equal(caseNote(gone, {}), '批次 DU-1 撤销了，换一个批次重报，资料还没核对');
});

test('轮到的那一步以外还能办的也给键：几批走到不同步、货没报完、放行不了要关掉', () => {
  const all = () => true;
  const acts = (record: CustomsCaseBody, next: Parameters<typeof alsoOf>[2] = null) => alsoOf(record, all, next).map(({ act }) => act);
  const sent = versionOf('DU-1', { attempts: [{ sequence: 1, target: 'T', result: 'PENDING_CONFIRMATION', receipts: [], sendFact: { sentAt: at, outcome: 'PENDING_CONFIRMATION' } }] });
  const waiting = unitOf('DU-1', { submission: sent });
  deepEqual(acts(caseOf({ nextStep: 'DECLARE', units: [waiting] }), {}), ['receipt', 'close']);
  deepEqual(acts(caseOf({ nextStep: 'REVIEW', units: [waiting] })), ['receipt', 'close']);
  deepEqual(acts(caseOf({ nextStep: 'AWAIT_RECEIPT', units: [waiting] })), []);
  deepEqual(acts(on('CLOSE', [released('DU-1')])), []);
  deepEqual(acts(on('CLOSED', [released('DU-1')], { closure: { decidedBy: 'X', cutoffAt: at, verifiedAt: at, closedAt: at, itemCount: 1, reopenCount: 0 } })), []);
  deepEqual(alsoOf(caseOf({ nextStep: 'REVIEW', units: [waiting] }), () => false, null), []);
});

test('要人看的说是哪一处：前后不一、只放一部分、附条件、另有决定、没发出去', () => {
  const why = (...results: ReturnType<typeof accepted>[]) => reviewWhy(on('REVIEW', results));
  ok(why(released('DU-1', { standing: 'CONFLICTING' })).includes('前后不一'));
  equal(why(released('DU-1', { release: { kind: 'PARTIAL', authority: 'X', scope: 'DU-1' } })), '海关只放行了一部分');
  equal(why(released('DU-1', { release: { kind: 'CONDITIONAL', authority: 'X', scope: 'DU-1', condition: '补交合同' } })), '海关附了条件：补交合同');
  ok(why(resultOf('DU-1', 'PROCESS_DECISION', { rawSemantics: '开箱查验' })).endsWith('：开箱查验'));
  const failed = versionOf('DU-1', { attempts: [{ sequence: 1, target: 'T', result: 'FAILED', receipts: [], sendFact: { sentAt: at, outcome: 'FAILED' } }] });
  equal(reviewWhy(caseOf({ units: [unitOf('DU-1', { submission: failed })] })), '申报没发出去');
});

test('下一步的键按授予给：没有的看得到等谁；资料登过了只有授权授予的能接着办', () => {
  const may = (...held: string[]) => (decision: string) => held.includes(decision);
  const turn = (nextStep: CustomsCaseBody['nextStep'], ...held: string[]) => turnOf({ nextStep }, may(...held));
  equal(actOf(turn('DECLARE', customsDeclarationSubmissionDecision)), 'declare');
  equal(actOf(turn('LODGE', customsManualLodgementDecision)), 'receipt');
  equal(actOf(turn('AWAIT_RECEIPT', customsResultEntryDecision)), 'receipt');
  equal(actOf(turn('CLOSE', customsCaseClosureDecision)), 'close');
  for (const step of ['DECLARE', 'LODGE', 'AWAIT_RECEIPT', 'CLOSE'] as const) {
    const wait = turn(step);
    ok(wait && 'waits' in wait && !/[A-Z_]{4,}/.test(wait.waits), step);
  }
  equal(turn('CLOSED'), null);
  const ready = { readiness: { reference: 'R', statedAt: at } };
  const authorize = turnOf({ nextStep: 'DECLARE' }, may(customsSubmissionAuthorizationDecision), ready);
  ok(authorize && 'act' in authorize && authorize.label === '授权');
  const submitOnly = turnOf({ nextStep: 'DECLARE' }, may(customsDeclarationSubmissionDecision), ready);
  ok(submitOnly && 'waits' in submitOnly);
});

test('毛重：申报时多重、后来变没变，没称过的不说成复测', () => {
  const said = (memberWeights: SubmissionVersionBody['memberWeights'], state: string, grossWeight?: string) => weightText({ memberWeights }, state ? [{ parcel: 'P', state, grossWeight, grossWeightUnit: 'KG' }] : undefined, 'P');
  const weighed = [{ parcel: 'P', grossWeight: '2.1', grossWeightUnit: 'KG', measurementSource: 'M', measuredAt: at }];
  const declared = '申报毛重 2.1 KG（2026-12-22 00:00:00 UTC 称的）';
  equal(said(weighed, 'SAME', '2.1'), declared);
  equal(said(weighed, ''), declared);
  equal(said(weighed, 'CHANGED', '3'), `${declared}，后来又称了 3 KG`);
  equal(said([], 'CHANGED', '3'), '申报时没称过，后来称出 3 KG');
  ok(said(weighed, 'NONE_NOW').includes('作废'));
  equal(weightMoved([{ parcel: 'A', state: 'CHANGED' }, { parcel: 'B', state: 'SAME' }]), 1);
  equal(weightMoved(undefined), 0);
});

test('卡在什么上只说没过的那几项，不露代码；凭证快到期、过期、没到日子分开说', () => {
  const findings: AdmissionJudgementBody['findings'] = [
    { action: 'OUTBOUND_RELEASE', answer: 'ADMITTED', bases: [] },
    { action: 'CROSS_CUSTOMS_MOVEMENT', answer: 'UNDECIDED', bases: [] },
  ];
  const said = stuckOn({ findings });
  ok(said.startsWith('跨关区移动：') && !said.includes('出库') && !/[A-Z_]{4,}/.test(said), said);
  equal(stuckOn({ findings: findings.slice(0, 1) }), '');
  const now = Date.parse('2026-12-25T00:00:00Z');
  const pill = (validFrom: string, validTo: string) => credentialPill({ validFrom, validTo }, now).label;
  equal(pill('2026-01-01T00:00:00Z', '2026-12-25T00:00:00Z'), '过期了');
  equal(pill('2026-01-01T00:00:00Z', '2027-01-04T00:00:00Z'), '还有 10 天到期');
  equal(pill('2027-01-01T00:00:00Z', '2028-01-01T00:00:00Z'), '还没到日子');
  equal(pill('2026-01-01T00:00:00Z', '2028-01-01T00:00:00Z'), '有效');
  equal(sourceText('MANUAL/DU-1/X'), 'DU-1/X');
});

test('核对凭海关答复了结的说成那一条答复，凭别的照写的念', () => {
  const record = caseOf({ units: [unitOf('SYN-DU-1', { results: [resultOf('SYN-DU-1', 'RELEASE_RESULT', { source: 'MANUAL/SYN-DU-1/R' })] })] });
  equal(basisText('MANUAL/SYN-DU-1/R', record), '海关「全部放行」的答复');
  equal(basisText('MANUAL/SYN-TAX-1', record), 'SYN-TAX-1');
});
