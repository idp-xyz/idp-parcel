import { deepEqual, equal, match } from 'node:assert/strict';
import { test } from 'node:test';
import { emptyClaimCompensationDraft } from './claim-compensation-form';
import {
  emptySupplierLiability,
  nextSupplierClaimLimit,
  supplierLiabilityDraftOf,
  supplierLiabilityLocalProblems,
  supplierLiabilityPaths,
  supplierLiabilityPayloadOf,
  type SupplierClaimLimitDraft,
} from './supplier-liability-form';
import {
  limitLeavingLossUncovered,
  supplierClaimLimitExample,
  supplierClaimLimitText,
  supplierLiabilityLines,
} from './supplier-liability-terms';

const scaleOf = () => 2;
const limit: SupplierClaimLimitDraft = {
  claimKind: '',
  startsFrom: 'DELIVERY',
  noticeDays: '7',
  claimDays: ' 30 ',
  calendar: 'NATURAL-DAYS:Asia/Shanghai',
  countsWhen: 'SENT',
};
const compensation = { ...emptyClaimCompensationDraft(), basis: 'DECLARED_VALUE', ratio: '100', currency: 'USD', parcelCap: '100.00' };

test('两张表都空就没有这一节；只填一张就只送那一张', () => {
  equal(supplierLiabilityPayloadOf(emptySupplierLiability()), undefined);
  deepEqual(supplierLiabilityPayloadOf({ claimLimits: [limit], compensations: [] }), {
    claimLimits: [{ startsFrom: 'DELIVERY', noticeDays: 7, claimDays: 30, calendar: 'NATURAL-DAYS:Asia/Shanghai', countsWhen: 'SENT' }],
  });
  deepEqual(supplierLiabilityPayloadOf({ claimLimits: [], compensations: [compensation] }, scaleOf), {
    compensations: [{ basis: 'DECLARED_VALUE', ratioBasisPoints: 10000, currency: 'USD', parcelCapMinor: 10000 }],
  });
});

test('发新版本时责任条款原样带回来，再送出去不变', () => {
  const liability = {
    claimLimits: [{ claimKind: 'LOSS', startsFrom: 'SERVICE', claimDays: 60, calendar: 'NATURAL-DAYS:UTC', countsWhen: 'DELIVERED' }],
    compensations: [
      { basis: 'DECLARED_VALUE', ratioBasisPoints: 8050, currency: 'USD', kilogramCapMinor: 2000, freightRefundBasisPoints: 10000 },
    ],
  };
  deepEqual(supplierLiabilityPayloadOf(supplierLiabilityDraftOf(liability, scaleOf), scaleOf), liability);
  deepEqual(supplierLiabilityDraftOf(undefined), emptySupplierLiability());
});

test('天数不是整数、金额换不了的落在自己那一格上，路径都有人认领', () => {
  const draft = { claimLimits: [{ ...limit, claimDays: '一个月' }], compensations: [{ ...compensation, parcelCap: '一百' }] };
  const problems = supplierLiabilityLocalProblems(draft, scaleOf);
  deepEqual(Object.keys(problems), [
    'supplierAgreement.liability.claimLimits[0].claimDays',
    'supplierAgreement.liability.compensations[0].parcelCapMinor',
  ]);
  const claimed = new Set(supplierLiabilityPaths(draft));
  for (const path of Object.keys(problems)) equal(claimed.has(path), true, path);
});

test('加一行照上一行的时区与算提出的那一步填，其余留空', () => {
  deepEqual(nextSupplierClaimLimit([limit]), {
    claimKind: '',
    startsFrom: '',
    noticeDays: '',
    claimDays: '',
    calendar: 'NATURAL-DAYS:Asia/Shanghai',
    countsWhen: 'SENT',
  });
});

test('一行期限念成人话，例子照当天不算、到最后一天结束为止', () => {
  const row = { startsFrom: 'DELIVERY', noticeDays: 7, claimDays: 30, calendar: 'NATURAL-DAYS:Asia/Shanghai', countsWhen: 'SENT' };
  match(supplierClaimLimitText(row), /^全部类型：签收日后 30 天内提出索赔，其中 7 天内先通知；以发出日为准，按/);
  match(supplierLiabilityLines({ claimLimits: [{ ...row, claimKind: 'LOSS' }] })[0], /^丢失：/);
  const example = supplierClaimLimitExample(row, new Date('2026-12-17T03:00:00Z'));
  match(example ?? '', /例如 12 月 17 日签收，最晚 12 月 24 日 24:00前通知，2027 年 1 月 16 日 24:00前提出索赔/);
  equal(supplierClaimLimitExample({ ...row, claimDays: undefined }, new Date()), null);
  equal(supplierClaimLimitExample({ ...row, startsFrom: '' }, new Date()), null);
});

test('按签收数起的期限盖不住丢失：没单列时点名总则，单列了还写签收时点名那一行', () => {
  equal(limitLeavingLossUncovered([{ startsFrom: 'DELIVERY' }]), 0);
  equal(limitLeavingLossUncovered([{ startsFrom: 'DELIVERY' }, { claimKind: 'LOSS', startsFrom: 'SERVICE' }]), null);
  equal(limitLeavingLossUncovered([{ startsFrom: 'SERVICE' }, { claimKind: 'LOSS', startsFrom: 'DELIVERY' }]), 1);
  equal(limitLeavingLossUncovered([{ claimKind: 'DAMAGE', startsFrom: 'DELIVERY' }]), null);
});
