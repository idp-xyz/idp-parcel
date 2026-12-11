import { equal, match } from 'node:assert/strict';
import { test } from 'node:test';
import {
  customerChargeEmptyDescription,
  customerChargeStallNote,
  customerChargeStallsOf,
  settlementParametersTabOf,
  settlementStallsHash,
} from './charge-stalls';
import type { SettlementParameterRow } from './parameters';

const stall = (source: string, cause: string, subject: string): SettlementParameterRow => ({ register: 'billing-stall', fields: { source, cause, subject } });

const rows: SettlementParameterRow[] = [
  stall('SELL_INITIATION', 'SELL_BILLING_MOMENT_NOT_ADOPTED', 'SYN-P1'),
  stall('SELL_INITIATION', 'SELL_BILLING_MOMENT_NOT_ADOPTED', 'SYN-P2'),
  stall('SELL_REQUEST', 'PRICING_INPUT_UNAVAILABLE', 'SYN-P3'),
  stall('BUY_INITIATION', 'PRICE_CARD_NOT_CONFIGURED', 'SYN-OCC-1'),
  { register: 'billing-moment', fields: { account: 'SYN-ACCT-1' } },
];

test('客户费用页只数客户费用那一侧停着的计费，按停因合计，多的在前', () => {
  const stalls = customerChargeStallsOf(rows);
  equal(stalls.length, 3);
  equal(customerChargeStallNote(stalls), '有 3 笔客户费用停着没算出来：这一户还没登计费时点（2 笔）；计价要用的重量或地址还没有（1 笔）。补登对应的参数之后会自己续办，不用逐件重推。');
  equal(customerChargeStallNote([]), undefined);
});

test('客户费用册为空时：有停着的说停着并指去待处理，没有才说会自动算出来', () => {
  match(customerChargeEmptyDescription(customerChargeStallsOf(rows)), /^有 3 笔客户费用停着没算出来.*去「结算参数」的「待处理」看停在哪一格。$/);
  match(customerChargeEmptyDescription([]), /^运单收寄、签收之后系统会按价格表自动算出费用/);
});

test('结算参数页的签放在地址上：待处理签的地址读回仍是待处理，认不得的签不算', () => {
  equal(settlementStallsHash, '#/settlement-parameters?tab=stalls');
  equal(settlementParametersTabOf(settlementStallsHash, ['stalls', 'billing']), 'stalls');
  equal(settlementParametersTabOf('#/settlement-parameters?tab=nope', ['stalls']), undefined);
  equal(settlementParametersTabOf('#/settlement-parameters', ['stalls']), undefined);
});

test('结算参数页的签放在地址上：客户费用页指过去的是待处理签，不认得的签名当没点名', () => {
  const tabs = ['stalls', 'accounts', 'billing'];
  equal(settlementParametersTabOf(settlementStallsHash, tabs), 'stalls');
  equal(settlementParametersTabOf('#/settlement-parameters?tab=billing', tabs), 'billing');
  equal(settlementParametersTabOf('#/settlement-parameters?tab=nope', tabs), undefined);
  equal(settlementParametersTabOf('#/settlement-parameters', tabs), undefined);
});
