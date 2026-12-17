import { test } from 'node:test';
import { deepEqual, equal, match, throws } from 'node:assert/strict';
import { emptyRefdataNames, setCurrentRefdataNames, type RefdataNames } from '../refdata-names';
import { buildGuidedPayload, guidedFieldShown, guidedValuesAfterChange, suggestionsOf } from '../../components/guided-form/guided-forms';
import type { AuditedPayableRecord, ExternalFundsFactRecord } from './api';
import type { CompensationDecisionRecord } from './claim-compensation-api';
import { fundsApplicationForm, fundsApplicationPayload, fundsDecisionTargets, fundsMappingForm, FundsAmountError, minorAmountOf, recoveryOptions } from './funds-decisions';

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

test('付赔付的那笔钱从要付的几笔里挑，别的目标照旧手填', () => {
  const toPay = [{ compensation: 'COMP-1', reference: 'SYN-CLM-1', entryMinor: '5000', paidMinor: '1200', currency: 'CNY' }] as CompensationDecisionRecord[];
  const form = fundsMappingForm([], [], { compensations: toPay });
  const picked = form.fields.find((field) => field.label === '付的是哪一笔赔付');
  deepEqual(picked?.options?.map((option) => option.value), ['COMP-1']);
  const payloadOf = (targetKind: string, targetRef: string) => {
    const built = buildGuidedPayload(form, {
      factRef: 'SYN-FUNDS-01', mappingRef: 'FM-01', targetKind, targetRef, basis: 'SYN-BASIS', mappedAt: '2026-12-09T10:00:00+08:00',
    });
    return built.ok ? built.payload.targetRef : built.errors;
  };
  equal(payloadOf('CUSTOMER_COMPENSATION', 'COMP-1'), 'COMP-1');
  equal(payloadOf('STATEMENT', 'SYN-STMT-01'), 'SYN-STMT-01');
  const asked = (targetKind: string) =>
    fundsMappingForm([], []).fields.filter((field) => field.path === 'targetRef' && guidedFieldShown(field, { targetKind })).map((field) => field.label);
  deepEqual(asked('CUSTOMER_COMPENSATION'), ['目标编号']);
  deepEqual(asked('STATEMENT'), ['目标编号']);
});

test('付应付的那笔钱挂着审过的应付作候选，应付单号、账单号与供应商都认得出', () => {
  const payables = [
    { payable: 'PAY-1', documentNumber: 'SYN-AP-01', supplierBillNumber: 'SYN-INV-9', supplier: 'SYN-CARRIER', amount: '9900', currency: 'CNY' },
    { payable: 'PAY-2', supplier: 'SYN-CARRIER', amount: '100', currency: 'CNY' },
  ] as AuditedPayableRecord[];
  const asked = fundsMappingForm([], [], { payables }).fields.filter((field) => field.path === 'targetRef' && guidedFieldShown(field, { targetKind: 'PAYABLE' }));
  deepEqual(asked.map((field) => field.label), ['付的是哪一笔应付']);
  const suggested = suggestionsOf(asked[0], {});
  deepEqual(suggested.map((option) => option.value), ['PAY-1', 'PAY-2']);
  equal(suggested[0].label.startsWith('SYN-AP-01 · 账单 SYN-INV-9 · SYN-CARRIER'), true);
  equal(suggested[1].label.startsWith('SYN-CARRIER · '), true);
});

test('核销选中一笔收付款，核销币种随它写上；手填的流水号认不出，不动币种', () => {
  const form = fundsApplicationForm([{ fact: 'SYN-FUNDS-01', kind: 'RECEIPT_CONFIRMED', currency: 'CNY', amount: '1', unappliedAmount: '1', mappings: [], applications: [] }] as unknown as ExternalFundsFactRecord[]);
  equal(guidedValuesAfterChange(form.fields, {}, 'factRef', 'SYN-FUNDS-01').targetCurrency, 'CNY');
  equal('targetCurrency' in guidedValuesAfterChange(form.fields, {}, 'factRef', 'SYN-FUNDS-99'), false);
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

test('收追偿的那笔钱从还没收齐的几项里挑；还没认可的不列，一项都没有时手填', () => {
  const matter = { matterId: 'REC-1', counterparty: 'SYN-CARRIER', kind: 'LOSS', parcel: 'SYN-PARCEL-1', amount: { currency: 'CNY', totalMinor: '9000' }, acceptedMinor: '5000', collectedMinor: '1200' };
  const { acceptedMinor: _, ...unanswered } = matter;
  setCurrentRefdataNames({ ...emptyRefdataNames, ...names });
  const options = recoveryOptions([matter, { ...unanswered, matterId: 'REC-2' }], (party) => (party === 'SYN-CARRIER' ? '合成承运' : undefined));
  setCurrentRefdataNames(emptyRefdataNames);
  deepEqual(options.map((option) => option.value), ['REC-1']);
  match(options[0].label, /^合成承运 · 丢失 · SYN-PARCEL-1 · 还差 38\.00/);
  const asked = (recoveries: typeof options) =>
    fundsMappingForm([], [], { recoveries })
      .fields.filter((field) => field.path === 'targetRef' && guidedFieldShown(field, { targetKind: 'RECOVERY_ACKNOWLEDGEMENT' }))
      .map((field) => field.label);
  deepEqual(asked(options), ['收的是哪一项追偿']);
  deepEqual(asked([]), ['目标编号']);
});
