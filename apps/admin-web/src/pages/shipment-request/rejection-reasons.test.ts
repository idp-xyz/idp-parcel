import { test } from 'node:test';
import { deepEqual } from 'node:assert/strict';
import { rejectionReasonsOf } from './rejection-reasons';

// Covers: 已拒绝的运单说得出为什么——没过的检查逐条一句，认不得的原因照原码；接受的不出。
test('拒绝原因逐条示出，认不得的照原码', () => {
  deepEqual(
    rejectionReasonsOf({
      decisionId: 'D-1',
      kind: 'REJECTED',
      decidedAt: '2026-12-08T10:00:00Z',
      failedChecks: [
        { group: 'NETWORK_REACHABILITY', parcel: 'DPCL-ABC', reason: 'REACHABILITY_UNREACHABLE' },
        { group: 'CUSTOMER_RELATIONSHIP', reason: 'SYN-NEW-REASON' },
      ],
      activeRejectionReason: 'SYN-REASON-1',
    }),
    [
      '网络可达性：收件地不在我们的网络能送到的范围（路线不可达）（包裹 ABC）',
      '客户关系：SYN-NEW-REASON',
      '人工拒绝：SYN-REASON-1',
    ],
  );
  deepEqual(rejectionReasonsOf({ decisionId: 'D-2', kind: 'ACCEPTED', decidedAt: '2026-12-08T10:00:00Z' }), []);
});
