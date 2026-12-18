// 基础数据页的行模型、检索与分组纯逻辑（ADR-0335 决定七）。node:test 钉着；页面只负责摆。
//
// 三本目录都整表取回、在前端检索与分组：目录是产品内置的几百行常量，不分页、不分租户，读口的 ?q= / ?region= / ?category=
// 留给表单候选之类的后续消费者。页面优先展示精确匹配，空检索不筛。

import type { ModuleInfo } from '../../navigation';
import type { TemplateViewState } from '../../templates/state-slot';
import { catalogueViewState } from '../catalogue-view';
import type { ApiResult } from '../catalogue-api';
import { unitFamily } from './unit-options';
import { matchesSearch } from '../party/list-order';
import { labelFor } from '../../vocabulary/status';
import type { CountryRecord, CurrencyRecord, UnitRecord } from './api';

const REGION_SCOPE = 'refdata-region';
const UNIT_CATEGORY_SCOPE = 'refdata-unit-category';

/** 大洲码经词典译；集外取值原样显示。 */
export function regionLabel(code: string): string {
  return labelFor(code, REGION_SCOPE);
}

/** 单位类别码经词典译；集外取值原样显示。 */
export function unitCategoryLabel(code: string): string {
  return labelFor(code, UNIT_CATEGORY_SCOPE);
}

/** 筛选胶囊的一格：值、显示词、计数。 */
export interface FilterCount {
  value: string;
  label: string;
  count: number;
}

// 胶囊次序是阅读便利，不含语义；集外的新取值排在已知之后，不丢。镜像后端的封闭词（refdata 包的 Region 与 UnitCategory）。
const regionOrder = ['ASIA', 'EUROPE', 'AFRICA', 'NORTH_AMERICA', 'SOUTH_AMERICA', 'OCEANIA', 'ANTARCTICA'];
const unitCategoryOrder = ['WEIGHT', 'LENGTH', 'VOLUME', 'COUNT'];

function countBy<Row>(
  rows: readonly Row[],
  valueOf: (row: Row) => string,
  labelOf: (value: string) => string,
  order: readonly string[],
): FilterCount[] {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(valueOf(row), (counts.get(valueOf(row)) ?? 0) + 1);
  const rank = (value: string) => {
    const index = order.indexOf(value);
    return index < 0 ? order.length : index;
  };
  return [...counts.entries()]
    .sort(([left], [right]) => rank(left) - rank(right) || (left < right ? -1 : left > right ? 1 : 0))
    .map(([value, count]) => ({ value, label: labelOf(value), count }));
}

export function countByRegion(rows: readonly CountryRecord[]): FilterCount[] {
  return countBy(rows, (row) => row.region, regionLabel, regionOrder);
}

export function countByUnitCategory(rows: readonly UnitRecord[]): FilterCount[] {
  return countBy(rows, (row) => row.category, unitCategoryLabel, unitCategoryOrder);
}

/** 小数位的人话：0 位是“无小数”（日元、韩元这一类），其余“N 位小数”。 */
export function minorUnitScaleText(scale: number): string {
  return scale === 0 ? '无小数' : `${scale} 位小数`;
}

export function countByMinorUnitScale(rows: readonly CurrencyRecord[]): FilterCount[] {
  return countBy(rows, (row) => String(row.minorUnitScale), (value) => minorUnitScaleText(Number(value)), ['0', '2', '3']);
}

/**
 * group 是国家组的码，'ALL' 或不给即不筛。检索除了码与名称，还认三位码、数字码与电话区号（带不带「+」都行）：
 * 报关单与承运商回执上写的常是这几样。也认当地法定货币的码：搜「EUR」列出用欧元的国家和地区。
 */
export function filterCountries(rows: readonly CountryRecord[], filter: { search: string; region: string; group?: string; more?: boolean }): CountryRecord[] {
  const group = filter.group ?? 'ALL';
  const q = filter.search.trim().toUpperCase();
  const isCode = (row: CountryRecord) => !!q && (row.code === q || row.alpha3 === q);
  // 在完整目录判断是否命中代码，避免筛掉精确结果后，用子串命中别的国家。
  const exactOnly = !filter.more && rows.some(isCode);
  const rank = (row: CountryRecord) => {
    if (isCode(row)) return 0;
    if (row.nameZh === q || row.nameEn.toUpperCase() === q) return 1;
    if (row.numeric === q || row.callingCode === q || '+' + row.callingCode === q || row.currencies.includes(q)) return 2;
    return 3;
  };
  const matched = rows.filter((row) =>
    (filter.region === 'ALL' || row.region === filter.region) &&
    (group === 'ALL' || row.groups.includes(group)) &&
    (exactOnly ? isCode(row) : matchesSearch(q, [
      row.code, row.nameZh, row.nameEn, regionLabel(row.region), row.alpha3, row.numeric,
      ...(row.callingCode ? [row.callingCode, '+' + row.callingCode] : []), ...row.currencies,
    ])),
  );
  return q ? matched.sort((a, b) => rank(a) - rank(b)) : matched;
}

/** 各国家组在这批行里各有几个；一个都没有的组不列。次序照 groups 给的。 */
export function countByCountryGroup(rows: readonly CountryRecord[], groups: readonly { code: string; nameZh: string }[]): FilterCount[] {
  return groups
    .map((group) => ({ value: group.code, label: group.nameZh, count: rows.filter((row) => row.groups.includes(group.code)).length }))
    .filter((entry) => entry.count > 0);
}

/** 币种在「谁在用」这一维的筛：不筛、本公司启用的国家和地区在用的、ISO 已撤销的。 */
export type CurrencyScope = 'ALL' | 'ENABLED_COUNTRIES' | 'WITHDRAWN';

export interface CurrencyFilter {
  more?: boolean;
  search: string;
  scale: string;
  scope?: CurrencyScope;
  /** 本公司启用着的国家 / 地区码；scope 是 ENABLED_COUNTRIES 时用。 */
  enabledCountries?: readonly string[];
  /** 国家 / 地区码 → 中文名，让人能按国家名找币种；没给时只认码。 */
  countryName?: (code: string) => string;
}

export function isWithdrawnCurrency(row: CurrencyRecord): boolean {
  return Boolean(row.withdrawnOn);
}

/** 本公司启用的国家和地区里，有一个拿它当法定货币。已撤销的币种没有使用地区，自然不在内。 */
export function usedByEnabledCountries(row: CurrencyRecord, enabledCountries: readonly string[]): boolean {
  return row.countries.some((country) => enabledCountries.includes(country));
}

/**
 * 检索除了码、名称与符号，还认数字码与使用它的国家 / 地区（码与中文名）：人想找的常是「泰国用的钱」，不是 THB 这三个字母。
 */
export function currencyAlias(code: string) {
  return code === 'RMB' ? 'CNY' : code;
}

export function filterCurrencies(rows: readonly CurrencyRecord[], filter: CurrencyFilter): CurrencyRecord[] {
  const { scope = 'ALL', countryName, enabledCountries = [] } = filter;
  const q = filter.search.trim().toUpperCase();
  const country = q === 'UK' ? 'GB' : q;
  // 先在整本目录上确定查询意图。筛掉精确结果不能让一条子串匹配自动顶替它。
  const ranked = rows.map((row) => {
    const countries = countryName ? row.countries.map(countryName) : [];
    let rank = 6;
    if (!q || row.code === currencyAlias(q) || row.numeric === q) rank = 0;
    else if (row.countries.includes(country) || countries.includes(q)) rank = 1;
    else if (row.nameZh === q || row.nameEn.toUpperCase() === q) rank = 2;
    else if (row.symbol.toUpperCase() === q) rank = 3;
    else if (matchesSearch(q, [row.code, row.nameZh, row.nameEn, row.symbol, row.numeric, ...row.countries, ...countries])) rank = 4;
    return {row,rank};
  });
  const best = Math.min(4,...ranked.map(({rank})=>rank));
  return ranked.filter(({row,rank}) => rank <= (filter.more ? 4 : best) &&
    (filter.scale === 'ALL' || String(row.minorUnitScale) === filter.scale) &&
    (scope === 'ALL' || (scope === 'WITHDRAWN' ? isWithdrawnCurrency(row) : usedByEnabledCountries(row,enabledCountries))))
    .sort((a,b) => a.rank-b.rank).map(({row})=>row);
}

/** 「谁在用」这一维的两格与各自的行数；一行都没有的那一格不列。 */
export function countByCurrencyScope(rows: readonly CurrencyRecord[], enabledCountries: readonly string[]): FilterCount[] {
  return [
    { value: 'ENABLED_COUNTRIES', label: '启用的国家在用', count: rows.filter((row) => usedByEnabledCountries(row, enabledCountries)).length },
    { value: 'WITHDRAWN', label: '已撤销', count: rows.filter(isWithdrawnCurrency).length },
  ].filter((entry) => entry.count > 0);
}

/**
 * 列表上「使用地区」一格：一两个就写名字，多了只报个数（欧元三十多个，全写出来这一行就没法读），详情里再列全。
 * 已撤销的写它被谁接替；现行而没有使用地区的（当地已改用别的钱、ISO 仍登着）留空。
 */
export function currencyUsageText(row: CurrencyRecord, countryName: (code: string) => string, currencyName: (code: string) => string): string {
  if (isWithdrawnCurrency(row)) return row.replacedBy ? `已由${currencyName(row.replacedBy)}接替` : '已撤销';
  if (row.countries.length === 0) return '';
  if (row.countries.length <= 2) return row.countries.map(countryName).join('、');
  return `${row.countries.length} 个国家和地区`;
}

/** 撤销月份的人话：「2026-01」写成「2026 年 1 月」；认不出的原样。 */
export function withdrawnOnText(month: string): string {
  const parts = /^(\d{4})-(\d{2})$/.exec(month);
  return parts ? `${parts[1]} 年 ${Number(parts[2])} 月` : month;
}

/** 金额在屏上怎么写的示例：按这个币种的小数位，带千分位。 */
export function amountExample(row: CurrencyRecord): string {
  const whole = '12,345';
  const fraction = '678'.slice(0, row.minorUnitScale);
  return `${fraction === '' ? whole : `${whole}.${fraction}`} ${row.code}`;
}

const unitAliases = new Map([
  ['公斤', 'KG'],
  ['千公克', 'KG'],
  ['公克', 'G'],
  ['kgs', 'KG'],
  ['lbs', 'LB'],
  ['pounds', 'LB'],
  ['英磅', 'LB'],
  ['公分', 'CM'],
  ['inches', 'IN'],
  ['feet', 'FT'],
  ['meter', 'M'],
  ['centimeter', 'CM'],
  ['millimeter', 'MM'],
  ['立方', 'M3'],
  ['方', 'M3'],
  ['m^3', 'M3'],
  ['cm^3', 'CM3'],
  ['ft^3', 'FT3'],
  ['in^3', 'IN3'],
  ['liter', 'L'],
  ['milliliter', 'ML'],
  ['pieces', 'PCS'],
]);

export function filterUnits(rows: readonly UnitRecord[], filter: { search: string; category: string; more?: boolean }): UnitRecord[] {
  const term = filter.search.trim().toLowerCase();
  const inScope = (row: UnitRecord) => filter.category === 'ALL' || row.category === filter.category;
  if (!term) return rows.filter(inScope);
  const code = rows.find((row) => row.code.toLowerCase() === term);
  const alias = unitAliases.get(term);
  const exact = code
    ? [code]
    : rows.filter(
        (row) =>
          (alias && unitFamily(row.code) === alias) ||
          [row.symbol, row.commonCode, row.nameZh, row.nameEn, unitCategoryLabel(row.category)].some(
            (value) => value.toLowerCase() === term,
          ),
      );
  // 在全目录识别代码后再筛类别，以免查米时因当前选中体积而误中毫升。
  const hits = exact.filter(inScope);
  if (exact.length && !filter.more) return hits;
  const families = new Set(exact.map((row) => unitFamily(row.code)));
  const others = rows.filter(
    (row) =>
      inScope(row) &&
      !exact.includes(row) &&
      (families.has(unitFamily(row.code)) ||
        matchesSearch(term, [row.code, row.nameZh, row.nameEn, row.symbol, row.commonCode, unitCategoryLabel(row.category)])),
  );
  return [...hits, ...others];
}

/** 去掉名称里的括注：“立方米（CBM 写法）”在句子里读作“立方米”。 */
export function shortUnitName(nameZh: string): string {
  return nameZh.replace(/（[^）]*）/g, '').trim();
}

/**
 * 换算一格的人话：基准单位写“基准单位”；与基准同值的别名写“与立方米同值”；其余“1 磅 = 0.45359237 千克”。
 * 系数是精确十进制文本，原样接进句子，不经浮点、不取整。基准单位不在传入的表里时退回它的码。
 */
export function unitConversionText(unit: UnitRecord, all: readonly UnitRecord[]): string {
  if (unit.code === unit.baseUnit) return '基准单位';
  const base = all.find((row) => row.code === unit.baseUnit);
  const baseName = base === undefined ? unit.baseUnit : shortUnitName(base.nameZh);
  if (unit.factorToBase === '1') return `与${baseName}同值`;
  return `1 ${shortUnitName(unit.nameZh)} = ${unit.factorToBase} ${baseName}`;
}

/** 工具条右侧的计数句：没筛时只报总数，筛过了报“显示 N / 共 M”。 */
export function countSummary(total: number, shown: number, noun: string): string {
  return shown === total ? `共 ${total} ${noun}` : `显示 ${shown} / 共 ${total} ${noun}`;
}

export function noMatchNote(noun: string): string {
  return `没有匹配的${noun}。换个关键词，或清除筛选。`;
}

/** 三本目录共用的页面态：目录是内置常量，空表只可能是读口出了毛病，如实说，不虚构。 */
export function referenceViewState<Body>(
  answer: ApiResult<Body> | null,
  rowCount: number,
  retry: () => void,
  module: ModuleInfo,
  endpoint: string,
  noun: string,
): TemplateViewState {
  return catalogueViewState(answer, rowCount, retry, {
    module,
    endpoint,
    emptyTitle: `${noun}目录是空的`,
    emptyDescription: `${noun}目录随产品发布，不该为空；这不是“还没登记”，请联系产品支持。`,
  });
}
