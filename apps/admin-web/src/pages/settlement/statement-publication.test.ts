import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import type { RefdataNames } from '../refdata-names';
import type { CustomerChargeRecord } from './api';
import { settlementDecisionForm } from './decision-forms';
import { statementDecisionTargets } from './decisions';
import type { SettlementParameterRow } from './parameters';
import {
  accountOptionsOf,
  declaredTotalProblem,
  pickedTotalMinor,
  publicationPatch,
  publishableChargesOf,
  receivableAccountsOf,
  statementPublicationFormWith,
  statementPublicationSnapshot,
  statementPublicationTargetsWith,
} from './statement-publication';

const names = { countries: new Map(), currencies: new Map(), currencyScales: new Map([['CNY', 2], ['JPY', 0]]) } as RefdataNames;

function charge(id: string, extra: Partial<CustomerChargeRecord>): CustomerChargeRecord {
  return {
    charge: id,
    feeItem: 'SYN-FEE-ITEM-FREIGHT-01',
    evaluation: 'EV',
    stage: 'CONFIRMED',
    originalCurrency: 'CNY',
    originalAmount: '1000',
    settlementCurrency: 'CNY',
    settlementAmount: '1000',
    settlementAccount: 'ACCT-1',
    attributionDate: '2026-10-30',
    formedAt: '2026-10-29T00:00:00Z',
    adjustments: [],
    ...extra,
  } as CustomerChargeRecord;
}

test('应收账户从结算账户册来，下拉写账户 · 对方 · 币种', () => {
  const rows = [
    { register: 'settlement-account', fields: { account_id: 'ACCT-1', direction: 'RECEIVABLE', currency: 'CNY', counterparty_id: 'P-1' } },
    { register: 'settlement-account', fields: { account_id: 'ACCT-AP', direction: 'PAYABLE', currency: 'CNY' } },
  ] as unknown as SettlementParameterRow[];
  const accounts = receivableAccountsOf(rows);
  deepEqual(accounts, [{ account: 'ACCT-1', currency: 'CNY', counterparty: 'P-1' }]);
  deepEqual(accountOptionsOf(accounts, (party) => (party === 'P-1' ? '货主甲' : undefined)), [{ value: 'ACCT-1', label: 'ACCT-1 · 货主甲 · CNY' }]);
});

test('能进这张单的费用：这个账户、已确认、没出过账、没被替代、归属日不晚于本期最后归属日；按归属日排', () => {
  const charges = [
    charge('C-late', { attributionDate: '2026-11-01' }),
    charge('C-2', { attributionDate: '2026-10-31' }),
    charge('C-1', { attributionDate: '2026-10-15' }),
    charge('C-billed', { billedOn: 'STMT-1' }),
    charge('C-other', { settlementAccount: 'ACCT-2' }),
    charge('C-pending', { stage: 'PROVISIONAL' }),
    charge('C-superseded', { superseded: true }),
    charge('C-undated', { attributionDate: undefined }),
  ];
  deepEqual(
    publishableChargesOf(charges, 'ACCT-1', '2026-10-31').map((row) => row.charge),
    ['C-1', 'C-2'],
  );
});

test('勾上的合计照元写进申明总额，费用格照列表顺序；币种小数位没读到时申明总额留空', () => {
  const listed = [charge('C-1', { settlementAmount: '9600' }), charge('C-2', { settlementAmount: '405' })];
  equal(pickedTotalMinor(listed, new Set(['C-1', 'C-2'])), 10005n);
  deepEqual(publicationPatch(listed, new Set(['C-2', 'C-1']), 'CNY', names), { charges: ['C-1', 'C-2'], declaredTotal: '100.05' });
  deepEqual(publicationPatch(listed, new Set(['C-2']), 'CNY', names), { charges: ['C-2'], declaredTotal: '4.05' });
  deepEqual(publicationPatch(listed, new Set(), 'CNY', names), { charges: [], declaredTotal: '0.00' });
  deepEqual(publicationPatch(listed, new Set(['C-1']), 'XTS', names), { charges: ['C-1'], declaredTotal: '' });
});

test('申明总额照元填、按币种小数位换成最小单位交出去', () => {
  equal(declaredTotalProblem('100.05', 'CNY', names), null);
  equal(declaredTotalProblem('0', 'CNY', names), null);
  equal(declaredTotalProblem('1.005', 'CNY', names), '申明总额照元写，例如 96.00；小数至多 2 位');
  equal(declaredTotalProblem('1.5', 'JPY', names), '申明总额照元写，这个币种没有小数');
  equal(declaredTotalProblem('1', '', names), '先选结算账户；币种的小数位还没读到时稍后再填申明总额');
  deepEqual(statementPublicationSnapshot({ currency: 'CNY', declaredTotal: '100.05', charges: ['C-1'] }, names), {
    currency: 'CNY',
    declaredTotal: '10005',
    charges: ['C-1'],
  });
  deepEqual(statementPublicationSnapshot({ currency: 'XTS', declaredTotal: '1' }, names), { currency: 'XTS', declaredTotal: '1' });
});

test('读到应收账户时账户是下拉、币种随账户不画；费用格总由下面的勾选写', () => {
  const form = settlementDecisionForm('statement-publication');
  const picked = statementPublicationFormWith(form, [{ value: 'ACCT-1', label: 'ACCT-1 · 货主甲 · CNY' }]);
  const field = (path: string) => picked.fields.find((entry) => entry.path === path);
  equal(field('account')?.kind, 'select');
  equal(field('currency')?.carried, true);
  equal(field('charges')?.carried, true);
  const typed = statementPublicationFormWith(form, []);
  equal(typed.fields.find((entry) => entry.path === 'account')?.kind, 'text');
  equal(typed.fields.find((entry) => entry.path === 'currency')?.carried, undefined);
  equal(typed.fields.find((entry) => entry.path === 'charges')?.carried, true);
  const companion = () => null;
  const targets = statementPublicationTargetsWith(statementDecisionTargets, [], companion);
  equal(targets.find((target) => target.id === 'statement-publication')?.formCompanion, companion);
  equal(targets.find((target) => target.id === 'statement-void')?.formCompanion, undefined);
});
