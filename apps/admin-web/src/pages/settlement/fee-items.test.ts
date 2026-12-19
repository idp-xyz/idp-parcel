import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { feeItemAnswerText, feeItemDraftProblems, feeItemRows, normalizeFeeItem } from './fee-items';
import type { SettlementParameterRow } from './parameters';

// 本文件钉「账务 → 费用项目」一页：每一项归入了哪些代码、按项登的参数登没登，有在用的码归入却缺确认条件或归属日的排前。
// 合成数据，证据记 `S`。

const parameterRows: SettlementParameterRow[] = [
  { register: 'fee-item', fields: { fee_item: 'SYN-FEE-FREIGHT', name: '运费', revision: '2', registered_at: '2026-12-18T00:00:00Z' } },
  { register: 'fee-item', fields: { fee_item: 'SYN-FEE-SURCHARGE', name: '附加费', revision: '1' } },
  { register: 'fee-item', fields: { fee_item: 'SYN-FEE-IDLE', revision: '1' } },
  { register: 'fee-item-mapping', fields: { pricing_charge_code: 'LINEHAUL_FREIGHT', fee_item: 'SYN-FEE-FREIGHT', basis_ref: 'SYN-B' } },
  { register: 'fee-item-mapping', fields: { pricing_charge_code: 'BASE_FREIGHT', fee_item: 'SYN-FEE-FREIGHT', basis_ref: 'SYN-B' } },
  { register: 'fee-item-mapping', fields: { pricing_charge_code: 'FUEL_SURCHARGE', fee_item: 'SYN-FEE-SURCHARGE', basis_ref: 'SYN-B' } },
  { register: 'charge-confirmation-condition', fields: { fee_item: 'SYN-FEE-FREIGHT', required_basis_kind: 'EFFECTIVE_DELIVERY_FINALIZED' } },
  { register: 'charge-attribution', fields: { fee_item: 'SYN-FEE-FREIGHT', form: 'SOURCE_OCCURRED' } },
  { register: 'charge-confirmation-condition', fields: { fee_item: 'SYN-FEE-SURCHARGE', required_basis_kind: 'EFFECTIVE_DELIVERY_FINALIZED' } },
  { register: 'allocation-fee-item-rule', fields: { fee_item: 'SYN-FEE-FREIGHT', rule_version: 'SYN-RULE/v1' } },
];

const catalogue = {
  loaded: true,
  entries: [
    { chargeCode: 'BASE_FREIGHT', priceCardsInUse: 2, warehousePlansInUse: 0 },
    { chargeCode: 'LINEHAUL_FREIGHT', priceCardsInUse: 0, warehousePlansInUse: 0 },
    { chargeCode: 'FUEL_SURCHARGE', priceCardsInUse: 1, warehousePlansInUse: 0 },
  ],
};

test('每一项列出归入的代码与按项登的参数；有在用的码归入却缺确认条件或归属日的排最前', () => {
  const rows = feeItemRows(parameterRows, catalogue);
  deepEqual(
    rows.map((row) => [row.feeItem, row.gaps]),
    [
      ['SYN-FEE-SURCHARGE', ['归属日']],
      ['SYN-FEE-FREIGHT', []],
      ['SYN-FEE-IDLE', []],
    ],
  );
  const freight = rows.find((row) => row.feeItem === 'SYN-FEE-FREIGHT');
  deepEqual(freight?.codes, ['BASE_FREIGHT', 'LINEHAUL_FREIGHT']);
  deepEqual(freight?.codesInUse, ['BASE_FREIGHT']);
  equal(freight?.confirmation, 'EFFECTIVE_DELIVERY_FINALIZED');
  equal(freight?.attribution, 'SOURCE_OCCURRED');
  equal(freight?.allocation, 'SYN-RULE/v1');
  const idle = rows.find((row) => row.feeItem === 'SYN-FEE-IDLE');
  equal(idle?.name, undefined);
  deepEqual(idle?.codes, []);
});

test('登记表单：编码照结算领域的文法收，名称不能空、最多 40 个字；输入时规整成编码的写法', () => {
  equal(normalizeFeeItem('fee freight'), 'FEE-FREIGHT');
  deepEqual(feeItemDraftProblems({ feeItem: 'IDP-FEE-FREIGHT', name: '运费' }), []);
  deepEqual(feeItemDraftProblems({ feeItem: '-FEE', name: ' ' }), ['编码只能是大写字母、数字、点、横线和下划线，以字母或数字开头，最多 64 位', '请填写名称']);
  deepEqual(feeItemDraftProblems({ feeItem: 'FEE', name: '费'.repeat(41) }), ['名称最多 40 个字']);
});

test('登记的答复写成一句话', () => {
  equal(feeItemAnswerText({ kind: 'outcome', status: 201, body: { outcome: 'REGISTERED' } }), '已登记');
  equal(feeItemAnswerText({ kind: 'outcome', status: 200, body: { outcome: 'ALREADY_REGISTERED' } }), '这个编码已经是这个名称，没有变化');
  equal(feeItemAnswerText({ kind: 'notGranted' }), '没有登记：没有登记册配置写授予');
});
