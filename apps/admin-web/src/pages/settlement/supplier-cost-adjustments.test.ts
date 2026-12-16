import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { SettlementParameterRow } from './parameters';
import { currentExpectedCosts } from './supplier-bills';
import {
  adjustmentDraftProblems,
  adjustmentNameOf,
  adjustmentPayloadOf,
  adjustmentRefusalText,
  adjustmentRegistered,
  adjustmentScopeText,
  adjustmentsAsExpectedCosts,
  customsFeeItemOf,
  draftTotalText,
  emptyAdjustmentDraft,
  kindChanged,
  manualCustomsFeesOf,
  mergeCostsByVersion,
  namesManualCosts,
  parcelsIn,
  quantityTotalMinor,
  requestedDeclarationOf,
  sharedWithoutRule,
  supplierCostAdjustmentListPath,
  supplierCostAdjustmentOutcomeLabels,
  withoutRequestedDeclaration,
  type SupplierCostAdjustmentDraft,
  type SupplierCostAdjustmentRecord,
} from './supplier-cost-adjustments';

// Covers: dox/contexts/settlement-accounting.md「供应商成本」——人工登记的成本。

const now = new Date('2026-12-16T08:00:00Z');

const draft = (extra: Partial<SupplierCostAdjustmentDraft> = {}): SupplierCostAdjustmentDraft => ({
  ...emptyAdjustmentDraft('COST-SYN-1'),
  supplier: 'SYN-SUPPLIER-01',
  parcels: 'SYN-PARCEL-01',
  incurredLocal: '2026-12-01T10:00',
  feeItem: 'SYN-FEE-WAREHOUSE',
  currency: 'CNY',
  amount: '420.00',
  note: '11 月仓租',
  original: 'SYN-BILL-01',
  ...extra,
});

const row = (extra: Partial<SupplierCostAdjustmentRecord> = {}): SupplierCostAdjustmentRecord => ({
  version: 'ADJ/SYN-CADJ-01',
  supplier: 'SYN-SUPPLIER-01',
  parcels: ['SYN-PARCEL-01'],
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

test('四种各交各的格：服务费可落包裹、批次或都不落，报关费只带批次，承运商调整不带发生时间', () => {
  deepEqual(adjustmentDraftProblems(draft(), 2, now), {});
  const service = adjustmentPayloadOf(draft({ parcels: 'SYN-P1\nSYN-P2, SYN-P1' }), 2);
  deepEqual(service.parcels, ['SYN-P1', 'SYN-P2']);
  equal(service.amountMinor, '42000');
  equal(service.incurredAt, new Date('2026-12-01T10:00').toISOString().replace('.000Z', 'Z'));
  equal('declaration' in service, false);

  const monthly = draft({ scope: 'NONE', parcels: '' });
  deepEqual(adjustmentDraftProblems(monthly, 2, now), {});
  const spread = adjustmentPayloadOf(monthly, 2);
  equal('parcels' in spread || 'declaration' in spread, false);

  const customs = kindChanged(draft({ declaration: 'SYN-DU-1' }), 'CUSTOMS_FEE');
  equal(customs.scope, 'DECLARATION');
  const fee = adjustmentPayloadOf({ ...customs, declaration: 'SYN-DU-1' }, 2);
  equal(fee.declaration, 'SYN-DU-1');
  equal('parcels' in fee, false);

  const carrier = kindChanged(draft({ scope: 'NONE', pricing: 'UNIT_PRICE', incurredLocal: '' }), 'SURCHARGE');
  deepEqual([carrier.scope, carrier.pricing], ['PARCELS', 'AMOUNT']);
  deepEqual(adjustmentDraftProblems(carrier, 2, now), {});
  equal('incurredAt' in adjustmentPayloadOf(carrier, 2), false);
  ok(adjustmentDraftProblems({ ...carrier, parcels: 'SYN-P1 SYN-P2' }, 2, now).parcels?.includes('一件一笔'));
});

test('从报关费换走，不留着带出来的报关批次', () => {
  const customs = kindChanged(draft({ declaration: 'SYN-DU-1' }), 'CUSTOMS_FEE');
  const service = kindChanged({ ...customs, declaration: 'SYN-DU-1' }, 'SERVICE_FEE');
  deepEqual([service.scope, service.declaration], ['PARCELS', '']);
  const onBatch = draft({ scope: 'DECLARATION', declaration: 'SYN-DU-1' });
  deepEqual([kindChanged(onBatch, 'CUSTOMS_FEE').declaration], ['SYN-DU-1']);
});

test('每一格缺了都说，时间不能在将来，币种小数位没读到时不猜', () => {
  const blank = adjustmentDraftProblems(emptyAdjustmentDraft('COST-SYN-1'), undefined, now);
  for (const field of ['supplier', 'parcels', 'incurredLocal', 'feeItem', 'currency', 'amount', 'note', 'original'] as const) ok(blank[field], field);
  ok(adjustmentDraftProblems(draft({ scope: 'DECLARATION' }), 2, now).declaration);
  ok(adjustmentDraftProblems(draft({ incurredLocal: '2027-01-01T00:00' }), 2, now).incurredLocal?.includes('还没到'));
  for (const amount of ['0', '-5', '2.555', '1e3']) ok(adjustmentDraftProblems(draft({ amount }), 2, now).amount, amount);
  ok(adjustmentDraftProblems(draft(), undefined, now).amount);
  ok(adjustmentDraftProblems(draft({ parcels: Array.from({ length: 1001 }, (_, at) => `SYN-P${at}`).join('\n') }), 2, now).parcels?.includes('1001'));
});

test('数量乘单价精确到最小单位，除不尽到分的不替人舍入', () => {
  equal(quantityTotalMinor('12', '35.00', 2), 42000n);
  equal(quantityTotalMinor('3.5', '1.20', 2), 420n);
  equal(quantityTotalMinor('1,200', '0.35', 2), 42000n);
  equal(quantityTotalMinor('0.1', '0.2', 2), 2n);
  equal(quantityTotalMinor('3', '0.333', 2), null);
  equal(quantityTotalMinor('3', '100', 0), 300n);
  equal(quantityTotalMinor('', '35', 2), null);

  const priced = draft({ pricing: 'UNIT_PRICE', quantity: '12', unit: '板', unitPrice: '35.00', amount: '', note: '' });
  deepEqual(adjustmentDraftProblems(priced, 2, now), {});
  equal(draftTotalText(priced, 2), '合计 420.00 CNY');
  const payload = adjustmentPayloadOf(priced, 2);
  deepEqual([payload.amountMinor, payload.basis], ['42000', '12 板 × 35.00 CNY']);
  equal(adjustmentPayloadOf({ ...priced, note: '含卸车' }, 2).basis, '12 板 × 35.00 CNY；含卸车');
  ok(adjustmentDraftProblems({ ...priced, quantity: '3', unitPrice: '0.333' }, 2, now).unitPrice?.includes('直接填金额'));
  for (const quantity of ['0', '', '-1', 'x']) ok(adjustmentDraftProblems({ ...priced, quantity }, 2, now).quantity, quantity);
});

test('落在哪里说得出来；几件共担而费用项目没登怎么分摊的先提醒，读不到册时不乱说', () => {
  equal(adjustmentScopeText({ parcels: [] }), '不分到包裹');
  equal(adjustmentScopeText({ parcels: ['SYN-P1'] }), 'SYN-P1');
  equal(adjustmentScopeText({ parcels: ['SYN-P1', 'SYN-P2'] }), 'SYN-P1 等 2 件');
  equal(adjustmentScopeText({ parcels: ['SYN-P1', 'SYN-P2'], declaration: 'SYN-DU-1' }), '报关批次 SYN-DU-1（2 件）');
  equal(sharedWithoutRule(2, 'SYN-FEE', new Set()), true);
  equal(sharedWithoutRule(2, 'SYN-FEE', new Set(['SYN-FEE'])), false);
  equal(sharedWithoutRule(1, 'SYN-FEE', new Set()), false);
  equal(sharedWithoutRule(2, 'SYN-FEE', null), false);
  deepEqual(parcelsIn(' SYN-P1，SYN-P2;\nSYN-P1 '), ['SYN-P1', 'SYN-P2']);
});

test('报关费的费用项目照报关的成本触发带出来', () => {
  const trigger = (reason: string, feeItem?: string): SettlementParameterRow => ({
    register: 'buy-evaluation-trigger',
    fields: { occurrence_reason: reason, ...(feeItem ? { fee_item_ref: feeItem } : {}) },
  });
  equal(customsFeeItemOf([trigger('ACTUAL_FULFILLMENT', 'SYN-FREIGHT'), trigger('CUSTOMS_CLEARANCE', 'SYN-CUSTOMS')]), 'SYN-CUSTOMS');
  equal(customsFeeItemOf([trigger('CUSTOMS_CLEARANCE')]), '');
  equal(customsFeeItemOf([]), '');
});

test('后端的每个结果词都有说法，服务端给了中文原话就用它的', () => {
  for (const outcome of [
    'ADJUSTMENT_REGISTERED', 'ALREADY_REGISTERED', 'CONTENT_CONFLICT', 'INPUT_NOT_ACCEPTED',
    'ADJUSTMENT_WITHDRAWN', 'ALREADY_WITHDRAWN', 'ADJUSTMENT_NOT_FOUND', 'PAYABLE_ALREADY_FORMED',
  ]) {
    ok(supplierCostAdjustmentOutcomeLabels[outcome], outcome);
  }
  equal(adjustmentRefusalText({ outcome: 'INPUT_NOT_ACCEPTED', refusal: '没有这个报关批次。' }), '没有这个报关批次。');
  equal(adjustmentRefusalText({ outcome: 'INPUT_NOT_ACCEPTED', refusal: 'parcels: too many' }), '内容不成立，没有登记');
  equal(adjustmentRegistered({ outcome: 'ALREADY_REGISTERED' }), true);
  equal(adjustmentRegistered({ outcome: 'CONTENT_CONFLICT' }), false);
  equal(adjustmentNameOf('ADJ/SYN-CADJ-01'), 'SYN-CADJ-01');
  equal(adjustmentNameOf('SYN-CADJ-01'), 'SYN-CADJ-01');
});

test('账单登记表单里：人工登记的按供应商与币种列出来，撤下的不列，点名用的是带前缀的版本', () => {
  const costs = adjustmentsAsExpectedCosts([
    row(),
    row({ version: 'ADJ/SYN-CADJ-02', withdrawnAt: '2026-12-02T08:00:00Z', withdrawnBy: 'syn-operator', withdrawalReason: '承运商撤回' }),
    row({ version: 'ADJ/SYN-CADJ-03', supplier: 'SYN-SUPPLIER-02' }),
    row({ version: 'ADJ/SYN-CADJ-04', currency: 'SGD' }),
    row({ version: 'ADJ/SYN-CADJ-05', kind: 'CUSTOMS_FEE', parcels: ['SYN-P1', 'SYN-P2'], declaration: 'SYN-DU-1', incurredAt: '2026-11-30T08:00:00Z' }),
    row({ version: 'ADJ/SYN-CADJ-06', kind: 'SERVICE_FEE', parcels: [], incurredAt: '2026-11-30T08:00:00Z' }),
  ]);
  const selectable = currentExpectedCosts(costs, 'USD', 'SYN-SUPPLIER-01');
  deepEqual(
    [...selectable.map((cost) => cost.version)].sort(),
    ['ADJ/SYN-CADJ-01', 'ADJ/SYN-CADJ-05', 'ADJ/SYN-CADJ-06'],
  );
  const customs = selectable.find((cost) => cost.version === 'ADJ/SYN-CADJ-05');
  equal(customs?.settlementAmount, '250');
  equal(customs?.occurrenceScope, 'SYN-DU-1');
  equal(customs?.occurredAt, '2026-11-30T08:00:00Z');
  ok(customs?.agreement.includes('报关费'));
});

test('查看口的地址按包裹与供应商各自带筛选；按供应商取回的并进成本表时同一版本只留一份', () => {
  equal(supplierCostAdjustmentListPath(), '/settlement-supplier-cost-adjustments');
  equal(supplierCostAdjustmentListPath(' SYN-PARCEL-01 '), '/settlement-supplier-cost-adjustments?parcel=SYN-PARCEL-01');
  equal(supplierCostAdjustmentListPath('', 'SYN SUPPLIER/01'), '/settlement-supplier-cost-adjustments?supplier=SYN+SUPPLIER%2F01');
  const base = adjustmentsAsExpectedCosts([row({ version: 'ADJ/SYN-1' })]);
  const merged = mergeCostsByVersion(base, adjustmentsAsExpectedCosts([row({ version: 'ADJ/SYN-1' }), row({ version: 'ADJ/SYN-OLD' })]));
  deepEqual(merged.map((cost) => cost.version), ['ADJ/SYN-1', 'ADJ/SYN-OLD']);
  equal(merged[0], base[0]);
});

test('问这几批的报关费有没有人登过：一口带上各批，撤下的与同一批的服务费不算，读不到答不知道', async () => {
  const asked: string[] = [];
  const read = (rows: SupplierCostAdjustmentRecord[]) => (path: string) => {
    asked.push(path);
    return Promise.resolve({ kind: 'outcome', status: 200, body: { outcome: 'SUPPLIER_COST_ADJUSTMENTS_LISTED', rows } } as const);
  };
  const found = await manualCustomsFeesOf(
    ['SYN-DU-1', 'SYN-DU-2', 'SYN-DU-3'],
    read([
      row({ version: 'ADJ/1', kind: 'CUSTOMS_FEE', declaration: 'SYN-DU-1' }),
      row({ version: 'ADJ/2', kind: 'CUSTOMS_FEE', declaration: 'SYN-DU-2', withdrawnAt: '2026-12-02T08:00:00Z' }),
      row({ version: 'ADJ/3', kind: 'SERVICE_FEE', declaration: 'SYN-DU-3' }),
    ]),
  );
  deepEqual([...(found?.keys() ?? [])], ['SYN-DU-1']);
  deepEqual(asked, ['/settlement-supplier-cost-adjustments?declaration=SYN-DU-1&declaration=SYN-DU-2&declaration=SYN-DU-3']);
  equal((await manualCustomsFeesOf([], read([])))?.size, 0);
  equal(asked.length, 1);
  equal(await manualCustomsFeesOf(['SYN-DU-1'], () => Promise.resolve({ kind: 'noAnswer', status: 503 } as never)), null);
});

test('报关批次指过来的地址带着批次；开过一次就从地址上拿掉，别的签上的同名参数不认', () => {
  const hash = '#/supplier-bills?tab=manual-costs&declaration=SYN-DU-1';
  equal(requestedDeclarationOf(hash), 'SYN-DU-1');
  equal(requestedDeclarationOf('#/supplier-bills?declaration=SYN-DU-1'), '');
  equal(namesManualCosts('#/supplier-bills?tab=manual-costs'), true);
  equal(namesManualCosts('#/supplier-bills'), false);
  equal(withoutRequestedDeclaration(hash), '#/supplier-bills');
});
