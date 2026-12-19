import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import {
  allFeeItems,
  allGroups,
  basisSuggestions,
  batchSummary,
  builtInGroup,
  chargeCodeDraftProblems,
  chargeCodeGroupOptions,
  chargeCodeRefusalText,
  chargeCodeRows,
  chargeCodeShape,
  customGroup,
  feeItemChoices,
  filterChargeCodeRows,
  inUseText,
  libraryNameFill,
  librarySelectionDrafts,
  libraryView,
  mappingAnswerText,
  mappingBatchSummary,
  mappingDraftProblems,
  noChargeCodeFilter,
  normalizeChargeCode,
  standingCounts,
} from './charge-codes';
import type { SettlementParameterRow } from './parameters';
import { chargeCodeLibrary, referenceChargeCodeNames } from '../../vocabulary/charge-code-library';

// 本文件钉「账务 → 费用代码」一页：代码的登记表单与参考库勾选，以及每个代码的归类状态、筛选与成批归入的答复。合成数据，证据记 `S`。

test('登记表单：代码按领域的判据收，名称不能空、最多 40 个字；输入时规整成代码的写法', () => {
  equal(normalizeChargeCode('peak season-fee'), 'PEAK_SEASON_FEE');
  deepEqual(chargeCodeDraftProblems({ chargeCode: 'PEAK_SEASON_FEE', name: '旺季附加费' }), []);
  deepEqual(chargeCodeDraftProblems({ chargeCode: '9PEAK', name: ' ' }), ['代码只能是大写字母、数字和下划线，且以字母开头', '请填写名称']);
  deepEqual(chargeCodeDraftProblems({ chargeCode: 'PEAK', name: '费'.repeat(41) }), ['名称最多 40 个字']);
});

test('行业参考库：码都合领域的判据、互不重复，名称纯中文、不超过 40 个字、互不重名；早先发布的码与名称原样在库里', () => {
  const rows = chargeCodeLibrary.flatMap((group) => group.entries);
  equal(new Set(rows.map((row) => row.code)).size, rows.length);
  equal(new Set(rows.map((row) => row.name)).size, rows.length);
  for (const row of rows) {
    ok(chargeCodeShape.test(row.code), row.code);
    ok(row.name !== '' && [...row.name].length <= 40 && !/[A-Za-z]/.test(row.name), row.name);
    ok(row.term !== '' && row.note !== '', row.code);
  }
  const names = referenceChargeCodeNames();
  equal(names.BASE_FREIGHT, '基础运费');
  equal(names.REMOTE_AREA_EXTENDED_SURCHARGE, '偏远地区费（二档）');
  equal(names.RESIDENTIAL_DELIVERY_SURCHARGE, '住宅派送费');
  equal(names.MINIMUM_CHARGE, '最低收费');
  ok(!rows.some((row) => row.code === 'MINIMUM_CHARGE' || row.code === 'RESIDENTIAL_DELIVERY_SURCHARGE'));
});

test('参考库按目录标出已登记的，按码、名称、英文叫法筛；组的计数按整组算', () => {
  const catalogue = { loaded: true, entries: [{ chargeCode: 'FUEL_SURCHARGE', name: '燃油费' }, { chargeCode: 'PEAK_SEASON_SURCHARGE' }] };
  const fuel = libraryView(catalogue).find((group) => group.id === 'fuel-and-season');
  ok(fuel);
  equal(fuel.registeredCount, 2);
  equal(fuel.rows.find((row) => row.code === 'FUEL_SURCHARGE')?.registeredAs, '燃油费');
  equal(fuel.rows.find((row) => row.code === 'PEAK_SEASON_SURCHARGE')?.registeredAs, 'PEAK_SEASON_SURCHARGE');
  equal(fuel.rows.find((row) => row.code === 'WAR_RISK_SURCHARGE')?.registeredAs, undefined);
  const battery = libraryView(catalogue, 'lithium');
  deepEqual(battery.map((group) => group.rows.map((row) => row.code)), [['BATTERY_SURCHARGE']]);
  equal(battery[0].total, 5);
  deepEqual(libraryView(catalogue, '派送区域').flatMap((group) => group.rows.map((row) => row.code)), [
    'DELIVERY_AREA_SURCHARGE',
    'DELIVERY_AREA_EXTENDED_SURCHARGE',
  ]);
});

test('勾选成草稿按参考库的顺序，名称取改过的；登记表单打出参考码带出参考名称，人改过的名称不覆盖', () => {
  deepEqual(
    librarySelectionDrafts(new Map([['PEAK_SEASON_SURCHARGE', '旺季费'], ['BASE_FREIGHT', '基础运费']])),
    [{ chargeCode: 'BASE_FREIGHT', name: '基础运费' }, { chargeCode: 'PEAK_SEASON_SURCHARGE', name: '旺季费' }],
  );
  equal(libraryNameFill({ chargeCode: '', name: '' }, 'BATTERY_SURCHARGE'), '带电附加费');
  equal(libraryNameFill({ chargeCode: 'BATTERY_SURCHARGE', name: '带电附加费' }, 'BATTERY_SURCHARGE_X'), '');
  equal(libraryNameFill({ chargeCode: 'BATTERY', name: '电池费' }, 'BATTERY_SURCHARGE'), '电池费');
});

test('成批结果归成新登上的、没有变化的、没登上的', () => {
  const summary = batchSummary([
    { chargeCode: 'A', answer: { kind: 'outcome', status: 201, body: { outcome: 'REGISTERED' } } },
    { chargeCode: 'B', answer: { kind: 'outcome', status: 200, body: { outcome: 'ALREADY_REGISTERED' } } },
    { chargeCode: 'C', answer: { kind: 'outcome', status: 200, body: { outcome: 'NOT_ACCEPTED', field: 'name' } } },
    { chargeCode: 'D', answer: { kind: 'transport', message: 'offline' } },
  ]);
  deepEqual(summary.registered, ['A']);
  deepEqual(summary.unchanged, ['B']);
  deepEqual(summary.failed, [
    { chargeCode: 'C', reason: '没有登记：名称不能为空，最多 40 个字' },
    { chargeCode: 'D', reason: '连不上系统，没有登记' },
  ]);
});

test('未受理按服务端点名的那一格说', () => {
  equal(chargeCodeRefusalText({ outcome: 'REGISTERED', chargeCode: 'PEAK' }), '已登记');
  equal(chargeCodeRefusalText({ outcome: 'NOT_ACCEPTED', field: 'name' }), '没有登记：名称不能为空，最多 40 个字');
  equal(chargeCodeRefusalText({ outcome: 'NOT_ACCEPTED', field: 'chargeCode' }), '没有登记：代码只能是大写字母、数字和下划线，且以字母开头');
});

const parameterRows: SettlementParameterRow[] = [
  { register: 'fee-item', fields: { fee_item: 'SYN-FEE-FREIGHT', name: '运费', revision: '1' } },
  { register: 'fee-item', fields: { fee_item: 'SYN-FEE-OTHER', revision: '1' } },
  { register: 'fee-item-mapping', fields: { pricing_charge_code: 'BASE_FREIGHT', fee_item: 'SYN-FEE-FREIGHT', basis_ref: 'SYN-BASIS-OLD', registered_at: '2026-12-01T00:00:00Z' } },
  { register: 'fee-item-mapping', fields: { pricing_charge_code: 'MINIMUM_CHARGE', fee_item: 'SYN-FEE-FREIGHT', basis_ref: 'SYN-BASIS-NEW', registered_at: '2026-12-10T00:00:00Z' } },
  { register: 'charge-code-ledger-account', fields: { pricing_charge_code: 'BASE_FREIGHT', side: 'INCOME', ledger_account: '600101' } },
  { register: 'charge-code-ledger-account', fields: { pricing_charge_code: 'BASE_FREIGHT', side: 'COST', ledger_account: '640101' } },
  { register: 'charge-code-ledger-account', fields: { pricing_charge_code: 'FUEL_SURCHARGE', side: 'INCOME', ledger_account: '600102' } },
];

const catalogue = {
  loaded: true,
  entries: [
    { chargeCode: 'BASE_FREIGHT', name: '基础运费', priceCardsInUse: 2, warehousePlansInUse: 0 },
    { chargeCode: 'FUEL_SURCHARGE', name: '燃油附加费', priceCardsInUse: 1, warehousePlansInUse: 0 },
    { chargeCode: 'STORAGE_FEE', name: '仓储费', priceCardsInUse: 0, warehousePlansInUse: 1 },
    { chargeCode: 'WAR_RISK_SURCHARGE', name: '战争险附加费', priceCardsInUse: 0, warehousePlansInUse: 0 },
    { chargeCode: 'SYN_HANDLING', name: '自定义操作费', priceCardsInUse: 0, warehousePlansInUse: 0 },
    { chargeCode: 'MINIMUM_CHARGE', name: '最低收费', builtIn: true, priceCardsInUse: 1, warehousePlansInUse: 0 },
  ],
};

test('每个码一行：归入的费用项目随映射册；在用又没归类的排最前，其次未归类，已归类在后', () => {
  const rows = chargeCodeRows(catalogue, parameterRows);
  deepEqual(
    rows.map((row) => [row.chargeCode, row.standing]),
    [
      ['FUEL_SURCHARGE', 'stalling'],
      ['STORAGE_FEE', 'stalling'],
      ['SYN_HANDLING', 'unmapped'],
      ['WAR_RISK_SURCHARGE', 'unmapped'],
      ['BASE_FREIGHT', 'mapped'],
      ['MINIMUM_CHARGE', 'mapped'],
    ],
  );
  const base = rows.find((row) => row.chargeCode === 'BASE_FREIGHT');
  equal(base?.feeItem, 'SYN-FEE-FREIGHT');
  equal(base?.basisRef, 'SYN-BASIS-OLD');
  equal(base?.incomeAccount, '600101');
  equal(base?.costAccount, '640101');
  deepEqual(standingCounts(rows), { all: 6, stalling: 2, unmapped: 2, mapped: 2 });
  equal(inUseText({ priceCards: 2, warehousePlans: 1 }), '价卡 2、仓储方案 1');
  equal(inUseText({ priceCards: 0, warehousePlans: 0 }), '');
});

test('映射册读不回时不判归没归类：不拿空册把整页标成未归类', () => {
  const rows = chargeCodeRows(catalogue, [], false);
  ok(rows.every((row) => row.standing === 'mapped' && row.feeItem === undefined));
});

test('按状态、参考库分组与关键词筛；分组只列目录里有码的组，内置与自定义排最后', () => {
  const rows = chargeCodeRows(catalogue, parameterRows);
  deepEqual(filterChargeCodeRows(rows, { ...noChargeCodeFilter, standing: 'stalling' }).map((row) => row.chargeCode), ['FUEL_SURCHARGE', 'STORAGE_FEE']);
  deepEqual(filterChargeCodeRows(rows, { ...noChargeCodeFilter, group: customGroup }).map((row) => row.chargeCode), ['SYN_HANDLING']);
  deepEqual(filterChargeCodeRows(rows, { ...noChargeCodeFilter, group: builtInGroup }).map((row) => row.chargeCode), ['MINIMUM_CHARGE']);
  deepEqual(filterChargeCodeRows(rows, { ...noChargeCodeFilter, keyword: 'war risk' }).map((row) => row.chargeCode), ['WAR_RISK_SURCHARGE']);
  deepEqual(
    filterChargeCodeRows(rows, { ...noChargeCodeFilter, keyword: '运费' }, (code) => (code === 'SYN-FEE-FREIGHT' ? '运费（SYN-FEE-FREIGHT）' : code)).map((row) => row.chargeCode),
    ['BASE_FREIGHT', 'MINIMUM_CHARGE'],
  );
  equal(filterChargeCodeRows(rows, { keyword: '', group: allGroups, standing: 'all', feeItem: allFeeItems, ledger: 'all' }).length, 6);
  deepEqual(filterChargeCodeRows(rows, { ...noChargeCodeFilter, feeItem: 'SYN-FEE-FREIGHT' }).map((row) => row.chargeCode), ['BASE_FREIGHT', 'MINIMUM_CHARGE']);
  deepEqual(
    filterChargeCodeRows(rows, { ...noChargeCodeFilter, ledger: 'cost-missing', standing: 'stalling' }).map((row) => row.chargeCode),
    ['FUEL_SURCHARGE', 'STORAGE_FEE'],
  );
  deepEqual(filterChargeCodeRows(rows, { ...noChargeCodeFilter, ledger: 'income-missing', standing: 'stalling' }).map((row) => row.chargeCode), ['STORAGE_FEE']);
  deepEqual(
    chargeCodeGroupOptions(rows).map((option) => option.value),
    ['freight', 'fuel-and-season', 'warehouse', builtInGroup, customGroup],
  );
  equal(chargeCodeGroupOptions(rows)[0].label, '运费（1）');
});

test('归入：费用项目取结算的目录，依据只给用过的作候选、后登的在前；两格都要填', () => {
  deepEqual(feeItemChoices(parameterRows), [
    { value: 'SYN-FEE-FREIGHT', label: '运费（SYN-FEE-FREIGHT）' },
    { value: 'SYN-FEE-OTHER', label: 'SYN-FEE-OTHER（还没起名）' },
  ]);
  deepEqual(basisSuggestions(parameterRows), ['SYN-BASIS-NEW', 'SYN-BASIS-OLD']);
  deepEqual(mappingDraftProblems({ feeItem: '', basisRef: ' ' }), ['选一个费用项目', '填写依据，如财务制度或审批单的编号']);
  deepEqual(mappingDraftProblems({ feeItem: 'SYN-FEE-FREIGHT', basisRef: 'SYN-BASIS-NEW' }), []);
});

test('成批归入的结果：新归入的、本来就归在这一项的、没归入的；冲突说清归入登了不改', () => {
  const summary = mappingBatchSummary([
    { chargeCode: 'A', answer: { kind: 'outcome', status: 201, body: { outcome: 'REGISTERED' } } },
    { chargeCode: 'B', answer: { kind: 'outcome', status: 200, body: { outcome: 'ALREADY_REGISTERED' } } },
    { chargeCode: 'C', answer: { kind: 'outcome', status: 200, body: { outcome: 'CONFLICT' } } },
    { chargeCode: 'D', answer: { kind: 'outcome', status: 200, body: { outcome: 'TARGET_MISSING', cause: '费用项目 SYN-FEE-X 不在目录里' } } },
    { chargeCode: 'E', answer: { kind: 'notGranted' } },
  ]);
  deepEqual(summary.mapped, ['A']);
  deepEqual(summary.unchanged, ['B']);
  deepEqual(summary.failed, [
    { chargeCode: 'C', reason: '没有归入：这个代码已经归入了别的费用项目，归入登了不改' },
    { chargeCode: 'D', reason: '没有归入：费用项目 SYN-FEE-X 不在目录里' },
    { chargeCode: 'E', reason: '没有归入：没有登记册配置写授予' },
  ]);
  equal(mappingAnswerText({ kind: 'noAnswer', status: 504, code: 'NO_ANSWER_FORMED' }), '这次没处理完，归没归入还不确定；稍后刷新确认');
});
