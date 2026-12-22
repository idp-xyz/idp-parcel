import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { PartyRelationshipRecord } from './api';
import {
  endingConfirmMessage,
  endingLocalProblems,
  endingPayloadOf,
  endingRevisionOf,
  endingWords,
  endingsOf,
  initialEndingDraft,
  relationshipSentence,
  wallTimeOf,
} from './party-relationship-end-form';

const shanghai = 'Asia/Shanghai';

function row(over: Partial<PartyRelationshipRecord> = {}): PartyRelationshipRecord {
  return {
    tenantId: 'SYN-TENANT-01',
    relationshipId: 'SYN-REL-AUTHORIZED-DELIVERY-01',
    revision: 1,
    holderId: 'SYN-PARTY-DELIVERER-01',
    holderName: '合成交付方一号',
    holderNameKnown: true,
    counterpartyId: 'SYN-PARTY-SHIPPER-01',
    counterpartyName: '合成货主一号',
    counterpartyNameKnown: true,
    role: 'AUTHORIZED_DELIVERING_PARTY',
    scope: 'customerAccount=SYN-ACCOUNT-01',
    basis: 'SYN-MANDATE-01',
    status: 'EFFECTIVE',
    effectiveStartsAt: '2026-01-05T00:00:00Z',
    registeredAt: '2026-01-05T00:00:00Z',
    ...over,
  };
}

// Covers: 只有已生效的能结束；约定的结束时间过了才多出「登记到期」，且它排在头一个（缺省的那种）。
test('摆哪几种结束看状态与约定的结束时间', () => {
  const now = new Date('2026-06-01T00:00:00Z');
  deepEqual(endingsOf(row(), now), ['revocation']);
  deepEqual(endingsOf(row({ effectiveEndsAt: '2026-06-01T00:00:01Z' }), now), ['revocation']);
  deepEqual(endingsOf(row({ effectiveEndsAt: '2026-06-01T00:00:00Z' }), now), ['expiration', 'revocation']);
  for (const status of ['REVOKED', 'EXPIRED', 'CANDIDATE', 'SUPERSEDED']) deepEqual(endingsOf(row({ status, effectiveEndsAt: '2026-01-06T00:00:00Z' }), now), []);
});

// Covers: 按钮与标题按这一行是代送授权、合作还是历史外部关系来叫。
test('结束的叫法随关系类别变', () => {
  deepEqual(endingWords(row(), 'revocation'), { verb: '结束授权', at: '结束时间', title: '结束这条代送授权？' });
  equal(endingWords(row({ role: 'CUSTOMER', category: 'DIRECT' }), 'revocation').verb, '结束合作');
  equal(endingWords(row({ role: 'CUSTOMER', category: 'LEGACY' }), 'revocation').verb, '结束关系');
  deepEqual(endingWords(row({ role: 'CUSTOMER' }), 'expiration'), { verb: '登记到期', at: '到期时间', title: '登记这段合作已经到期？' });
});

test('初值：撤销预填此刻、到期预填区间终点，都按本地墙钟；依据空着', () => {
  const now = new Date('2026-10-25T02:03:04Z');
  deepEqual(initialEndingDraft(row(), 'revocation', now, shanghai), { basis: '', at: '2026-10-25T10:03:04' });
  deepEqual(initialEndingDraft(row({ effectiveEndsAt: '2026-06-01T00:00:00Z' }), 'expiration', now, shanghai), {
    basis: '',
    at: '2026-06-01T08:00:00',
  });
  equal(wallTimeOf('not a time', shanghai), '');
});

test('载荷一节一项：落点修订是这一行的下一号，时刻换成 RFC 3339 UTC，依据不裁空白、不带租户', () => {
  equal(endingRevisionOf(row({ revision: 3 })), 4);
  deepEqual(endingPayloadOf(row({ revision: 3 }), 'revocation', { basis: ' SYN-REVOCATION-01', at: '2026-10-25T10:00' }, shanghai), {
    revocations: [
      { relationshipId: 'SYN-REL-AUTHORIZED-DELIVERY-01', revision: 4, basis: ' SYN-REVOCATION-01', at: '2026-10-25T02:00:00Z' },
    ],
  });
  deepEqual(endingPayloadOf(row(), 'expiration', { basis: 'SYN-TERM-ENDED-01', at: '2026-06-01T08:00:00' }, shanghai), {
    expirations: [{ relationshipId: 'SYN-REL-AUTHORIZED-DELIVERY-01', revision: 2, basis: 'SYN-TERM-ENDED-01', at: '2026-06-01T00:00:00Z' }],
  });
  const unparsed = endingPayloadOf(row(), 'revocation', { basis: 'b', at: '' }, shanghai);
  equal('at' in unparsed.revocations[0], false);
});

// Covers: 依据空着、时间不全各说各的；依据只有空格也算空。
test('缺哪一格说哪一格', () => {
  deepEqual(endingLocalProblems({ basis: 'SYN-B', at: '2026-10-25T10:00' }, shanghai), {});
  deepEqual(endingLocalProblems({ basis: ' ', at: '2026-13-45T10:00' }, shanghai), { basis: ['必填，不能留空'], at: ['请填写日期和时间'] });
});

// Covers: 确认框说清从什么时候起、什么不受影响、不能恢复；代送授权说的是再授权。
test('确认框复述起止与后果', () => {
  const draft = { basis: 'SYN-B', at: '2026-10-25T10:00' };
  equal(endingConfirmMessage(row(), draft, shanghai), '从 2026-10-25 10:00 起不能再按它办新业务，已经办的不受影响。登记后不能恢复，要再授权须另登一条。');
  ok(endingConfirmMessage(row({ role: 'CUSTOMER' }), draft, shanghai).endsWith('要再合作须另登一段。'));
});

// Covers: 一句话说清是哪一段；名称查不到的写编码。
test('一句话说清是哪一段', () => {
  equal(relationshipSentence(row()), '合成交付方一号 替 合成货主一号 送货');
  equal(relationshipSentence(row({ role: 'CUSTOMER', holderNameKnown: false, holderName: undefined })), 'SYN-PARTY-DELIVERER-01 是 合成货主一号 的客户');
});
