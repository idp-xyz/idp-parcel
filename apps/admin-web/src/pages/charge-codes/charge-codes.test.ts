import { test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import type { ChargeCodeRecord } from '../../vocabulary/charge-code-catalogue';
import { chargeCodeLibrary, referenceChargeCodeNames } from '../../vocabulary/charge-code-library';
import type { SettlementParameterRow } from '../settlement/parameters';
import { codeHash, codePlaceHash, codePlaceOf, codesOfItemHash, codeTaskHash, everyCode, unsorted } from './charge-codes-address';
import { accountChanges, basesUsed, codeIssue, codesOf, discountAlone, gapText, itemChoices, kindChoices, libraryOf, missingSides, nameFor, nameIssue, normalizeCode, shownCodes, usedText, type Code } from './charge-codes-words';

// 费用代码页的说法与取数：什么算要归类、要改选、没选科目，怎么筛，登一个、成批归类与选科目时送哪几处。合成数据，证据记 `S`。

const row = (register: string, fields: Record<string, string>): SettlementParameterRow => ({ register, fields });
const account = (code: string, name: string, direction: string, rest: Record<string, string> = {}) => row('ledger-account', { account_code: code, name, category: 'PROFIT_LOSS', balance_direction: direction, active: 'true', ...rest });
const on = (code: string, side: string, ledger: string, revision = '1') => row('charge-code-ledger-account', { pricing_charge_code: code, side, ledger_account: ledger, revision });
const parameters: SettlementParameterRow[] = [
  row('fee-item', { fee_item: 'SYN-FEE-FREIGHT', name: '运费' }),
  row('fee-item', { fee_item: 'SYN-FEE-OTHER' }),
  row('fee-item-mapping', { pricing_charge_code: 'BASE_FREIGHT', fee_item: 'SYN-FEE-FREIGHT', basis_ref: 'SYN-OLD', registered_at: '2026-12-01T00:00:00Z' }),
  row('fee-item-mapping', { pricing_charge_code: 'MINIMUM_CHARGE', fee_item: 'SYN-FEE-FREIGHT', basis_ref: 'SYN-NEW', registered_at: '2026-12-10T00:00:00Z' }),
  row('fee-item-mapping', { pricing_charge_code: 'PICKUP_FEE', fee_item: 'SYN-FEE-FREIGHT', basis_ref: 'SYN-OLD', registered_at: '2026-12-02T00:00:00Z' }),
  account('6001', '主营业务收入', 'CREDIT'),
  account('600101', '运费收入', 'CREDIT', { parent_code: '6001' }),
  account('6401', '主营业务成本', 'DEBIT'),
  account('6402', '其他业务成本', 'DEBIT', { active: 'false' }),
  on('BASE_FREIGHT', 'INCOME', '600101', '3'),
  on('BASE_FREIGHT', 'COST', '6401'),
  on('PICKUP_FEE', 'INCOME', '6001'),
  on('PICKUP_FEE', 'COST', '6402'),
];
const catalogue: ChargeCodeRecord[] = [
  { chargeCode: 'BASE_FREIGHT', name: '基础运费', revision: 2, priceCardsInUse: 3, sellPriceCardsInUse: 2, warehousePlansInUse: 1 },
  { chargeCode: 'FUEL_SURCHARGE', name: '燃油附加费', revision: 1, priceCardsInUse: 1, sellPriceCardsInUse: 0, warehousePlansInUse: 0 },
  { chargeCode: 'MINIMUM_CHARGE', name: '最低收费', builtIn: true, priceCardsInUse: 1, sellPriceCardsInUse: 1, warehousePlansInUse: 0 },
  { chargeCode: 'PICKUP_FEE', name: '上门揽收费', revision: 1, priceCardsInUse: 0, sellPriceCardsInUse: 0, warehousePlansInUse: 0 },
  { chargeCode: 'SYN_OWN', revision: 1, priceCardsInUse: 0, sellPriceCardsInUse: 0, warehousePlansInUse: 0 },
];
const rows = codesOf(catalogue, parameters);
const of = (code: string, all: readonly Code[] = rows) => {
  const found = all.find((each) => each.code === code);
  if (!found) throw new Error(code);
  return found;
};
const codes = (each: readonly Code[]) => each.map(({ code }) => code);

test('在用没归类的排最前，出不了凭证的其次，其余照参考库的次序；用在哪一头才催哪一头的科目', () => {
  deepEqual(rows.map(({ code, gaps }) => [code, gaps]), [
    ['FUEL_SURCHARGE', ['sort', 'accounts']],
    ['PICKUP_FEE', ['repick']],
    ['MINIMUM_CHARGE', ['accounts']],
    ['BASE_FREIGHT', []],
    ['SYN_OWN', []],
  ]);
  deepEqual(missingSides(of('FUEL_SURCHARGE')), ['COST']);
  deepEqual(missingSides(of('MINIMUM_CHARGE')), ['INCOME']);
  equal(gapText(of('FUEL_SURCHARGE')), '在用着却没归进费用项目，它的费用一算出来就停住。没选成本科目，用到它的业务出不了凭证。');
  equal(gapText(of('PICKUP_FEE')), '收入科目 6001 下面有了明细，成本科目 6402 停用了，用到它的业务出不了凭证。');
  equal(usedText(of('BASE_FREIGHT')), '客户价格表 2 张、供应商价格表 1 张、仓储方案 1 个');
  equal(usedText(of('SYN_OWN')), '');
});

test('归类与科目没读到：不当成没归类、没选；没登过会计科目的公司不催选科目', () => {
  ok(codesOf(catalogue, null).every(({ gaps, item }) => !gaps.length && !item));
  const bare = codesOf(catalogue, parameters.filter(({ register }) => !register.endsWith('ledger-account')));
  deepEqual(bare.filter(({ gaps }) => gaps.length).map(({ code, gaps }) => [code, gaps]), [['FUEL_SURCHARGE', ['sort']]]);
});

test('旧后台不分销售与采购：在用的都当会收客户的钱', () => {
  const old = codesOf(catalogue.map(({ sellPriceCardsInUse: _, ...rest }) => rest), parameters);
  deepEqual(missingSides(of('FUEL_SURCHARGE', old)), ['INCOME']);
});

test('筛：一队、归在哪项、哪一类、没选哪一头；搜得到英文叫法、费用项目与科目的名称', () => {
  const shown = (place: Partial<typeof everyCode>, search = '') => codes(shownCodes(rows, { ...everyCode, ...place }, search, (item) => (item === 'SYN-FEE-FREIGHT' ? '运费' : item)));
  deepEqual(shown({ task: 'accounts' }), ['FUEL_SURCHARGE', 'MINIMUM_CHARGE']);
  deepEqual(shown({ item: 'SYN-FEE-FREIGHT' }), ['PICKUP_FEE', 'MINIMUM_CHARGE', 'BASE_FREIGHT']);
  deepEqual(shown({ item: unsorted }), ['FUEL_SURCHARGE', 'SYN_OWN']);
  deepEqual(shown({ kind: 'freight', lacks: 'COST' }), []);
  deepEqual(shown({ lacks: 'INCOME' }), ['FUEL_SURCHARGE', 'MINIMUM_CHARGE', 'SYN_OWN']);
  deepEqual(shown({}, 'fsc'), ['FUEL_SURCHARGE']);
  deepEqual(shown({}, '运费收入'), ['BASE_FREIGHT']);
  deepEqual(shown({}, '运费').length, 3);
  deepEqual(kindChoices(rows).map(({ label }) => label), ['运费', '燃油与时段附加费', '自己定的', '系统补的']);
});

test('地址：看一队时别的条件都放下；认不得的不当真；拼过来的打得开', () => {
  deepEqual(codePlaceOf('#/charge-codes?task=sort&kind=freight'), { ...everyCode, task: 'sort' });
  deepEqual(codePlaceOf('#/charge-codes?task=oops&lacks=X&feeItem=SYN-FEE-FREIGHT'), { ...everyCode, item: 'SYN-FEE-FREIGHT' });
  const place = { ...everyCode, item: unsorted, kind: 'freight', lacks: 'COST' as const };
  deepEqual(codePlaceOf(codePlaceHash('#/charge-codes?open=A&q=x', place)), place);
  equal(codeHash('BASE_FREIGHT'), '#/charge-codes?open=BASE_FREIGHT');
  equal(codePlaceOf(codesOfItemHash('SYN-FEE-FREIGHT')).item, 'SYN-FEE-FREIGHT');
  equal(codePlaceOf(codeTaskHash('sort')).task, 'sort');
});

test('登一个：代码的写法照计价的判据，登过的、重名的说清楚；写了参考库里的代码带出名称，人改过的不动', () => {
  equal(normalizeCode('peak season-fee'), 'PEAK_SEASON_FEE');
  equal(codeIssue('PEAK', rows), undefined);
  match(codeIssue('9PEAK', rows) ?? '', /以字母开头/);
  equal(codeIssue('BASE_FREIGHT', rows), 'BASE_FREIGHT 已经登过了，是「基础运费」');
  equal(nameIssue('旺季费', rows), undefined);
  equal(nameIssue(' ', rows), '写上名称');
  equal(nameIssue('费'.repeat(41), rows), '最多 40 个字');
  match(nameIssue('基础运费', rows) ?? '', /已经是 BASE_FREIGHT 的名称/);
  equal(nameIssue('基础运费', rows, 'BASE_FREIGHT'), undefined);
  equal(nameFor('BATTERY_SURCHARGE', { code: '', name: '' }), '带电附加费');
  equal(nameFor('BATTERY_SURCHARGE_X', { code: 'BATTERY_SURCHARGE', name: '带电附加费' }), '');
  equal(nameFor('BATTERY_SURCHARGE', { code: 'BATTERY', name: '电池费' }), '电池费');
});

test('归类：依据后登的在前；只有折扣的一项提醒，和它减的那笔在一起的不提', () => {
  deepEqual(itemChoices(parameters, (item) => (item === 'SYN-FEE-FREIGHT' ? '运费' : item)), [
    { value: 'SYN-FEE-FREIGHT', label: '运费' },
    { value: 'SYN-FEE-OTHER', label: 'SYN-FEE-OTHER' },
  ]);
  deepEqual(basesUsed(parameters), ['SYN-NEW', 'SYN-OLD']);
  const [discount] = chargeCodeLibrary.find(({ id }) => id === 'discount')?.entries ?? [];
  equal(discountAlone([discount.code], 'SYN-FEE-OTHER', rows), true);
  equal(discountAlone([discount.code, 'SYN_OWN'], 'SYN-FEE-OTHER', rows), false);
  equal(discountAlone([discount.code], 'SYN-FEE-FREIGHT', rows), false);
  equal(discountAlone(['SYN_OWN'], 'SYN-FEE-OTHER', rows), false);
  // 最高收费那一行也只会是减的，两样凑在一起还是负数。
  equal(discountAlone(['MAXIMUM_CHARGE'], 'SYN-FEE-OTHER', rows), true);
  equal(discountAlone([discount.code, 'MAXIMUM_CHARGE'], 'SYN-FEE-OTHER', rows), true);
  equal(discountAlone(['MAXIMUM_CHARGE'], 'SYN-FEE-FREIGHT', rows), false);
});

test('选科目：本来就是的不送，没动的一头不送，改选的带上原来是第几版', () => {
  deepEqual(
    accountChanges([of('BASE_FREIGHT'), of('SYN_OWN')], { INCOME: '600102', COST: '6401' }).map(({ code, side, account: to, seen }) => [code, side, to, seen]),
    [
      ['BASE_FREIGHT', 'INCOME', '600102', 3],
      ['SYN_OWN', 'INCOME', '600102', 0],
      ['SYN_OWN', 'COST', '6401', 0],
    ],
  );
  deepEqual(accountChanges([of('BASE_FREIGHT')], { INCOME: '', COST: '' }), []);
});

test('参考库：代码都合判据、互不重复，名称是中文、不超过 40 个字、互不重名；早先发布的原样在库里', () => {
  const lines = chargeCodeLibrary.flatMap(({ entries }) => entries);
  equal(new Set(lines.map(({ code }) => code)).size, lines.length);
  for (const { code, name, term, note } of lines) {
    equal(codeIssue(code, []), undefined, code);
    equal(nameIssue(name, lines.filter((each) => each.code !== code)), undefined, code);
    ok(!/[A-Za-z]/.test(name) && term && note, code);
  }
  const names = referenceChargeCodeNames();
  equal(names.BASE_FREIGHT, '基础运费');
  equal(names.REMOTE_AREA_EXTENDED_SURCHARGE, '偏远地区费（二档）');
  equal(names.RESIDENTIAL_DELIVERY_SURCHARGE, '住宅派送费');
  equal(names.MINIMUM_CHARGE, '最低收费');
  ok(!lines.some(({ code }) => code === 'MINIMUM_CHARGE' || code === 'RESIDENTIAL_DELIVERY_SURCHARGE'));
});

test('参考库照册标出登过的，照名称、代码、英文叫法搜；数照整类数', () => {
  const fuel = libraryOf([{ code: 'FUEL_SURCHARGE', name: '燃油费' }, { code: 'PEAK_SEASON_SURCHARGE' }]).find(({ id }) => id === 'fuel-and-season');
  equal(fuel?.held, 2);
  deepEqual(['FUEL_SURCHARGE', 'PEAK_SEASON_SURCHARGE', 'WAR_RISK_SURCHARGE'].map((code) => fuel?.lines.find((line) => line.code === code)?.registered), ['燃油费', 'PEAK_SEASON_SURCHARGE', undefined]);
  const [battery, ...rest] = libraryOf([], 'lithium');
  deepEqual(battery.lines.map(({ code }) => code), ['BATTERY_SURCHARGE']);
  equal(battery.total, 5);
  equal(rest.length, 0);
});
