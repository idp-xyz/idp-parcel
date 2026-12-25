import { test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import type { ChargeCodeRecord } from '../../vocabulary/charge-code-catalogue';
import type { SettlementParameterRow } from '../settlement/parameters';
import { feeItemHash, feeItemPlaceHash, feeItemPlaceOf } from './fee-items-address';
import { bpsOf, codeIssue, codeStart, feeItemsOf, gapText, maybeOwing, nameIssue, normalizeCode, ratesText, ruleStart, shownItems, splitRulesOf, splitText, unsortedCodes, usedText } from './fee-items-words';

// 费用项目页的说法与取数：一项归了哪些代码、用在哪头、缺了什么才算挡事、几样规矩怎么填。合成数据，证据记 `S`。

const row = (register: string, fields: Record<string, string>): SettlementParameterRow => ({ register, fields });
const [freight, surcharge, customs, idle] = ['SYN-FEE-FREIGHT', 'SYN-FEE-SURCHARGE', 'SYN-FEE-CUSTOMS', 'SYN-FEE-IDLE'];
const parameters: SettlementParameterRow[] = [
  row('fee-item', { fee_item: freight, name: '运费', registered_at: '2026-12-18T00:00:00Z' }),
  row('fee-item', { fee_item: surcharge, name: '附加费' }),
  row('fee-item', { fee_item: customs, name: '报关费' }),
  row('fee-item', { fee_item: idle }),
  row('fee-item-mapping', { pricing_charge_code: 'LINEHAUL', fee_item: freight }),
  row('fee-item-mapping', { pricing_charge_code: 'BASE', fee_item: freight }),
  row('fee-item-mapping', { pricing_charge_code: 'FUEL', fee_item: surcharge }),
  row('fee-item-mapping', { pricing_charge_code: 'CUSTOMS', fee_item: customs }),
  row('charge-confirmation-condition', { fee_item: freight, required_basis_kind: 'EFFECTIVE_DELIVERY_FINALIZED' }),
  row('charge-attribution', { fee_item: freight, form: 'SOURCE_OCCURRED' }),
  row('charge-confirmation-condition', { fee_item: surcharge, required_basis_kind: 'EFFECTIVE_DELIVERY_FINALIZED' }),
  row('final-outcome-charge-rate', { fee_item: freight, outcome_kind: 'RETURN_COMPLETED', revision: '1', rate_bps: '10000', basis: 'SYN-A' }),
  row('final-outcome-charge-rate', { fee_item: freight, outcome_kind: 'RETURN_COMPLETED', revision: '2', rate_bps: '5000', basis: 'SYN-B' }),
  row('final-outcome-charge-rate', { fee_item: freight, outcome_kind: 'PARCEL_LOST', revision: '1', rate_bps: '0', basis: 'SYN-A' }),
  row('allocation-fee-item-rule', { fee_item: freight, rule_version: 'SYN-ALLOC-FREIGHT/v1' }),
  row('allocation-form', { rule_version: 'SYN-ALLOC-FREIGHT/v1', form: 'BY_WEIGHT' }),
  row('allocation-fee-item-rule', { fee_item: customs, rule_version: 'SYN-ALLOC-CUSTOMS/v1' }),
  row('buy-evaluation-trigger', { occurrence_reason: 'CUSTOMS_CLEARANCE', fee_item_ref: customs, revision: '1' }),
];
const usage: ChargeCodeRecord[] = [
  { chargeCode: 'BASE', priceCardsInUse: 2, sellPriceCardsInUse: 1, warehousePlansInUse: 0 },
  { chargeCode: 'LINEHAUL', priceCardsInUse: 0, sellPriceCardsInUse: 0, warehousePlansInUse: 0 },
  { chargeCode: 'FUEL', priceCardsInUse: 1, sellPriceCardsInUse: 1, warehousePlansInUse: 0 },
  { chargeCode: 'CUSTOMS', priceCardsInUse: 1, sellPriceCardsInUse: 0, warehousePlansInUse: 0 },
  { chargeCode: 'PEAK', priceCardsInUse: 1, sellPriceCardsInUse: 1, warehousePlansInUse: 0 },
];
const rows = feeItemsOf(parameters, usage);
const of = (feeItem: string) => {
  const found = rows.find((each) => each.feeItem === feeItem);
  if (!found) throw new Error(feeItem);
  return found;
};

test('缺东西的排最前；只记成本的项没定几时算数不算缺', () => {
  deepEqual(rows.map((each) => [each.feeItem, each.gaps]), [[surcharge, ['attribution']], [customs, []], [freight, []], [idle, []]]);
  equal(gapText(of(surcharge).gaps), '没定归在哪天');
  equal(gapText(['confirmation', 'attribution']), '没定几时算数、归在哪天');
  equal(usedText(of(customs)), '付供应商的成本');
  equal(usedText(of(freight)), '收客户的费用、付供应商的成本');
  equal(usedText(of(idle)), '');
  deepEqual(of(customs).triggers, ['CUSTOMS_CLEARANCE']);
});

test('价格表不照它收了，先前的费用还在等：照样算缺，另问哪几项还有', () => {
  deepEqual(maybeOwing(rows), [customs, idle]);
  const waiting = feeItemsOf(parameters, usage, [idle, surcharge]);
  deepEqual(waiting.filter(({ gaps }) => gaps.length).map(({ feeItem, gaps, owed }) => [feeItem, gaps, owed]), [[idle, ['confirmation', 'attribution'], true], [surcharge, ['attribution'], false]]);
  equal(usedText(waiting[0]), '先前收客户的费用');
});

test('费用代码在用的情况没读到：在不在用、用在哪头都不知道，不说成没用上', () => {
  const blind = feeItemsOf(parameters, null, [idle]);
  ok(blind.every(({ sells, owed, gaps, codes }) => sells === undefined && !owed && !gaps.length && codes.every(({ inUse }) => inUse === undefined)));
  deepEqual(blind.map(({ feeItem, buys }) => [feeItem, buys]), [[customs, true], [freight, undefined], [idle, undefined], [surcharge, undefined]]);
  deepEqual(maybeOwing(blind), []);
});

test('旧后台不分销售与采购：在用的都当会收客户的钱', () => {
  const old = feeItemsOf(parameters, usage.map(({ sellPriceCardsInUse: _, ...rest }) => rest));
  deepEqual(old.filter(({ gaps }) => gaps.length).map(({ feeItem }) => feeItem), [customs, surcharge]);
});

test('归入的代码标出在不在用；在用却没归类的另列', () => {
  deepEqual(of(freight).codes, [{ code: 'BASE', inUse: true }, { code: 'LINEHAUL', inUse: false }]);
  deepEqual(unsortedCodes(parameters, usage), ['PEAK']);
});

test('收几成取最新一版，零是不收；分法照规则那一册，规则没写怎么分的不替它说', () => {
  equal(ratesText(of(freight)), '退回了 50%、丢了 不收');
  deepEqual(of(freight).rates.RETURN_COMPLETED?.map(({ revision }) => revision), [2, 1]);
  equal(splitText(of(freight)), '按计费重量');
  equal(splitText(of(customs)), '');
  equal(of(customs).split?.rule, 'SYN-ALLOC-CUSTOMS/v1');
  deepEqual(splitRulesOf(parameters), [{ rule: 'SYN-ALLOC-FREIGHT/v1', form: 'BY_WEIGHT', items: [freight] }, { rule: 'SYN-ALLOC-CUSTOMS/v1', form: undefined, items: [customs] }]);
});

test('搜名称、编码与归入的代码；只看要补的', () => {
  const found = (search: string, fix = false) => shownItems(rows, { fix }, search, (code) => (code === 'FUEL' ? '燃油附加费（FUEL）' : code)).map(({ feeItem }) => feeItem);
  deepEqual(found('燃油'), [surcharge]);
  deepEqual(found('syn-fee-idle'), [idle]);
  deepEqual(found('', true), [surcharge]);
  deepEqual(found('运费', true), []);
});

test('编码接着已有的写法起头；登过的、写法不对的、名称重了的都点出来', () => {
  equal(codeStart(rows), 'SYN-FEE-');
  equal(codeStart([{ feeItem: 'FREIGHT' }, { feeItem: 'FUEL' }]), '');
  equal(codeStart([{ feeItem: 'SYN-FEE-A' }]), '');
  equal(normalizeCode('syn fee-x'), 'SYN-FEE-X');
  equal(codeIssue(freight, rows), `${freight} 已经登过了，是「运费」`);
  match(codeIssue('-A', rows) ?? '', /只用大写字母/);
  equal(codeIssue('SYN-FEE-NEW', rows), undefined);
  match(codeIssue(codeStart(rows), rows) ?? '', /后面还没写完/);
  match(nameIssue('运费', rows) ?? '', /已经是 SYN-FEE-FREIGHT 的名称/);
  equal(nameIssue('运费', rows, freight), undefined);
  equal(nameIssue('费'.repeat(41), rows), '最多 40 个字');
});

test('百分数换成万分比：两位小数以内，最多十倍', () => {
  deepEqual(['0', '50', '33.33', '100%', '1000', '1000.01', '-1', '', 'abc', '1.234'].map(bpsOf), [0, 5000, 3333, 10000, 100000, undefined, undefined, undefined, undefined, undefined]);
});

test('规则编号照费用项目的编码起，占用了就换下一版', () => {
  equal(ruleStart(surcharge, []), 'SYN-ALLOC-SURCHARGE/v1');
  equal(ruleStart(freight, ['SYN-ALLOC-FREIGHT/v1']), 'SYN-ALLOC-FREIGHT/v2');
  equal(ruleStart('FREIGHT', []), 'ALLOC-FREIGHT/v1');
});

test('地址：要补的一队、点名的一项', () => {
  deepEqual(feeItemPlaceOf('#/fee-items?task=fix'), { fix: true });
  equal(feeItemPlaceHash('#/fee-items?open=A', { fix: true }), '#/fee-items?task=fix');
  equal(feeItemHash('SYN-FEE-FREIGHT'), '#/fee-items?open=SYN-FEE-FREIGHT');
});
