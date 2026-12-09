import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { buildGuidedPayload, initialGuidedValues } from '../../components/guided-form/guided-forms';
import { currentExpectedCosts } from './supplier-bills';
import { emptyRefdataNames, setCurrentRefdataNames, type RefdataNames } from '../refdata-names';
import {
  adjustmentNameOf,
  adjustmentsAsExpectedCosts,
  mergeCostsByVersion,
  adjustmentRegistrationSnapshot,
  supplierCostAdjustmentForm,
  supplierCostAdjustmentListPath,
  supplierCostAdjustmentOutcomeLabels,
  supplierCostAdjustmentRegistrationTarget,
  supplierCostAdjustmentWithdrawalTarget,
  withdrawalPrefill,
  type SupplierCostAdjustmentRecord,
} from './supplier-cost-adjustments';

const filled = {
  adjustment: 'SYN-CADJ-01',
  supplier: 'SYN-SUPPLIER-01',
  parcel: 'SYN-PARCEL-01',
  feeItem: 'SYN-FEE-LABEL',
  kind: 'MEASUREMENT_CORRECTION',
  basis: '复称 1.8 kg，按 2 kg 档计',
  currency: 'USD',
  amount: '2.50',
  original: 'SYN-NOTICE-01',
};

const usd = { countries: new Map(), currencies: new Map(), currencyScales: new Map([['USD', 2]]) } as RefdataNames;

function built(id: Parameters<typeof supplierCostAdjustmentForm>[0], values: Record<string, unknown>) {
  const definition = supplierCostAdjustmentForm(id);
  return buildGuidedPayload(definition, { ...initialGuidedValues(definition.fields), ...values });
}

const row = (extra: Partial<SupplierCostAdjustmentRecord> = {}): SupplierCostAdjustmentRecord => ({
  version: 'ADJ/SYN-CADJ-01',
  supplier: 'SYN-SUPPLIER-01',
  parcel: 'SYN-PARCEL-01',
  feeItem: 'SYN-FEE-LABEL',
  kind: 'SURCHARGE',
  basis: '偏远附加费',
  currency: 'USD',
  amountMinor: '250',
  original: 'SYN-NOTICE-01',
  enteredBy: 'syn-operator',
  registeredAt: '2026-12-01T08:00:00Z',
  ...extra,
});

test('登记调整成本：九格都必填，金额照通知按元填，交给登记口前换成最小单位', () => {
  setCurrentRefdataNames(usd);
  try {
    const answer = built('registration', filled);
    ok(answer.ok);
    if (answer.ok) {
      deepEqual(answer.payload, filled);
      const { amount: _amount, ...rest } = filled;
      deepEqual(adjustmentRegistrationSnapshot(answer.payload, usd), { ...rest, amountMinor: '250' });
    }
    for (const path of Object.keys(filled)) equal(built('registration', { ...filled, [path]: '' }).ok, false, path);
    for (const amount of ['0', '-5', '2.555', '1e3']) equal(built('registration', { ...filled, amount }).ok, false, amount);
    equal(built('registration', { ...filled, adjustment: 'ADJ/SYN-CADJ-01' }).ok, false);
  } finally {
    setCurrentRefdataNames(emptyRefdataNames);
  }
  // 币种小数位没读到时不猜，表单拦下；JSON 口直接写了 amountMinor 的原样交。
  equal(built('registration', filled).ok, false);
  deepEqual(adjustmentRegistrationSnapshot({ amountMinor: '250', currency: 'USD' }, usd), { amountMinor: '250', currency: 'USD' });
  equal(supplierCostAdjustmentRegistrationTarget.endpoint, 'POST /settlement-supplier-cost-adjustment-registrations');
});

test('撤下收不带前缀的标识与原因，从一行带过来的就是那个标识', () => {
  equal(adjustmentNameOf('ADJ/SYN-CADJ-01'), 'SYN-CADJ-01');
  equal(adjustmentNameOf('SYN-CADJ-01'), 'SYN-CADJ-01');
  deepEqual(withdrawalPrefill(row()), { adjustment: 'SYN-CADJ-01' });
  const answer = built('withdrawal', { adjustment: 'SYN-CADJ-01', reason: '承运商撤回' });
  ok(answer.ok);
  equal(built('withdrawal', { adjustment: 'SYN-CADJ-01', reason: '' }).ok, false);
  equal(built('withdrawal', { adjustment: 'ADJ/SYN-CADJ-01', reason: '承运商撤回' }).ok, false);
  equal(supplierCostAdjustmentWithdrawalTarget.endpoint, 'POST /settlement-supplier-cost-adjustment-withdrawals');
});

test('后端的每个结果词都有说法', () => {
  for (const outcome of [
    'ADJUSTMENT_REGISTERED',
    'ALREADY_REGISTERED',
    'CONTENT_CONFLICT',
    'INPUT_NOT_ACCEPTED',
    'ADJUSTMENT_WITHDRAWN',
    'ALREADY_WITHDRAWN',
    'ADJUSTMENT_NOT_FOUND',
    'PAYABLE_ALREADY_FORMED',
  ]) {
    ok(supplierCostAdjustmentOutcomeLabels[outcome], outcome);
  }
});

test('账单登记表单里：调整成本按供应商与币种列出来，撤下的不列，点名用的是带前缀的版本', () => {
  const costs = adjustmentsAsExpectedCosts([
    row(),
    row({ version: 'ADJ/SYN-CADJ-02', withdrawnAt: '2026-12-02T08:00:00Z', withdrawnBy: 'syn-operator', withdrawalReason: '承运商撤回' }),
    row({ version: 'ADJ/SYN-CADJ-03', supplier: 'SYN-SUPPLIER-02' }),
    row({ version: 'ADJ/SYN-CADJ-04', currency: 'SGD' }),
  ]);
  const selectable = currentExpectedCosts(costs, 'USD', 'SYN-SUPPLIER-01');
  deepEqual(
    selectable.map((cost) => cost.version),
    ['ADJ/SYN-CADJ-01'],
  );
  equal(selectable[0].settlementAmount, '250');
  equal(selectable[0].feeItem, 'SYN-FEE-LABEL');
  ok(selectable[0].agreement.includes('调整成本（附加费）'));
});

test('查看口的地址按包裹与供应商各自带筛选；按供应商取回的并进成本表时同一版本只留一份', () => {
  equal(supplierCostAdjustmentListPath(), '/settlement-supplier-cost-adjustments');
  equal(supplierCostAdjustmentListPath(' SYN-PARCEL-01 '), '/settlement-supplier-cost-adjustments?parcel=SYN-PARCEL-01');
  equal(supplierCostAdjustmentListPath('', 'SYN SUPPLIER/01'), '/settlement-supplier-cost-adjustments?supplier=SYN+SUPPLIER%2F01');

  const row = (version: string): SupplierCostAdjustmentRecord => ({
    version, supplier: 'SYN-SUPPLIER-01', parcel: 'SYN-PARCEL-01', feeItem: 'SYN-FEE-LABEL', kind: 'SURCHARGE', basis: 'SYN',
    currency: 'USD', amountMinor: '100', original: 'SYN-NOTICE-01', enteredBy: 'OPERATOR/SYN', registeredAt: '2026-12-01T00:00:00Z',
  });
  const base = adjustmentsAsExpectedCosts([row('ADJ/SYN-1')]);
  const merged = mergeCostsByVersion(base, adjustmentsAsExpectedCosts([row('ADJ/SYN-1'), row('ADJ/SYN-OLD')]));
  deepEqual(merged.map((cost) => cost.version), ['ADJ/SYN-1', 'ADJ/SYN-OLD']);
  equal(merged[0], base[0]);
});
