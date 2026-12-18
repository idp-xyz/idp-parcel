import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { moduleInfoById } from '../../navigation';
import type { CountryRecord, CurrencyRecord, UnitRecord } from './api';
import {
  amountExample,
  countByCountryGroup,
  countByCurrencyScope,
  currencyUsageText,
  isWithdrawnCurrency,
  withdrawnOnText,
  countByMinorUnitScale,
  countByRegion,
  countByUnitCategory,
  countSummary,
  filterCountries,
  filterCurrencies,
  filterUnits,
  minorUnitScaleText,
  referenceViewState,
  regionLabel,
  shortUnitName,
  unitCategoryLabel,
  unitConversionText,
} from './rows';

function country(code: string, nameZh: string, nameEn: string, region: string, more: Partial<CountryRecord> = {}): CountryRecord {
  return { code, nameZh, nameEn, region, alpha3: `${code}X`, numeric: '000', postal: { used: false, required: false }, subdivisionCount: 0, groups: [], currencies: [], ...more };
}

const countries: CountryRecord[] = [
  country('CN', '中国', 'China', 'ASIA', { alpha3: 'CHN', numeric: '156', callingCode: '86' }),
  country('DE', '德国', 'Germany', 'EUROPE', { alpha3: 'DEU', numeric: '276', callingCode: '49', groups: ['EU'], currencies: ['EUR'] }),
  country('HK', '中国香港', 'Hong Kong', 'ASIA', { alpha3: 'HKG', numeric: '344', callingCode: '852' }),
  country('US', '美国', 'United States', 'NORTH_AMERICA', { alpha3: 'USA', numeric: '840', callingCode: '1' }),
];

const currencies: CurrencyRecord[] = [
  { code: 'BGN', nameZh: '保加利亚列弗', nameEn: 'Bulgarian Lev', symbol: 'лв', minorUnitScale: 2, numeric: '975', countries: [], withdrawnOn: '2026-01', replacedBy: 'EUR' },
  { code: 'CNY', nameZh: '人民币', nameEn: 'Chinese Yuan Renminbi', symbol: '¥', minorUnitScale: 2, numeric: '156', countries: ['CN'] },
  { code: 'EUR', nameZh: '欧元', nameEn: 'Euro', symbol: '€', minorUnitScale: 2, numeric: '978', countries: ['AT', 'BG', 'DE'] },
  { code: 'JPY', nameZh: '日元', nameEn: 'Japanese Yen', symbol: '¥', minorUnitScale: 0, numeric: '392', countries: ['JP'] },
  { code: 'KWD', nameZh: '科威特第纳尔', nameEn: 'Kuwaiti Dinar', symbol: 'KD', minorUnitScale: 3, numeric: '414', countries: ['KW'] },
  { code: 'PAB', nameZh: '巴拿马巴波亚', nameEn: 'Panamanian Balboa', symbol: 'B/.', minorUnitScale: 2, numeric: '590', countries: ['PA'] },
  { code: 'SVC', nameZh: '萨尔瓦多科朗', nameEn: 'Salvadoran Colón', symbol: '₡', minorUnitScale: 2, numeric: '222', countries: [] },
  { code: 'USD', nameZh: '美元', nameEn: 'United States Dollar', symbol: '$', minorUnitScale: 2, numeric: '840', countries: ['PA', 'US'] },
];

const units: UnitRecord[] = [
  { code: 'KG', nameZh: '千克', nameEn: 'Kilogram', symbol: 'kg', commonCode: 'KGM', category: 'WEIGHT', baseUnit: 'KG', factorToBase: '1' },
  { code: 'LB', nameZh: '磅', nameEn: 'Pound', symbol: 'lb', commonCode: 'LBR', category: 'WEIGHT', baseUnit: 'KG', factorToBase: '0.45359237' },
  { code: 'M3', nameZh: '立方米', nameEn: 'Cubic metre', symbol: 'm³', commonCode: 'MTQ', category: 'VOLUME', baseUnit: 'M3', factorToBase: '1' },
  { code: 'CBM', nameZh: '立方米（CBM 写法）', nameEn: 'Cubic metre', symbol: 'm³', commonCode: 'MTQ', category: 'VOLUME', baseUnit: 'M3', factorToBase: '1' },
  { code: 'PCS', nameZh: '件', nameEn: 'Piece', symbol: 'pcs', commonCode: 'H87', category: 'COUNT', baseUnit: 'PCS', factorToBase: '1' },
  { code: 'DZ', nameZh: '打', nameEn: 'Dozen', symbol: 'doz', commonCode: 'DZN', category: 'COUNT', baseUnit: 'PCS', factorToBase: '12' },
];

test('大洲与单位类别经词典译成中文，集外取值原样显示', () => {
  equal(regionLabel('NORTH_AMERICA'), '北美洲');
  equal(regionLabel('ASIA'), '亚洲');
  equal(unitCategoryLabel('WEIGHT'), '重量');
  equal(unitCategoryLabel('COUNT'), '件数');
  equal(regionLabel('ATLANTIS'), 'ATLANTIS');
});

test('国家检索按码或中英文名称、不分大小写，大洲筛选与检索叠加', () => {
  deepEqual(filterCountries(countries, { search: '', region: 'ALL' }).map((row) => row.code), ['CN', 'DE', 'HK', 'US']);
  deepEqual(filterCountries(countries, { search: 'cn', region: 'ALL' }).map((row) => row.code), ['CN']);
  deepEqual(filterCountries(countries, { search: '中国', region: 'ALL' }).map((row) => row.code), ['CN', 'HK']);
  deepEqual(filterCountries(countries, { search: 'united', region: 'ALL' }).map((row) => row.code), ['US']);
  deepEqual(filterCountries(countries, { search: '欧洲', region: 'ALL' }).map((row) => row.code), ['DE']);
  deepEqual(filterCountries(countries, { search: '中国', region: 'EUROPE' }).map((row) => row.code), []);
  deepEqual(filterCountries(countries, { search: '  ', region: 'ASIA' }).map((row) => row.code), ['CN', 'HK']);
});

test('大洲计数按固定次序、只列真出现过的，集外的新取值排在已知之后', () => {
  deepEqual(countByRegion(countries), [
    { value: 'ASIA', label: '亚洲', count: 2 },
    { value: 'EUROPE', label: '欧洲', count: 1 },
    { value: 'NORTH_AMERICA', label: '北美洲', count: 1 },
  ]);
  const withNew = [...countries, country('ZZ', '新地', 'New', 'MARS')];
  const regions = countByRegion(withNew);
  equal(regions[regions.length - 1].value, 'MARS');
});

test('币种检索含符号；小数位筛选与人话', () => {
  deepEqual(filterCurrencies(currencies, { search: '日元', scale: 'ALL' }).map((row) => row.code), ['JPY']);
  deepEqual(filterCurrencies(currencies, { search: '¥', scale: 'ALL' }).map((row) => row.code), ['CNY', 'JPY']);
  deepEqual(filterCurrencies(currencies, { search: '', scale: '0' }).map((row) => row.code), ['JPY']);
  deepEqual(filterCurrencies(currencies, { search: 'dollar', scale: '2' }).map((row) => row.code), ['USD']);
  equal(minorUnitScaleText(0), '无小数');
  equal(minorUnitScaleText(2), '2 位小数');
  equal(minorUnitScaleText(3), '3 位小数');
  deepEqual(
    countByMinorUnitScale(currencies).map((entry) => [entry.label, entry.count]),
    [['无小数', 1], ['2 位小数', 6], ['3 位小数', 1]],
  );
});

const countryNames: Record<string, string> = { AT: '奥地利', BG: '保加利亚', CN: '中国', DE: '德国', JP: '日本', KW: '科威特', PA: '巴拿马', US: '美国' };
const countryName = (code: string) => countryNames[code] ?? code;
const currencyName = (code: string) => currencies.find((row) => row.code === code)?.nameZh ?? code;

test('币种按数字码、使用它的国家找得到；国家名要给了译名才认', () => {
  deepEqual(filterCurrencies(currencies, { search: '156', scale: 'ALL' }).map((row) => row.code), ['CNY']);
  deepEqual(filterCurrencies(currencies, { search: 'DE', scale: 'ALL' }).map((row) => row.code), ['EUR']);
  deepEqual(filterCurrencies(currencies, { search: '巴拿马', scale: 'ALL', countryName }).map((row) => row.code), ['PAB', 'USD']);
  deepEqual(filterCurrencies(currencies, { search: '德国', scale: 'ALL', countryName }).map((row) => row.code), ['EUR']);
  deepEqual(filterCurrencies(currencies, { search: '德国', scale: 'ALL' }).map((row) => row.code), []);
});

test('「谁在用」这一维：启用的国家在用的、已撤销的；一行都没有的那一格不列', () => {
  deepEqual(
    filterCurrencies(currencies, { search: '', scale: 'ALL', scope: 'ENABLED_COUNTRIES', enabledCountries: ['CN', 'PA'] }).map((row) => row.code),
    ['CNY', 'PAB', 'USD'],
  );
  // 保加利亚启用着：它现在用欧元，已撤销的列弗不跟着出来。
  deepEqual(
    filterCurrencies(currencies, { search: '', scale: 'ALL', scope: 'ENABLED_COUNTRIES', enabledCountries: ['BG'] }).map((row) => row.code),
    ['EUR'],
  );
  deepEqual(filterCurrencies(currencies, { search: '', scale: 'ALL', scope: 'WITHDRAWN' }).map((row) => row.code), ['BGN']);
  deepEqual(
    countByCurrencyScope(currencies, ['CN']).map((entry) => [entry.value, entry.label, entry.count]),
    [['ENABLED_COUNTRIES', '启用的国家在用', 1], ['WITHDRAWN', '已撤销', 1]],
  );
  deepEqual(countByCurrencyScope(currencies.filter((row) => !isWithdrawnCurrency(row)), []), []);
});

test('使用地区一格：一两个写名字，多了报个数，已撤销的写接替它的，没有的留空', () => {
  const text = (code: string) => currencyUsageText(currencies.find((row) => row.code === code)!, countryName, currencyName);
  equal(text('CNY'), '中国');
  equal(text('USD'), '巴拿马、美国');
  equal(text('EUR'), '3 个国家和地区');
  equal(text('BGN'), '已由欧元接替');
  equal(text('SVC'), '');
  equal(withdrawnOnText('2026-01'), '2026 年 1 月');
  equal(withdrawnOnText('不是月份'), '不是月份');
});

test('金额示例按小数位写', () => {
  const example = (code: string) => amountExample(currencies.find((row) => row.code === code)!);
  equal(example('CNY'), '12,345.67 CNY');
  equal(example('JPY'), '12,345 JPY');
  equal(example('KWD'), '12,345.678 KWD');
});

test('国家和地区按法定货币的码找得到', () => {
  deepEqual(filterCountries(countries, { search: 'EUR', region: 'ALL' }).map((row) => row.code), ['DE']);
});

test('单位检索与类别筛选；类别计数按重量、长度、体积、件数的次序', () => {
  deepEqual(filterUnits(units, { search: '磅', category: 'ALL' }).map((row) => row.code), ['LB']);
  deepEqual(filterUnits(units, { search: '体积', category: 'ALL' }).map((row) => row.code), ['M3', 'CBM']);
  deepEqual(filterUnits(units, { search: 'pcs', category: 'COUNT' }).map((row) => row.code), ['PCS']);
  deepEqual(filterUnits(units, { search: '', category: 'WEIGHT' }).map((row) => row.code), ['KG', 'LB']);
  // 英文名、符号与国际代码也认：承运商单据上写的是 lb、Pound，报关报文上是 LBR。
  deepEqual(filterUnits(units, { search: 'pound', category: 'ALL' }).map((row) => row.code), ['LB']);
  deepEqual(filterUnits(units, { search: 'm³', category: 'ALL' }).map((row) => row.code), ['M3', 'CBM']);
  deepEqual(filterUnits(units, { search: 'LBR', category: 'ALL' }).map((row) => row.code), ['LB']);
  deepEqual(
    countByUnitCategory(units).map((entry) => [entry.label, entry.count]),
    [['重量', 2], ['体积', 2], ['件数', 2]],
  );
});

test('换算一格说人话：基准单位、同值别名、“1 磅 = 0.45359237 千克”，系数原样不取整', () => {
  const text = (code: string) => unitConversionText(units.find((row) => row.code === code) as UnitRecord, units);
  equal(text('KG'), '基准单位');
  equal(text('LB'), '1 磅 = 0.45359237 千克');
  equal(text('CBM'), '与立方米同值');
  equal(text('DZ'), '1 打 = 12 件');
  // 基准单位不在传入的表里（读口只给了一部分）时退回它的码，不抛。
  equal(unitConversionText(units[1], [units[1]]), '1 磅 = 0.45359237 KG');
  equal(shortUnitName('立方米（CBM 写法）'), '立方米');
  equal(shortUnitName('双（对）'), '双');
});

test('计数句：没筛只报总数，筛过报显示 / 共', () => {
  equal(countSummary(249, 249, '个国家和地区'), '共 249 个国家和地区');
  equal(countSummary(249, 3, '个国家和地区'), '显示 3 / 共 249 个国家和地区');
});

test('页面态：空目录不是“还没登记”，未配置与未授予各自一格', () => {
  const module = moduleInfoById['reference-data'];
  const empty = referenceViewState(
    { kind: 'outcome', status: 200, body: { outcome: 'COUNTRIES_LISTED', countries: [] } },
    0,
    () => undefined,
    module,
    'GET /reference-data/countries',
    '国家和地区',
  );
  equal(empty.kind, 'empty');
  const ready = referenceViewState(
    { kind: 'outcome', status: 200, body: { outcome: 'COUNTRIES_LISTED', countries } },
    countries.length,
    () => undefined,
    module,
    'GET /reference-data/countries',
    '国家和地区',
  );
  equal(ready.kind, 'ready');
  equal(
    referenceViewState({ kind: 'unconfigured' } as never, 0, () => undefined, module, 'GET /reference-data/countries', '国家和地区').kind,
    'unconfigured',
  );
  equal(
    referenceViewState({ kind: 'notGranted' } as never, 0, () => undefined, module, 'GET /reference-data/countries', '国家和地区').kind,
    'notGranted',
  );
  equal(referenceViewState(null, 0, () => undefined, module, 'GET /reference-data/countries', '国家和地区').kind, 'loading');
});

// Covers: 国家组这一维与大洲、检索叠着筛；三位码、数字码与电话区号也搜得到；一个成员都不在这批行里的组不列。
test('国家按国家组筛，按另几种码也搜得到', () => {
  deepEqual(filterCountries(countries, { search: '', region: 'ALL', group: 'EU' }).map((row) => row.code), ['DE']);
  deepEqual(filterCountries(countries, { search: '', region: 'ASIA', group: 'EU' }), []);
  deepEqual(filterCountries(countries, { search: '', region: 'ALL', group: 'ALL' }).length, 4);
  deepEqual(filterCountries(countries, { search: 'chn', region: 'ALL' }).map((row) => row.code), ['CN']);
  deepEqual(filterCountries(countries, { search: '840', region: 'ALL' }).map((row) => row.code), ['US']);
  deepEqual(filterCountries(countries, { search: '+852', region: 'ALL' }).map((row) => row.code), ['HK']);
  deepEqual(
    countByCountryGroup(countries, [
      { code: 'EU', nameZh: '欧盟成员国' },
      { code: 'NONE', nameZh: '没有成员在这批行里' },
    ]),
    [{ value: 'EU', label: '欧盟成员国', count: 1 }],
  );
});

test('国家代码精确优先，展开才搜三位码中的片段，筛选仍生效', () => {
  const list = [country('GS', '南乔治亚', 'South Georgia', 'SOUTH_AMERICA', { alpha3: 'SGS' }), country('SG', '新加坡', 'Singapore', 'ASIA', { alpha3: 'SGP', callingCode: '65' })];
  const match = (search: string, more = false, region = 'ALL') => filterCountries(list, { search, region, more }).map(r => r.code);
  deepEqual(match(' sg '), ['SG']);
  deepEqual(match('sg', true), ['SG','GS']);
  deepEqual(match('sg', false, 'SOUTH_AMERICA'), []);
  deepEqual(match('SGP'), ['SG']);
});
