import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { labelFor, scopeLabels } from '../../vocabulary/status';
import {
  claimNumberedHash,
  claimStageOf,
  claimsAtStageHash,
  claimsHash,
  compensationProgressCodes,
  compensationProgressOf,
  compensationsAtHash,
  withoutCompensations,
} from './claims-address';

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

test('赔付签看哪几笔也在地址上；离开那一签就不再指名它，没指名与「全部」是两回事', () => {
  equal(compensationProgressOf(compensationsAtHash('TO_PAY')), 'TO_PAY');
  equal(compensationProgressOf(compensationsAtHash('ALL')), 'ALL');
  equal(compensationProgressOf('#/claims-recovery?stage=CONCLUDED'), null);
  equal(withoutCompensations('#/claims-recovery?compensation=TO_PAY&stage=CONCLUDED'), '#/claims-recovery?stage=CONCLUDED');
  equal(claimNumberedHash('SYN-CLM-1'), '#/claims-recovery?q=SYN-CLM-1');
});

test('赔付走到的每一步都有中文词', () => {
  deepEqual(Object.keys(scopeLabels('compensation-progress')).sort(), [...compensationProgressCodes].sort());
  equal(labelFor('AWAITING_PAYMENT', 'compensation-progress'), '待付款');
});
