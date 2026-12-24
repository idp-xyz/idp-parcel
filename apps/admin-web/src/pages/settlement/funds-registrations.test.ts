import { test } from 'node:test';
import { deepEqual, equal, match, throws } from 'node:assert/strict';
import { buildGuidedPayload, suggestionsOf } from '../../components/guided-form/guided-forms';
import type { RefdataNames } from '../refdata-names';
import type { ExternalFundsFactRecord } from './api';
import { FundsAmountError, fundsMappingForm, fundsTargetKindLabels } from './funds-decisions';
import {
  fundsCorrectionForm,
  fundsCorrectionPayload,
  fundsCorrectionPrefill,
  fundsCorrectionWarnings,
  fundsFactForm,
  fundsFactKindOptions,
  fundsFactPayload,
  fundsFactVersionAfter,
} from './funds-registrations';

const names: RefdataNames = {
  countries: new Map(),
  currencies: new Map([['CNY', '人民币'], ['JPY', '日元']]),
  currencyScales: new Map([['CNY', 2], ['JPY', 0]]),
};

const fact = (over: Partial<ExternalFundsFactRecord>): ExternalFundsFactRecord => ({
  fact: 'SYN-FUNDS-01',
  source: 'SYN-BANK-A',
  kind: 'RECEIPT_CONFIRMED',
  currency: 'CNY',
  amount: '18200',
  version: 'v1',
  occurredAt: '2026-12-09T02:00:00Z',
  appliedAmount: '0',
  reversedAmount: '0',
  unappliedAmount: '18200',
  customerScopes: 0,
  unscopedUnappliedAmount: '0',
  applicationCount: 0,
  mappings: [],
  applications: [],
  ...over,
});

test('登记一笔：金额按主单位填、送最小单位，首次登记的版本由页面写上，来源从用过的里挑', () => {
  const form = fundsFactForm([fact({}), fact({ fact: 'SYN-FUNDS-02' }), fact({ fact: 'SYN-FUNDS-03', source: 'SYN-BANK-B' })], names);
  const source = form.fields.filter((field) => field.path === 'sourceRef');
  deepEqual(source.flatMap((field) => suggestionsOf(field, {}).map((option) => option.value)), ['SYN-BANK-A', 'SYN-BANK-B']);
  const built = buildGuidedPayload(form, {
    kind: 'PAYMENT_CONFIRMED',
    factRef: 'SYN-FUNDS-09',
    sourceRef: 'SYN-BANK-A',
    currency: 'cny',
    amount: '171.00',
    payerRef: '',
    occurredAt: '2026-12-17T10:00:00+08:00',
  });
  equal(built.ok, true);
  if (!built.ok) return;
  deepEqual(fundsFactPayload(built.payload, names), {
    kind: 'PAYMENT_CONFIRMED',
    factRef: 'SYN-FUNDS-09',
    sourceRef: 'SYN-BANK-A',
    currency: 'CNY',
    amountMinor: 17100,
    occurredAt: '2026-12-17T10:00:00+08:00',
    version: 'v1',
  });
  throws(() => fundsFactPayload({ currency: 'JPY', amount: '3.5' }, names), FundsAmountError);
});

test('更正：回指与新版本由那笔钱当前的版本算出；金额没错的只补付款人，照现在的金额交', () => {
  const facts = [fact({ version: 'bank/v9' })];
  equal(fundsCorrectionForm(facts).fields[0].options?.[0].value, 'SYN-FUNDS-01');
  deepEqual(fundsCorrectionPayload({ factRef: 'SYN-FUNDS-01', amount: '180', correctedAt: '2026-12-10T10:00:00+08:00' }, facts, names), {
    factRef: 'SYN-FUNDS-01',
    corrects: 'bank/v9',
    version: 'bank/v10',
    amountMinor: 18000,
    correctedAt: '2026-12-10T10:00:00+08:00',
  });
  throws(() => fundsCorrectionPayload({ factRef: 'SYN-FUNDS-99', amount: '1' }, facts, names), FundsAmountError);
  const payer = fundsCorrectionPayload({ factRef: 'SYN-FUNDS-01', amount: '', payerRef: ' SYN-PAYER ', correctedAt: '2026-12-10T10:00:00+08:00' }, facts, names);
  deepEqual([payer.amountMinor, payer.payerRef], [18200, 'SYN-PAYER']);
  throws(() => fundsCorrectionPayload({ factRef: 'SYN-FUNDS-01', amount: '', payerRef: '' }, facts, names), FundsAmountError);
  equal(fundsFactVersionAfter('first'), 'first-2');
  deepEqual(fundsCorrectionPrefill(facts[0]), { 'external-funds-fact-correction': { factRef: 'SYN-FUNDS-01' } });
  deepEqual(fundsCorrectionPrefill(undefined), {});
});

// Covers: 往小里更正一笔已经核过的钱：多核的照主单位说、说要撤哪一次；账对不平的账户逐个点名，不断言余额已经重算。两格缺席或为零就不说。
test('更正成立之后要收拾的事：多核了多少、哪几个账户的余额没有跟着算', () => {
  const answer = { outcome: 'FUNDS_FACT_ADOPTED' };
  deepEqual(fundsCorrectionWarnings(answer, 'CNY', names), []);
  deepEqual(fundsCorrectionWarnings({ ...answer, overAppliedMinor: 0, unreconciledScopes: [] }, 'CNY', names), []);
  const [excess] = fundsCorrectionWarnings({ ...answer, overAppliedMinor: 7100 }, 'CNY', names);
  match(excess, /多出 71\.00 CNY/);
  match(excess, /撤掉核多了的那一次核销/);
  const [unmoved] = fundsCorrectionWarnings(
    {
      ...answer,
      unreconciledScopes: [
        { legalEntity: 'SYN-LE-1', account: 'SYN-SA-1', currency: 'CNY' },
        { legalEntity: 'SYN-LE-1', account: 'SYN-SA-2', currency: 'CNY' },
      ],
    },
    'CNY',
    names,
  );
  match(unmoved, /SYN-SA-1（SYN-LE-1，CNY）、SYN-SA-2（SYN-LE-1，CNY）/);
  match(unmoved, /余额还是更正之前的数/);
});

test('映射的去处随这笔钱的种类给：付出去的钱不摆对账单与账户，到账不摆应付与赔付，追偿两边都摆；认不出是哪笔时全摆', () => {
  const facts = fundsFactKindOptions.map((option) => fact({ fact: option.value, kind: option.value }));
  const form = fundsMappingForm(facts, []);
  const offered = (factRef: string) =>
    form.fields
      .filter((field) => field.path === 'targetKind' && (field.shownWhen?.({ factRef }) ?? true))
      .flatMap((field) => field.options?.map((option) => option.value) ?? []);
  deepEqual(offered('PAYMENT_CONFIRMED'), ['PAYABLE', 'CREDIT_NOTE', 'CUSTOMER_COMPENSATION', 'RECOVERY_ACKNOWLEDGEMENT']);
  deepEqual(offered('RECEIPT_CONFIRMED'), ['STATEMENT', 'ACCOUNT', 'CREDIT_NOTE', 'RECOVERY_ACKNOWLEDGEMENT', 'COLLECTED_PRINCIPAL']);
  deepEqual(offered('FUNDS_RETURNED'), ['STATEMENT', 'ACCOUNT', 'PAYABLE', 'CREDIT_NOTE']);
  deepEqual(offered('SYN-TYPED-BY-HAND'), Object.keys(fundsTargetKindLabels));
});
