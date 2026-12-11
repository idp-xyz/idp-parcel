import { test } from 'node:test';
import { deepEqual, equal, throws } from 'node:assert/strict';
import type { RefdataNames } from '../refdata-names';
import { buildGuidedPayload } from '../../components/guided-form/guided-forms';
import type { ExternalFundsFactRecord } from './api';
import { fundsApplicationForm, fundsApplicationPayload, fundsDecisionTargets, FundsAmountError, minorAmountOf } from './funds-decisions';

const names = { currencyScales: new Map([['CNY', 2], ['JPY', 0]]) } as unknown as RefdataNames;

test('主单位的金额按币种小数位换成最小单位，位数超了或目录没有就不猜', () => {
  equal(minorAmountOf('182', 'CNY', names), 18200);
  equal(minorAmountOf('182.5', 'CNY', names), 18250);
  equal(minorAmountOf('1,182.05', 'CNY', names), 118205);
  equal(minorAmountOf('300', 'JPY', names), 300);
  equal(minorAmountOf('1.234', 'CNY', names), undefined);
  equal(minorAmountOf('3.5', 'JPY', names), undefined);
  equal(minorAmountOf('100', 'XXX', names), undefined);
  equal(minorAmountOf('-5', 'CNY', names), undefined);
});

test('核销的映射清单取分配点到的那几条，金额换成最小单位', () => {
  const payload = fundsApplicationPayload(
    {
      factRef: 'SYN-FUNDS-01',
      applicationRef: 'FA-01',
      targetCurrency: 'CNY',
      allocations: [
        { mappingRef: 'FM-01', targetKind: 'STATEMENT', targetRef: 'SYN-STMT-01', direction: 'DEBIT', amount: '182.00' },
        { mappingRef: 'FM-01', targetKind: 'STATEMENT', targetRef: 'SYN-STMT-01', direction: 'DEBIT', amount: '0.5' },
        { mappingRef: 'FM-02', targetKind: 'ACCOUNT', targetRef: 'SYN-SA-01', direction: 'DEBIT', amount: '10' },
      ],
      basis: 'SYN-BASIS',
      appliedAt: '2026-12-09T10:00:00+08:00',
    },
    names,
  );
  deepEqual(payload.mappingRefs, ['FM-01', 'FM-02']);
  deepEqual(
    (payload.allocations as { amountMinor: number }[]).map((allocation) => allocation.amountMinor),
    [18200, 50, 1000],
  );
  equal('amount' in (payload.allocations as object[])[0], false);
  throws(
    () => fundsApplicationPayload({ targetCurrency: 'CNY', allocations: [{ mappingRef: 'FM-01', amount: '1.234' }] }, names),
    FundsAmountError,
  );
});

test('三张表单各看各的授予：没有哪一项就不摆哪一张', () => {
  const ids = (may: { mapping: boolean; application: boolean; reversal: boolean }) =>
    fundsDecisionTargets([], [], may).map((target) => target.id);
  deepEqual(ids({ mapping: true, application: true, reversal: true }), ['funds-mapping', 'funds-application', 'funds-reversal']);
  deepEqual(ids({ mapping: false, application: true, reversal: false }), ['funds-application']);
  deepEqual(ids({ mapping: false, application: false, reversal: false }), []);
});

test('核销一条分配：选了所凭的映射，目标类别与编号随它带出、只读，报文照映射写', () => {
  const facts = [
    {
      fact: 'SYN-FUNDS-01',
      currency: 'CNY',
      mappings: [
        { mapping: 'FM-01', targetKind: 'STATEMENT', target: 'SYN-STMT-01', basis: 'B', mappedAt: '2026-10-31T00:00:00Z' },
        { mapping: 'FM-02', targetKind: 'ACCOUNT', target: 'SYN-SA-01', basis: 'B', mappedAt: '2026-10-31T00:00:00Z' },
      ],
      applications: [],
    },
  ] as unknown as ExternalFundsFactRecord[];
  const form = fundsApplicationForm(facts);
  const rows = form.fields.find((field) => field.path === 'allocations')?.rowFields ?? [];
  const kind = rows.find((field) => field.path === 'targetKind');
  const target = rows.find((field) => field.path === 'targetRef');
  equal(typeof kind?.derive, 'function');
  equal(kind?.derive?.({ mappingRef: 'FM-02', targetKind: 'STATEMENT' }), 'ACCOUNT');
  equal(target?.derive?.({ mappingRef: 'FM-01', targetRef: 'SOMETHING-ELSE' }), 'SYN-STMT-01');
  equal(target?.derive?.({ mappingRef: '' }), '');
  const built = buildGuidedPayload(form, {
    factRef: 'SYN-FUNDS-01',
    applicationRef: 'FA-1',
    targetCurrency: 'CNY',
    allocations: [{ mappingRef: 'FM-01', targetKind: 'ACCOUNT', targetRef: 'typed', direction: 'DEBIT', amount: '182.00' }],
    basis: 'B',
    appliedAt: '2026-10-31T00:00:00Z',
  });
  equal(built.ok, true);
  if (built.ok) {
    deepEqual(built.payload.allocations, [{ mappingRef: 'FM-01', targetKind: 'STATEMENT', targetRef: 'SYN-STMT-01', direction: 'DEBIT', amount: '182.00' }]);
  }
  // 一条映射都没有：照旧手填。
  const typed = fundsApplicationForm([]).fields.find((field) => field.path === 'allocations')?.rowFields ?? [];
  equal(typed.find((field) => field.path === 'targetKind')?.derive, undefined);
});
