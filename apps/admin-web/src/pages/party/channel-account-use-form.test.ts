import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { ChannelAccountUseRecord } from './api';
import {
  channelAccountUseDirty,
  channelAccountUseGaps,
  channelAccountUsePayload,
  emptyChannelAccountUseDraft,
  nextAuthorizationRevisionOf,
  revocationPayload,
  revocationProblem,
  type ChannelAccountUseDraft,
} from './channel-account-use-form';

const zone = 'Asia/Shanghai';

const filled = (change: Partial<ChannelAccountUseDraft> = {}): ChannelAccountUseDraft => ({
  authorizationId: 'SYN-CAU-01',
  revision: '1',
  account: ' SYN-ACCT-01 ',
  grantor: 'SYN-PARTY-HOLDER-01',
  grantee: 'SYN-PARTY-OPERATOR-01',
  channel: 'SYN-CH-A',
  scope: 'SYN-SCOPE-01',
  technicalStanding: 'TECHNICALLY_AVAILABLE',
  businessStanding: 'BUSINESS_AUTHORIZED',
  effectiveStartsAt: '2026-01-04T00:00:00',
  effectiveEndsAt: '',
  publishedAt: '2026-01-03T09:00:00',
  ...change,
});

test('空表单逐格报问题；技术与业务两格都不代填', () => {
  deepEqual(
    channelAccountUseGaps(emptyChannelAccountUseDraft(), zone).map((gap) => gap.path),
    [
      'channel',
      'account',
      'grantor',
      'grantee',
      'scope',
      'technicalStanding',
      'businessStanding',
      'authorizationId',
      'revision',
      'effectiveStartsAt',
      'publishedAt',
    ],
  );
  equal(channelAccountUseGaps(filled(), zone).length, 0);
  deepEqual(
    channelAccountUseGaps(filled({ effectiveEndsAt: '2026-01-03T00:00:00' }), zone).map((gap) => gap.path),
    ['effectiveEndsAt'],
  );
});

test('载荷是在线口的形状，时刻换成 UTC；没有约定截止就不带结束时间', () => {
  deepEqual(channelAccountUsePayload(filled(), zone), {
    authorizationId: 'SYN-CAU-01',
    revision: 1,
    account: 'SYN-ACCT-01',
    grantor: 'SYN-PARTY-HOLDER-01',
    grantee: 'SYN-PARTY-OPERATOR-01',
    channel: 'SYN-CH-A',
    scope: 'SYN-SCOPE-01',
    effectiveStartsAt: '2026-01-03T16:00:00Z',
    technicalStanding: 'TECHNICALLY_AVAILABLE',
    businessStanding: 'BUSINESS_AUTHORIZED',
    publishedAt: '2026-01-03T01:00:00Z',
  });
  equal(channelAccountUsePayload(filled({ effectiveEndsAt: '2026-02-01T00:00:00' }), zone)?.effectiveEndsAt, '2026-01-31T16:00:00Z');
  equal(channelAccountUsePayload(emptyChannelAccountUseDraft(), zone), null);
});

test('更新序号的建议：册上最新一笔加一，没有就是 1', () => {
  const row = (authorizationId: string, revision: number) => ({ authorizationId, revision }) as ChannelAccountUseRecord;
  equal(nextAuthorizationRevisionOf([row('SYN-CAU-01', 1), row('SYN-CAU-01', 2)], ' SYN-CAU-01 '), 3);
  equal(nextAuthorizationRevisionOf([row('SYN-CAU-01', 1)], 'SYN-CAU-NEW'), 1);
});

test('撤销要依据与时间；载荷不带授权正文', () => {
  equal(revocationProblem({ basis: '', revokedAt: '2026-02-01T00:00:00' }, zone)?.startsWith('撤销依据'), true);
  equal(revocationProblem({ basis: 'SYN-REVOKE-01', revokedAt: '' }, zone)?.startsWith('撤销时间'), true);
  deepEqual(revocationPayload('SYN-CAU-01', { basis: ' SYN-REVOKE-01 ', revokedAt: '2026-02-01T00:00:00' }, zone), {
    authorizationId: 'SYN-CAU-01',
    basis: 'SYN-REVOKE-01',
    revokedAt: '2026-01-31T16:00:00Z',
  });
});

test('有没提交的输入：空表单不算，光有序号不算', () => {
  equal(channelAccountUseDirty(emptyChannelAccountUseDraft()), false);
  equal(channelAccountUseDirty({ ...emptyChannelAccountUseDraft(), revision: '1' }), false);
  equal(channelAccountUseDirty({ ...emptyChannelAccountUseDraft(), businessStanding: 'BUSINESS_UNAUTHORIZED' }), true);
});
