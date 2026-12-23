// Covers: 「索赔范围与申请人」：哪份合同在用、规则算不算数、行怎么摆
import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { CustomerContractRecord } from '../party/api';
import type { ClaimEligibilityRecord } from './catalogue-api';
import { claimRows, contractsOf, peopleOf, revisable, sameList, scopesOf, toggled, unscoped, usualScope } from './claim-rules';

const now = Date.parse('2026-12-20T00:00:00Z');
const version = (objectId: string, over: object = {}) => ({ objectId, version: 'v1', scope: 'SC-1', status: 'EFFECTIVE', effectiveStartsAt: '2026-01-01T00:00:00Z', customerAccountId: 'A1', ...over }) as unknown as CustomerContractRecord;
const scope = (contract: string, over: object = {}): ClaimEligibilityRecord => ({ contract, customer: 'A1', version: 'V1', approvedBy: 'S', coveredKinds: ['LOSS'], ...over });
const clients = [{ account: 'A1', name: '甲', title: '甲', live: true, gone: '' as const }, { account: 'A2', name: '乙', title: '乙', live: false, gone: '' as const }];

test('合同照此刻在用的那一版认；全用完的、册里没有的算结束', () => {
  const list = contractsOf([version('C1'), version('C1', { version: 'v2', effectiveStartsAt: '2027-01-01T00:00:00Z', scope: 'SC-9' }), version('C2', { status: 'EXPIRED', effectiveEndsAt: '2026-06-01T00:00:00Z' }), version('C3', { effectiveStartsAt: '2027-01-01T00:00:00Z' })], [scope('GONE')], now);
  deepEqual(Object.fromEntries(list.map((c) => [c.contract, [c.live, c.over, c.scope]])), { C1: [true, false, 'SC-1'], C2: [false, true, 'SC-1'], C3: [false, false, 'SC-1'], GONE: [false, true, ''] });
  equal(contractsOf(null, [scope('GONE')], now)[0].over, false);
});

test('规则上写的客户和合同指名的对不上，等于没定', () => {
  const list = contractsOf([version('C1'), version('C2')], [], now);
  const scopes = scopesOf([scope('C1'), scope('C2', { customer: 'A9' })], list);
  deepEqual([...scopes.keys()], ['C1']);
  deepEqual(unscoped(list, scopes).map((c) => c.contract), ['C2']);
  // 旧后端不带客户，照样算数。
  equal(scopesOf([scope('C1', { customer: undefined })], list).has('C1'), true);
});

test('次序不算改；点一下加上，再点一下去掉', () => {
  equal(sameList(['LOSS', 'DELAY'], ['DELAY', 'LOSS']), true);
  deepEqual(toggled(['LOSS'], 'DELAY'), ['LOSS', 'DELAY']);
  deepEqual(toggled(['LOSS'], 'LOSS'), []);
  deepEqual(toggled(undefined, 'LOSS'), ['LOSS']);
});

test('没设过的合同照用得最多的那一套设', () => {
  deepEqual(usualScope(new Map([['C1', ['LOSS', 'DAMAGE']], ['C2', ['DAMAGE', 'LOSS']], ['C3', ['LOSS']]])), ['DAMAGE', 'LOSS']);
  deepEqual(usualScope(new Map()), []);
});

test('旧后端不给旧版的，登过的就不能改', () => {
  equal(revisable(undefined), true);
  equal(revisable({ earlier: [] }), true);
  equal(revisable({}), false);
  deepEqual([...peopleOf([{ customer: 'A1', version: 'V1', approvedBy: 'S', applicants: [] }])], [['A1', []]]);
});

test('行：没定的客户排前，结束的合同收着；点了待办只留没定的；搜得到人', () => {
  const list = contractsOf([version('C1'), version('C2', { customerAccountId: 'A2' }), version('C3', { status: 'EXPIRED', effectiveEndsAt: '2026-06-01T00:00:00Z' })], [], now);
  const scopes = new Map([['C1', ['LOSS']]]);
  const rows = (over: object = {}, turned = new Set<string>()) => claimRows(clients, list, scopes, new Set(), { customer: (a) => (a === 'A1' ? 'SYN-王一' : ''), contract: () => '丢失' }, { phrase: '', task: false, ended: false, ...over }, turned).map((row) => row.key);
  deepEqual(rows(), ['client A2', 'contract C2', 'client A1', 'contract C1']);
  deepEqual(rows({ ended: true }), ['client A2', 'contract C2', 'client A1', 'contract C1', 'contract C3']);
  deepEqual(rows({ task: true }), ['client A2', 'contract C2']);
  deepEqual(rows({ phrase: '王一' }), ['client A1', 'contract C1', 'contract C3']);
  deepEqual(rows({}, new Set(['client A1'])), ['client A2', 'contract C2', 'client A1']);
});
