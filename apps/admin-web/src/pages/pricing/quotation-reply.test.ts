import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import { quotationReplyIssues, quotationReplyPayload } from './quotation-reply';

test('代录载荷不带代录人或登记时刻，接受不带原因，缺客户时刻就缺席', () => {
  const payload = quotationReplyPayload({
    quotationId: 'QTS-1',
    decision: 'ACCEPTED',
    repliedAt: '',
    evidenceIndex: 'SYN-EVIDENCE-01',
    rejectionReason: '不该出现',
    contentDigest: 'digest',
  });
  equal(payload.repliedAt, undefined);
  equal(payload.rejectionReason, '');
  equal('recorder' in payload, false);
  equal('recordedAt' in payload, false);
  equal('tenantId' in payload, false);
});

test('拒绝保留原因', () => {
  const payload = quotationReplyPayload({
    quotationId: 'QTS-1',
    decision: 'REJECTED',
    repliedAt: '2026-11-24T00:00:00Z',
    evidenceIndex: 'SYN-EVIDENCE-01',
    rejectionReason: '价格过高',
    contentDigest: 'digest',
  });
  equal(payload.repliedAt, '2026-11-24T00:00:00Z');
  equal(payload.rejectionReason, '价格过高');
});

test('逐格说差什么；答复要在有效期里，还没到的时刻不收', () => {
  const send = { validFrom: '2026-11-20T00:00:00Z', validUntil: '2026-12-01T00:00:00Z' };
  const now = Date.parse('2026-11-25T00:00:00Z');
  const full = { quotationId: 'QTS-1', decision: 'REJECTED' as const, repliedAt: '2026-11-24T00:00:00Z', evidenceIndex: 'SYN-E-1', rejectionReason: '', contentDigest: '' };
  deepEqual(quotationReplyIssues(full, send, now), {});
  deepEqual(Object.keys(quotationReplyIssues({ ...full, decision: '', repliedAt: '', evidenceIndex: ' ' }, send, now)), ['decision', 'repliedAt', 'evidenceIndex']);
  match(quotationReplyIssues({ ...full, repliedAt: '2026-11-19T00:00:00Z' }, send, now).repliedAt ?? '', /要在有效期内/);
  match(quotationReplyIssues({ ...full, repliedAt: '2026-12-01T00:00:00Z' }, send, Date.parse('2026-12-05T00:00:00Z')).repliedAt ?? '', /要在有效期内/, '止点那一刻不算');
  equal(quotationReplyIssues({ ...full, repliedAt: '2026-11-26T00:00:00Z' }, send, now).repliedAt, '还没到这个时候');
});
