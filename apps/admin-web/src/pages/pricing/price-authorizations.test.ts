import { test } from 'node:test';
import { deepEqual } from 'node:assert/strict';
import type { AuthorizationRuleRecord, PricePolicyRecord } from '../party/api';
import { priceAuthorizations } from './price-authorizations';

const now = new Date('2026-12-15T00:00:00Z');
const rule = (objectId: string, of: Partial<AuthorizationRuleRecord> = {}): AuthorizationRuleRecord => ({
  objectId, version: 'v1', scope: 'SYN-SC', status: 'EFFECTIVE', effectiveStartsAt: '2026-12-01T00:00:00Z', publishedAt: '2026-12-01T00:00:00Z',
  cancellationAuthorityDeclared: false, cancellationAuthorities: [], pricePolicy: 'SYN-PP-BUY', ...of,
});
const policy = (objectId: string, direction: string, of: Partial<PricePolicyRecord> = {}): PricePolicyRecord => ({
  objectId, version: 'v1', direction, planRef: 'SYN-P', planDirection: direction, bindingConversion: 'NONE', policyScope: 'SYN-SC',
  effectiveStartsAt: '2026-12-01T00:00:00Z', registeredAt: '2026-12-01T00:00:00Z', caliberDeclared: false, ...of,
});

// Covers: 只挑服务端认的那几条：在效力内、指名了同方向的在用价格政策；没指名的、收尾的、没到日子的、政策方向说不清的都不列。
test('能用来定价的授权', () => {
  const policies = [policy('SYN-PP-BUY', 'BUY'), policy('SYN-PP-SELL', 'SELL'), policy('SYN-PP-OLD', 'BUY', { retiredAt: '2026-12-10T00:00:00Z', status: 'RETIRED' }), policy('SYN-PP-MIX', 'BUY'), policy('SYN-PP-MIX', 'SELL', { version: 'v2' })];
  const rules = [
    rule('SYN-AU-1'),
    rule('SYN-AU-2', { pricePolicy: undefined }),
    rule('SYN-AU-3', { pricePolicy: 'SYN-PP-SELL' }),
    rule('SYN-AU-4', { selectionEndsAt: '2026-12-10T00:00:00Z' }),
    rule('SYN-AU-5', { effectiveStartsAt: '2027-01-01T00:00:00Z' }),
    rule('SYN-AU-6', { pricePolicy: 'SYN-PP-OLD' }),
    rule('SYN-AU-7', { pricePolicy: 'SYN-PP-MIX' }),
  ];
  deepEqual(priceAuthorizations(rules, policies, 'BUY', now).map((a) => a.id), ['SYN-AU-1']);
  deepEqual(priceAuthorizations(rules, policies, 'SELL', now), [{ id: 'SYN-AU-3', version: 'v1', policy: 'SYN-PP-SELL' }]);
});
