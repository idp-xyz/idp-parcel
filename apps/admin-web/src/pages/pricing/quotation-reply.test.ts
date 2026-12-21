import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { quotationReplyGap, quotationReplyPayload } from './quotation-reply';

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

test('还差哪一格按表单次序说一条，拒绝原因可以不填', () => {
  equal(quotationReplyGap({ decision: '', repliedAt: '', evidenceIndex: '' }), '先选客户接受还是拒绝');
  equal(quotationReplyGap({ decision: 'REJECTED', repliedAt: '', evidenceIndex: '' }), '还差客户答复的时间');
  equal(quotationReplyGap({ decision: 'REJECTED', repliedAt: '2026-11-24T00:00:00Z', evidenceIndex: ' ' }), '还差凭据编号');
  equal(quotationReplyGap({ decision: 'REJECTED', repliedAt: '2026-11-24T00:00:00Z', evidenceIndex: 'E-1' }), null);
});
