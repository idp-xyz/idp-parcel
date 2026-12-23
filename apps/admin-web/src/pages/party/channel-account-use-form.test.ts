import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { ChannelAccountUseRecord, GroupLegalEntityListResponseBody } from './api';
import {
  amendmentDraftOf,
  amendmentPayload,
  amendmentProblem,
  channelAccountUseDirty,
  channelAccountUseGaps,
  channelAccountUsePayload,
  emptyChannelAccountUseDraft,
  holderOn,
  liveUsesLike,
  newAuthorizationId,
  ourCompanyOptions,
  revocationPayload,
  revocationProblem,
  type ChannelAccountUseDraft,
} from './channel-account-use-form';

const zone = 'Asia/Shanghai';
const known = { provider: 'SYN-PARTY-PROVIDER-01', authorizationId: 'CAU-SYN-CH-A-01' };

const filled = (change: Partial<ChannelAccountUseDraft> = {}): ChannelAccountUseDraft => ({
  channel: 'SYN-CH-A',
  account: ' SYN-ACCT-01 ',
  holder: 'provider',
  otherHolder: '',
  grantee: 'SYN-PARTY-OPERATOR-01',
  scope: 'SYN-SCOPE-01',
  agreed: true,
  effectiveStartsAt: '2026-01-04T00:00:00',
  effectiveEndsAt: '',
  publishedAt: '2026-01-03T09:00:00',
  ...change,
});

const record = (change: Partial<ChannelAccountUseRecord> = {}): ChannelAccountUseRecord => ({
  tenantId: 'SYN-TENANT-01',
  authorizationId: 'CAU-SYN-CH-A-01',
  revision: 2,
  account: 'SYN-ACCT-01',
  grantor: 'SYN-PARTY-PROVIDER-01',
  grantee: 'SYN-PARTY-OPERATOR-01',
  channel: 'SYN-CH-A',
  scope: 'SYN-SCOPE-01',
  status: 'PUBLISHED',
  effectiveStartsAt: '2026-01-03T16:00:00Z',
  publishedAt: '2026-01-03T01:00:00Z',
  registeredAt: '2026-01-03T02:00:00Z',
  ...change,
});

test('空表单逐格报问题；对方没同意就登不了，不代答', () => {
  deepEqual(
    channelAccountUseGaps(emptyChannelAccountUseDraft(), zone).map((gap) => gap.path),
    ['channel', 'account', 'grantee', 'scope', 'effectiveStartsAt', 'publishedAt', 'agreed'],
  );
  equal(channelAccountUseGaps(filled(), zone).length, 0);
  deepEqual(
    channelAccountUseGaps(filled({ agreed: false, effectiveEndsAt: '2026-01-03T00:00:00' }), zone).map((gap) => gap.path),
    ['effectiveEndsAt', 'agreed'],
  );
});

test('账号缺省认渠道服务方；说是别的单位的就要选出那一家', () => {
  equal(channelAccountUsePayload(filled(), known, zone)?.grantor, 'SYN-PARTY-PROVIDER-01');
  deepEqual(
    channelAccountUseGaps(filled({ holder: 'other' }), zone).map((gap) => gap.path),
    ['otherHolder'],
  );
  equal(channelAccountUsePayload(filled({ holder: 'other', otherHolder: 'SYN-PARTY-CUSTOMER-01' }), known, zone)?.grantor, 'SYN-PARTY-CUSTOMER-01');
  deepEqual(
    channelAccountUseGaps(filled({ holder: 'other', otherHolder: 'SYN-PARTY-OPERATOR-01' }), zone).map((gap) => gap.path),
    ['grantee'],
    '自己的账号授权给自己，服务端不收',
  );
  equal(channelAccountUsePayload(filled(), { ...known, provider: '' }, zone), null, '渠道的服务方读不出就不组载荷');
});

test('带着账号的主人过来：选中他自己的渠道就是他开给我们的，换到别家的渠道又成了借来的', () => {
  const carried = { holder: 'other' as const, otherHolder: 'SYN-PARTY-PROVIDER-01' };
  equal(holderOn(carried, 'SYN-PARTY-PROVIDER-01'), 'provider');
  equal(holderOn({ ...carried, holder: 'provider' }, 'SYN-PARTY-PROVIDER-02'), 'other');
  equal(holderOn({ holder: 'provider', otherHolder: '' }, 'SYN-PARTY-PROVIDER-02'), 'provider', '没点名哪一家的，照原来选的');
});

test('载荷是在线口的形状，时刻换成 UTC；没有约定截止就不带结束时间', () => {
  deepEqual(channelAccountUsePayload(filled(), known, zone), {
    authorizationId: 'CAU-SYN-CH-A-01',
    revision: 1,
    account: 'SYN-ACCT-01',
    grantor: 'SYN-PARTY-PROVIDER-01',
    grantee: 'SYN-PARTY-OPERATOR-01',
    channel: 'SYN-CH-A',
    scope: 'SYN-SCOPE-01',
    effectiveStartsAt: '2026-01-03T16:00:00Z',
    businessStanding: 'BUSINESS_AUTHORIZED',
    publishedAt: '2026-01-03T01:00:00Z',
  });
  equal(channelAccountUsePayload(filled({ effectiveEndsAt: '2026-02-01T00:00:00' }), known, zone)?.effectiveEndsAt, '2026-01-31T16:00:00Z');
  equal(channelAccountUsePayload(emptyChannelAccountUseDraft(), known, zone), null);
});

test('授权编号带着渠道往下数，避开册上已有的', () => {
  equal(newAuthorizationId('SYN-CH-A', []), 'CAU-SYN-CH-A-01');
  equal(newAuthorizationId('SYN-CH-A', [{ authorizationId: 'CAU-SYN-CH-A-01' }, { authorizationId: 'CAU-SYN-CH-B-02' }]), 'CAU-SYN-CH-A-02');
});

test('我们这一方的值是公司主体所钉的往来单位；没生效的点明', () => {
  const entity = { legalEntityId: 'SYN-LE-01', partyId: 'SYN-PARTY-OPERATOR-01', partyName: '合成运营公司', partyNameKnown: true, status: 'EFFECTIVE' };
  const body = { entities: [entity, { ...entity, legalEntityId: 'SYN-LE-02', partyId: 'SYN-PARTY-02', status: 'DEACTIVATED' }] } as GroupLegalEntityListResponseBody;
  const options = ourCompanyOptions(body);
  deepEqual(options[0], { value: 'SYN-PARTY-OPERATOR-01', label: '合成运营公司 · SYN-LE-01' });
  ok(options[1].label.startsWith('合成运营公司 · SYN-LE-02 · '));
});

test('同渠道同范围已有有效授权的给人看；到期、撤销与别的范围不算', () => {
  const now = new Date('2026-03-01T00:00:00Z');
  const uses = [
    record(),
    record({ authorizationId: 'X-2', effectiveEndsAt: '2026-02-01T00:00:00Z' }),
    record({ authorizationId: 'X-3', status: 'REVOKED', revokedAt: '2026-02-01T00:00:00Z' }),
    record({ authorizationId: 'X-4', scope: 'SYN-SCOPE-02' }),
  ];
  deepEqual(
    liveUsesLike(filled(), uses, now).map((use) => use.authorizationId),
    ['CAU-SYN-CH-A-01'],
  );
  deepEqual(liveUsesLike(filled({ scope: '' }), uses, now), []);
});

test('改有效期：没改不送，改了只动时刻，别的格照册上原样', () => {
  const opened = amendmentDraftOf(record(), zone);
  equal(amendmentProblem(record(), { ...opened, agreed: true, publishedAt: '2026-03-01T00:00:00' }, zone), '有效期还没有改。');
  const extended = { ...opened, effectiveEndsAt: '2026-07-01T00:00:00', publishedAt: '2026-03-01T00:00:00', agreed: true };
  ok(amendmentProblem(record(), { ...extended, agreed: false }, zone)?.startsWith('对方同意了'));
  equal(amendmentPayload(record(), { ...extended, agreed: false }, zone), null);
  deepEqual(amendmentPayload(record(), extended, zone), {
    authorizationId: 'CAU-SYN-CH-A-01',
    revision: 3,
    account: 'SYN-ACCT-01',
    grantor: 'SYN-PARTY-PROVIDER-01',
    grantee: 'SYN-PARTY-OPERATOR-01',
    channel: 'SYN-CH-A',
    scope: 'SYN-SCOPE-01',
    effectiveStartsAt: '2026-01-03T16:00:00Z',
    effectiveEndsAt: '2026-06-30T16:00:00Z',
    businessStanding: 'BUSINESS_AUTHORIZED',
    publishedAt: '2026-02-28T16:00:00Z',
  });
});

test('撤销要依据与时间，不早于对方给出授权；载荷不带授权正文', () => {
  ok(revocationProblem(record(), { basis: '', revokedAt: '2026-02-01T00:00:00' }, zone)?.startsWith('写明'));
  ok(revocationProblem(record(), { basis: 'SYN-REVOKE-01', revokedAt: '' }, zone)?.startsWith('选好'));
  ok(revocationProblem(record(), { basis: 'SYN-REVOKE-01', revokedAt: '2026-01-03T08:59:59' }, zone)?.startsWith('不能早于'));
  equal(revocationPayload(record(), { basis: 'SYN-REVOKE-01', revokedAt: '2026-01-03T08:59:59' }, zone), null);
  deepEqual(revocationPayload(record(), { basis: ' SYN-REVOKE-01 ', revokedAt: '2026-02-01T00:00:00' }, zone), {
    authorizationId: 'CAU-SYN-CH-A-01',
    basis: 'SYN-REVOKE-01',
    revokedAt: '2026-01-31T16:00:00Z',
  });
});

test('动过没有对着打开时那一份比：带进来的渠道不算人填的', () => {
  const opened = { ...emptyChannelAccountUseDraft(), channel: 'SYN-CH-A' };
  equal(channelAccountUseDirty(opened, opened), false);
  equal(channelAccountUseDirty({ ...opened, agreed: true }, opened), true);
  equal(channelAccountUseDirty({ ...opened, account: 'SYN-ACCT-01' }, opened), true);
});
