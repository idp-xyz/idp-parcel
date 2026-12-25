import { equal } from 'node:assert/strict';
import { test } from 'node:test';
import { currentAgreementVersion, type WorkbenchCommission } from './transport-commissions';

test('委托此刻凭的版本：换过版取后继，没换过取提交时那一版', () => {
  const commission: WorkbenchCommission = { commission: 'SYN-TC-01', provider: 'SYN-PARTY-01', agreementObject: 'SYN-AGR-01', agreementVersion: 'v1', members: [], submittedAt: '2026-09-11T02:00:00Z', cancelled: false };
  equal(currentAgreementVersion(commission), 'v1');
  equal(currentAgreementVersion({ ...commission, revision: 1, revisedVersion: 'v2' }), 'v2');
  equal(currentAgreementVersion({ ...commission, agreementVersion: undefined }), '');
});
