import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import {
  batchSummary,
  chargeCodeDraftProblems,
  chargeCodeRefusalText,
  chargeCodeShape,
  libraryNameFill,
  librarySelectionDrafts,
  libraryView,
  normalizeChargeCode,
} from './charge-codes';
import { chargeCodeLibrary, referenceChargeCodeNames } from '../../vocabulary/charge-code-library';
import { uncataloguedChargeCodesText } from './price-card-import';

// 本文件钉「费用代码」签的登记表单与导入检查里点名缺码的那一句。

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

test('导入检查答「代码不在目录里」时点名是哪几个码', () => {
  equal(
    uncataloguedChargeCodesText({ outcome: 'CHARGE_CODE_NOT_CATALOGUED', uncataloguedChargeCodes: ['PEAK', 'SYN_HANDLING'] }),
    '目录里没有的代码：PEAK、SYN_HANDLING',
  );
  equal(uncataloguedChargeCodesText({ outcome: 'VALIDATED' }), null);
});
