import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import type { CustomerChargeRecord } from './api';
import { chargeDecisionTargets } from './decisions';
import { chargeConfirmationOptionsOf, chargeDecisionTargetsWith, pendingConfirmationOf } from './charge-confirmation-picker';
import { formatMoney } from './money';

function charge(id: string, extra: Partial<CustomerChargeRecord> = {}): CustomerChargeRecord {
  return {
    charge: id,
    feeItem: 'FI-FREIGHT',
    evaluation: 'EV-1',
    stage: 'PROVISIONAL',
    originalCurrency: 'XTS',
    originalAmount: '9600',
    settlementCurrency: 'XTS',
    settlementAmount: '9600',
    formedAt: '2026-12-01T00:00:00Z',
    adjustments: [],
    confirmationBases: [],
    ...extra,
  } as CustomerChargeRecord;
}

test('待确认：没确认、也没被替代的；下拉每笔写包裹、客户、金额与费用项目', () => {
  const rows = [
    charge('SELLCC-1', { parcels: ['DPCL-1'], pendingCounterparty: 'SYN-PARTY-1' }),
    charge('SELLCC-2', { stage: 'CONFIRMED' }),
    charge('SELLCC-3', { superseded: true }),
    charge('SELLCC-4', { stage: 'ESTIMATED' }),
  ];
  deepEqual(pendingConfirmationOf(rows).map((row) => row.charge), ['SELLCC-1', 'SELLCC-4']);
  const options = chargeConfirmationOptionsOf(rows, (id) => (id === 'SYN-PARTY-1' ? '合成客户甲' : undefined));
  deepEqual(options.map((option) => option.value), ['SELLCC-1', 'SELLCC-4']);
  equal(options[0].label.startsWith(`DPCL-1 · 合成客户甲 · ${formatMoney('9600', 'XTS')} · `), true, options[0].label);
  equal(options[1].label.startsWith('包裹确认后关联 · 客户确认时固定 · '), true, options[1].label);
});

test('确认那一口的费用格换成下拉；点中的不在下拉里就补上；读不到照旧手填，调整那一口不动', () => {
  const options = [{ value: 'SELLCC-1', label: 'x' }];
  const swapped = chargeDecisionTargetsWith(chargeDecisionTargets, options, 'SELLCC-9');
  const field = swapped.find((target) => target.id === 'charge-confirmation')?.form?.fields.find((candidate) => candidate.path === 'charge');
  equal(field?.kind, 'select');
  deepEqual(field?.options?.map((option) => option.value), ['SELLCC-1', 'SELLCC-9']);
  const adjustment = swapped.find((target) => target.id === 'charge-adjustment')?.form?.fields.find((candidate) => candidate.path === 'charge');
  equal(adjustment?.kind, 'text');
  const manual = chargeDecisionTargetsWith(chargeDecisionTargets, null, null).find((target) => target.id === 'charge-confirmation')?.form?.fields[0];
  equal(manual?.kind, 'text');
});
