import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiResult } from '../catalogue-api';
import { customsDeclarationSubmissionDecision, customsSubmissionAuthorizationDecision, releaseGateVerificationDecision } from '../operator-grants';
import type { CloseRow, DeclareRow, ReceiptRow } from './case-plan';
import { emptyReceipt } from './case-receipts';
import { closeSteps, declareSteps, establishStep, receiptSteps, revokeStep, stepsJob, type Post, type Progresses, type Step } from './case-run';
import { caseOf } from './case-samples';

const now = '2026-12-23T06:00:00Z';
const record = caseOf({ case: 'SYN-CASE-1', procedure: 'SYN-PROC' });
const base = { key: 'SYN-CASE-1', record, number: 'SYN-CC-1', unit: 'DU-1', gaps: [], alone: '' };
const declareRow: DeclareRow = { ...base, members: ['DPCL-1'], ready: false, authorized: false, dossier: 'D/DU-1', roles: 'R/1', target: 'SYN-TARGET', handling: 'OWN' };
const closing: CloseRow = { ...base, checks: [], listed: true, held: [], items: [], scope: 'DU-1', releasedAt: now, left: [] };
const input = { basis: 'SYN-CHECK-1', target: '', handling: '' };
const all = () => true;

const outcome = (body: object): ApiResult<never> => ({ kind: 'outcome', status: 200, body: body as never });
const landed: Record<string, object> = {
  '/customs-readiness-registrations': { outcome: 'REGISTERED' },
  '/customs-submission-authorizations': { outcome: 'AUTHORIZATION_CONFIRMED' },
  '/customs-declaration-submissions': { outcome: 'DECLARATION_SUBMITTED', versionId: 'V-1' },
  '/customs-declaration-handlings': { outcome: 'HANDLING_STATED' },
  '/customs-release-gate-verifications': { outcome: 'RECORDED', conclusion: 'MET' },
  '/customs-closure-obligation-catalog-registrations': { outcome: 'REGISTERED' },
  '/customs-closure-obligation-registrations': { outcome: 'REGISTERED' },
  '/customs-case-closures': { outcome: 'CLOSED' },
};
function recorder(over: Record<string, ApiResult<never>> = {}) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const post = (async (path: string, body: Record<string, unknown>) => {
    calls.push({ path, body });
    return over[path] ?? outcome(landed[path]);
  }) as Post;
  return { calls, post, paths: () => calls.map(({ path }) => path) };
}
const run = (steps: readonly Step[], post: Post, memory: Progresses = new Map()) => stepsJob('A', 'SYN-CC-1', steps, '办好了', memory, post).run(now);

test('申报一张：就绪、授权、提交、由谁报关依次交；登过的跳过', async () => {
  const { calls, post, paths } = recorder();
  deepEqual(await run(declareSteps(declareRow, input, all).steps, post), { done: true, text: '办好了' });
  deepEqual(paths(), Object.keys(landed).slice(0, 4));
  deepEqual(calls[0].body, { unitId: 'DU-1', basisRef: 'SYN-CHECK-1', judgedAt: now });
  deepEqual(calls[2].body, { unitId: 'DU-1', caseId: 'SYN-CASE-1', procedure: 'SYN-PROC', members: ['DPCL-1'], dossier: 'D/DU-1', roles: 'R/1', target: 'SYN-TARGET' });
  equal(declareSteps({ ...declareRow, ready: true, authorized: true, handling: '' }, input, all).steps.length, 1);
});

test('只走到自己有授予的那一步，停在谁那里说出来', () => {
  const only = (...held: string[]) => declareSteps(declareRow, input, (decision) => held.includes(decision));
  const half = only(customsDeclarationSubmissionDecision);
  deepEqual([half.steps.length, half.rest.startsWith('「授权提交」')], [1, true]);
  equal(only(customsSubmissionAuthorizationDecision).steps.length, 0);
  const authorize = declareSteps({ ...declareRow, ready: true }, input, (decision) => decision === customsSubmissionAuthorizationDecision);
  deepEqual([authorize.steps.length, authorize.rest.startsWith('「提交申报」')], [1, true]);
});

test('停在半路的再按一次，从停下的那一步接着，成了的不再交', async () => {
  const memory: Progresses = new Map();
  const { steps } = declareSteps(declareRow, input, all);
  const refused = recorder({ '/customs-declaration-submissions': outcome({ outcome: 'DECLARATION_UNDECIDED', undecidedReason: 'CASE_LOOKUP_UNAVAILABLE' }) });
  const first = await run(steps, refused.post, memory);
  equal(first.done, false);
  ok(first.text.startsWith('停在「提交申报」：此刻读不到清关单'), first.text);
  const again = recorder();
  equal((await run(steps, again.post, memory)).done, true);
  deepEqual(again.paths(), ['/customs-declaration-submissions', '/customs-declaration-handlings']);
});

test('没受理的说出点了名的那几样：哪几件、哪几项、凭哪条规则', async () => {
  const say = async (path: string, body: object, step: Step) => (await run([step], recorder({ [path]: outcome(body) }).post)).text;
  const establish = establishStep({ jurisdiction: 'J', direction: 'IMPORT', procedure: 'P', obligation: 'O', parcels: ['DPCL-1'], roles: [] });
  ok((await say('/customs-cases', { outcome: 'PARCEL_NOT_ACCEPTED', unacceptedParcels: ['DPCL-1', 'DPCL-2'] }, establish)).endsWith('：1、2'));
  ok((await say('/customs-cases', { outcome: 'NOT_REQUIRED', basis: '低值免单' }, establish)).endsWith('：低值免单'));
  const [close] = closeSteps(closing, [], true, all);
  ok((await say('/customs-case-closures', { outcome: 'BLOCKED', blockingItems: [{ obligation: '缴税', state: 'UNRESOLVED' }] }, close)).includes('：缴税（'));
  ok((await say('/customs-case-closures', { outcome: 'SOMETHING_NEW' }, close)).includes('不认得'));
});

test('放行检查没过就停下，不接着关单；没有放行检查授予的不查，照关', async () => {
  const refused = recorder({ '/customs-release-gate-verifications': outcome({ outcome: 'RECORDED', conclusion: 'UNMET' }) });
  const row: CloseRow = { ...closing, checks: [{ unit: 'DU-1', action: 'OUTBOUND_RELEASE', procedure: 'SYN-PROC' }], listed: false };
  const items: CloseRow['items'] = [{ obligation: '放行', state: 'CONCLUDED', basis: 'MANUAL/R', appliesFrom: now }];
  const steps = closeSteps(row, items, true, all);
  equal(steps.length, 4);
  const reading = await run(steps, refused.post);
  deepEqual([refused.calls.length, reading.done], [1, false]);
  ok(reading.text.startsWith('停在「放行检查」：出库这一步没过'), reading.text);
  equal(closeSteps(row, items, true, (decision) => decision !== releaseGateVerificationDecision).length, 3);
  // 还有没了结的：只登核对，不查也不关。
  deepEqual(closeSteps(row, items, false, all).map(({ label }) => label), ['建核对清单', '登核对']);
});

test('核对项：交给别人的带交给谁，说法不一的带是哪几样，别的不带', async () => {
  const { calls, post } = recorder();
  const extra = { basis: 'B', appliesFrom: now, handedTo: 'SYN-BROKER', conflictsWith: ['甲', '乙'] };
  await run(closeSteps(closing, [{ obligation: '缴税', state: 'HANDED_OVER', ...extra }, { obligation: '查验', state: 'CONFLICT', ...extra }, { obligation: '放行', state: 'CONCLUDED', ...extra }], false, all), post);
  deepEqual(calls.map(({ body }) => [body.handedTo, body.conflictsWith]), [['SYN-BROKER', undefined], [undefined, ['甲', '乙']], [undefined, undefined]]);
});

test('回执：填了哪几格登哪几步，放行带完整放行与发出机构，标识由批次、层与受理号定', () => {
  const row: ReceiptRow = { ...base, version: 'V-1', fixedAt: now, attempt: 2, sent: false, accepted: false, sentAt: '', acceptedAt: '', role: 'SYN-CUSTOMS' };
  const at = '2026-12-23T05:00:00Z';
  const shared = { original: 'SYN-MAIL-1', role: '' };
  const steps = receiptSteps(row, { ...emptyReceipt, number: '5316', lodgedAt: at, acceptedAt: at, releasedAt: at, raw: '一行原文' }, shared);
  equal(steps.length, 3);
  deepEqual(steps[0].body, { version: 'V-1', original: 'SYN-MAIL-1', lodgedAt: at, reference: '5316' });
  deepEqual(steps[2].body, {
    sourceId: 'DU-1/RELEASE_RESULT/5316',
    layer: 'RELEASE_RESULT',
    role: 'SYN-CUSTOMS',
    rawSemantics: '一行原文',
    claimedVersion: 'V-1',
    attempt: 2,
    scope: 'DU-1',
    occurredAt: at,
    original: 'SYN-MAIL-1',
    release: { kind: 'FULL', authority: 'SYN-CUSTOMS' },
  });
  equal(receiptSteps(row, emptyReceipt, shared).length, 0);
});

test('重报的带上换掉的是哪一批；单张清空的由谁报关不再写', () => {
  const body = (row: DeclareRow) => declareSteps(row, input, all).steps.find(({ label }) => label === '提交申报')?.body as Record<string, unknown>;
  equal(body({ ...declareRow, replaces: 'DU-0' }).replacesUnit, 'DU-0');
  equal('replacesUnit' in body(declareRow), false);
  equal(declareSteps({ ...declareRow, handling: '' }, input, all).steps.length, 3);
});

test('册上先有了一份的不说成照这次填的办好了；自己先前送过、没等到答复的才算自己的', async () => {
  const establish = establishStep({ jurisdiction: 'J', direction: 'IMPORT', procedure: 'P', obligation: 'O', parcels: ['DPCL-1'], roles: [] });
  const there = outcome({ outcome: 'EXISTING', documentNumber: 'SYN-CC-9' });
  const first = await run([establish], recorder({ '/customs-cases': there }).post);
  deepEqual([first.done, first.over], [false, true]);
  ok(first.text.includes('SYN-CC-9') && first.text.includes('没有另建'), first.text);
  const memory: Progresses = new Map();
  equal((await run([establish], recorder({ '/customs-cases': { kind: 'transport', message: '' } }).post, memory)).done, false);
  equal((await run([establish], recorder({ '/customs-cases': there }).post, memory)).done, true);
  const row: ReceiptRow = { ...base, version: 'V-1', fixedAt: now, attempt: 1, sent: false, accepted: false, sentAt: '', acceptedAt: '', role: 'SYN-CUSTOMS' };
  const [lodge] = receiptSteps(row, { ...emptyReceipt, lodgedAt: now }, { original: 'O', role: '' });
  const sent = await run([lodge], recorder({ '/customs-declaration-manual-lodgements': outcome({ outcome: 'DECLARATION_ALREADY_SENT', sentAt: '2026-12-23T05:00:00Z' }) }).post);
  ok(!sent.done && sent.text.includes('2026-12-23 05:00:00'), sent.text);
});

test('与册上另一条矛盾的已经记下了：再按一次答已经有了，也照旧说矛盾，不接着登放行', async () => {
  const row: ReceiptRow = { ...base, version: 'V-1', fixedAt: now, attempt: 1, sent: true, accepted: false, sentAt: now, acceptedAt: '', role: 'SYN-CUSTOMS' };
  const steps = receiptSteps(row, { ...emptyReceipt, number: '1', acceptedAt: now, releasedAt: now }, { original: 'O', role: '' });
  const path = '/customs-external-result-manual-registrations';
  const memory: Progresses = new Map();
  const torn = await run(steps, recorder({ [path]: outcome({ outcome: 'LAYER_CONFLICT' }) }).post, memory);
  const again = recorder({ [path]: outcome({ outcome: 'EXISTING_RESULT' }) });
  const second = await run(steps, again.post, memory);
  deepEqual([torn.done, second.done, again.calls.length], [false, false, 1]);
  equal(second.text, torn.text);
});

test('撤销过的再撤一次也算成', async () => {
  const { calls, post } = recorder({ '/customs-readiness-revocations': outcome({ outcome: 'ALREADY_REVOKED' }) });
  equal((await run([revokeStep('DU-1', ' 资料错了 ')], post)).done, true);
  deepEqual(calls[0].body, { unitId: 'DU-1', cause: '资料错了', at: now });
});
