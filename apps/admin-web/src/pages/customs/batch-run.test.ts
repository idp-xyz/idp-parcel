import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiResult } from '../catalogue-api';
import type { CloseRow, DeclareRow, ReceiptRow } from './batch-plan';
import { emptyReceipt } from './batch-receipts';
import { closeSteps, declareGaps, declareSteps, receiptSteps, runBatch, type BatchPost, type BatchResult } from './batch-run';

const record = {
  case: 'SYN-CASE-1',
  jurisdiction: 'SYN',
  direction: 'EXPORT',
  procedure: 'SYN-PROC',
  obligation: 'SYN-PROC/SYN-WB-1',
  establishedAt: '',
  parcels: [{ parcel: 'DPCL-1', customer: 'SYN', sourceRef: 'SYN' }],
  roles: [],
  units: [],
};
const base = { key: 'SYN-CASE-1', record, number: 'SYN-CC-1', unit: 'DU-1', gaps: [] };
const now = () => '2026-12-23T06:00:00Z';
const declareRow: DeclareRow = { ...base, ready: false, authorized: false, dossier: 'D/DU-1', roles: 'R/1', target: 'SYN-TARGET', handling: 'OWN' };
const input = { basis: 'SYN-CHECK-1', target: '', handling: '' };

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
  const calls: { path: string; body: unknown }[] = [];
  const post = (async (path: string, body: unknown) => {
    calls.push({ path, body });
    return over[path] ?? outcome(landed[path]);
  }) as BatchPost;
  return { calls, post };
}

test('申报一张：就绪、授权、提交、由谁报关依次交；登过的跳过', async () => {
  const { calls, post } = recorder();
  const total = await runBatch([{ key: 'A', steps: declareSteps(declareRow, input, now) }], () => {}, post);
  deepEqual(total, { done: 1, stopped: 0 });
  deepEqual(calls.map((call) => call.path), Object.keys(landed).slice(0, 4));
  deepEqual(calls[2].body, { unitId: 'DU-1', caseId: 'SYN-CASE-1', procedure: 'SYN-PROC', members: ['DPCL-1'], dossier: 'D/DU-1', roles: 'R/1', target: 'SYN-TARGET' });
  equal(declareSteps({ ...declareRow, ready: true, authorized: true, handling: '' }, input, now).length, 1);
  deepEqual(declareGaps({ ...declareRow, target: '' }, { ...input, basis: '' }), ['填资料核对单号', '填申报通道']);
});

test('没有授予的那一步：前面照办，后面各单走到那里就停、不再去碰', async () => {
  const { calls, post } = recorder({ '/customs-submission-authorizations': { kind: 'notGranted' } as ApiResult<never> });
  const results = new Map<string, BatchResult>();
  const jobs = ['A', 'B'].map((key) => ({ key, steps: declareSteps(declareRow, input, now) }));
  const total = await runBatch(jobs, (key, result) => void results.set(key, result), post);
  deepEqual(total, { done: 0, stopped: 2 });
  deepEqual(calls.map((call) => call.path), ['/customs-readiness-registrations', '/customs-submission-authorizations', '/customs-readiness-registrations']);
  ok(results.get('B')?.text.startsWith('停在「确认提交授权」'));
});

test('一张没受理不影响下一张，原因照答复说', async () => {
  let turn = 0;
  const post = (async (path: string) => {
    if (path === '/customs-case-closures' && (turn += 1) === 1) return outcome({ outcome: 'BLOCKED' });
    return outcome(landed[path]);
  }) as BatchPost;
  const row: CloseRow = { ...base, releasedAt: now(), actions: [], catalogued: true, items: [] };
  const results: BatchResult[] = [];
  const total = await runBatch(['A', 'B'].map((key) => ({ key, steps: closeSteps(row, now) })), (_key, result) => void results.push(result), post);
  deepEqual(total, { done: 1, stopped: 1 });
  equal(results[0].text, '停在「关闭清关单」：还有未了结的事项，不能关闭');
});

test('检查没过就停下，不接着关单', async () => {
  const { calls, post } = recorder({ '/customs-release-gate-verifications': outcome({ outcome: 'RECORDED', conclusion: 'UNMET' }) });
  const items: CloseRow['items'] = [{ obligation: '放行', state: 'CONCLUDED', basis: 'MANUAL/R', appliesFrom: now() }];
  const steps = closeSteps({ ...base, releasedAt: now(), actions: ['OUTBOUND_RELEASE'], catalogued: false, items }, now);
  equal(steps.length, 4);
  let text = '';
  await runBatch([{ key: 'A', steps }], (_key, result) => void (text = result.text), post);
  equal(calls.length, 1);
  equal(text, '停在「放行检查」：出库这一步的结论是未满足');
});

test('回执：填了哪几格登哪几步，放行带完整放行与发出机构，标识由批次、层与受理号定', () => {
  const row: ReceiptRow = { ...base, version: 'V-1', attempt: 2, sent: false, accepted: false, role: 'SYN-CUSTOMS' };
  const at = '2026-12-23T05:00:00Z';
  const shared = { original: 'SYN-MAIL-1', role: '' };
  const steps = receiptSteps(row, { ...emptyReceipt, number: '5316', lodgedAt: at, acceptedAt: at, releasedAt: at, raw: '一行原文' }, shared);
  equal(steps.length, 3);
  deepEqual(steps[0].payload(), { version: 'V-1', original: 'SYN-MAIL-1', lodgedAt: at, reference: '5316' });
  deepEqual(steps[2].payload(), {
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
  equal(receiptSteps({ ...row, sent: true, accepted: true }, { ...emptyReceipt, number: '1', lodgedAt: at, acceptedAt: at }, shared).length, 0);
});
