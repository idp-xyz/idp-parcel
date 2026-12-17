import { equal } from 'node:assert/strict';
import { test } from 'node:test';
import { claimStageOf, claimsAtStageHash, claimsHash } from './claims-address';

test('看哪一步写进地址再读回是同一步；不筛时不留这一键，别的键原样', () => {
  equal(claimsHash('#/claims-recovery?q=SYN', 'AWAITING_US'), '#/claims-recovery?q=SYN&stage=AWAITING_US');
  equal(claimStageOf('#/claims-recovery?q=SYN&stage=AWAITING_US'), 'AWAITING_US');
  equal(claimsHash('#/claims-recovery?q=SYN&stage=AWAITING_US', 'ALL'), '#/claims-recovery?q=SYN');
  equal(claimStageOf(claimsAtStageHash('AWAITING_CONCLUSION')), 'AWAITING_CONCLUSION');
});

test('地址上不认得的词当作不筛', () => {
  equal(claimStageOf('#/claims-recovery?stage=SOMETHING'), 'ALL');
  equal(claimStageOf('#/claims-recovery'), 'ALL');
});
