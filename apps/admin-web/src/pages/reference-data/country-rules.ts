// 国家 / 地区作业属性的人话与核对：邮编合不合当地格式、省州是不是当地通行的写法、电话区号怎么显示。
//
// 这些都是提醒，不是拦截：数据随产品发布、取自公开数据集，会滞后于各国邮政的改制，一条过时的格式不该把正确的地址挡在
// 门外。所以这里只答「像不像」，由用它的表单决定怎么说；没有规则、规则读不出时一律当作合乎。

import { labelFor } from '../../vocabulary/status';
import type { CountryRecord, PostalRuleRecord, SubdivisionRecord } from './api';

const SUBDIVISION_KIND_SCOPE = 'refdata-subdivision-kind';

/** 省州这一级在当地的叫法；目录没收这个国家 / 地区的省州时就叫「省州」。 */
export function subdivisionKindLabel(kind: string | undefined): string {
  return kind ? labelFor(kind, SUBDIVISION_KIND_SCOPE) : '省州';
}

/** 电话区号的显示写法。 */
export function callingCodeText(code: string | undefined): string {
  return code ? `+${code}` : '';
}

/** 邮编规则的人话。 */
export function postalRuleText(postal: PostalRuleRecord): string {
  if (!postal.used) return '当地地址不写邮编';
  const need = postal.required ? '必填' : '有邮编，地址上常不写';
  const examples = (postal.examples ?? []).slice(0, 3).join('、');
  return examples === '' ? need : `${need}，例如 ${examples}`;
}

export type PostalCodeCheck =
  /** 合乎当地格式，或者无从核对。 */
  | { kind: 'fits' }
  /** 当地的地址必带邮编，这里空着。 */
  | { kind: 'missing' }
  /** 当地的地址不写邮编，这里却填了。 */
  | { kind: 'unexpected' }
  /** 填了，但不像当地的邮编。 */
  | { kind: 'malformed'; examples: readonly string[] };

const fits: PostalCodeCheck = { kind: 'fits' };

/** 一个邮编像不像这个国家 / 地区的：先去首尾空白、转大写，再整段比。规则缺席（国家没选、目录没读到）当作合乎。 */
export function checkPostalCode(postal: PostalRuleRecord | undefined, value: string): PostalCodeCheck {
  if (!postal) return fits;
  const code = value.trim().toUpperCase();
  if (code === '') return postal.used && postal.required ? { kind: 'missing' } : fits;
  if (!postal.used) return { kind: 'unexpected' };
  if (!postal.pattern) return fits;
  let whole: RegExp;
  try {
    whole = new RegExp(`^(?:${postal.pattern})$`);
  } catch {
    return fits;
  }
  return whole.test(code) ? fits : { kind: 'malformed', examples: postal.examples ?? [] };
}

/** 核对结果的一句提醒；合乎时是 null。countryName 是这个国家 / 地区的中文名。 */
export function postalCodeHint(check: PostalCodeCheck, countryName: string): string | null {
  switch (check.kind) {
    case 'fits':
      return null;
    case 'missing':
      return `${countryName}的地址要带邮编。`;
    case 'unexpected':
      return `${countryName}的地址通常不写邮编，请确认这一格。`;
    case 'malformed': {
      const examples = check.examples.slice(0, 2).join('、');
      return examples === '' ? `不像${countryName}的邮编。` : `不像${countryName}的邮编，当地写作 ${examples} 这样。`;
    }
  }
}

const folded = (value: string) => value.trim().toLowerCase();

/**
 * 按人会写的几种样子找一个省州：地址上的写法、名称、拉丁写法、ISO 码（带不带国家前缀都认），不分大小写。
 * 找不到答 undefined。
 */
export function findSubdivision(rows: readonly SubdivisionRecord[], value: string): SubdivisionRecord | undefined {
  const needle = folded(value);
  if (needle === '') return undefined;
  return rows.find((row) =>
    [row.key, row.name, row.latinName, row.isoCode, row.isoCode?.split('-')[1]].some((form) => form !== undefined && folded(form) === needle),
  );
}

/** 候选里一行的写法：地址上的写法在前，名称不同就跟在后面（「CA　California」「广东省　Guangdong Sheng」）。 */
export function subdivisionOptionLabel(row: SubdivisionRecord): string {
  const second = row.name !== row.key ? row.name : row.latinName;
  return second ? `${row.key}　${second}` : row.key;
}

/**
 * 省州这一格的提醒；没什么可说时是 null。目录没收这个国家 / 地区的省州（rows 为空）时不核。
 * 认得出但写法不是面单上通行的那一个，提醒换成通行写法；认不出就说不在目录里。
 */
export function subdivisionHint(rows: readonly SubdivisionRecord[], value: string, kindLabel: string): string | null {
  if (rows.length === 0 || value.trim() === '') return null;
  const found = findSubdivision(rows, value);
  if (!found) return `当地的${kindLabel}目录里没有这一个，请确认写法。`;
  return found.key === value.trim() ? null : `面单上通常写作「${found.key}」。`;
}

export interface AddressEntry {
  /** 表单上那一格原样的国家 / 地区码；大小写与首尾空白不论。 */
  countryCode: string;
  postalCode: string;
  region: string;
}

export interface AddressReminders {
  /** 认出来的国家 / 地区的中文名，摆在码那一格下面让人核对。 */
  countryName?: string;
  /** 码填了但目录里没有。目录还没读回时不说这句：读不到不等于没有。 */
  country: string | null;
  /** 省州那一格在当地的叫法；没有就用表单自己的「省或州」。 */
  regionWord?: string;
  postal: string | null;
  region: string | null;
  /** 电话那一格的占位写法：当地的国际区号。 */
  phonePlaceholder?: string;
}

/**
 * 一段地址各格的提醒。blankIsUnchanged 给「空着即不改」的补录表单用：那里空的邮编不是没填，不提醒必填。
 */
export function addressReminders(
  entry: AddressEntry,
  catalogue: { loaded: boolean; country: CountryRecord | undefined; subdivisions: readonly SubdivisionRecord[] },
  options: { blankIsUnchanged?: boolean } = {},
): AddressReminders {
  const country = catalogue.country;
  if (!country) {
    const typed = entry.countryCode.trim();
    return { country: catalogue.loaded && typed !== '' ? '基础数据里没有这个代码，请填两位代码，如 SG。' : null, postal: null, region: null };
  }
  const check = checkPostalCode(country.postal, entry.postalCode);
  const kindLabel = subdivisionKindLabel(country.subdivisionKind);
  return {
    countryName: country.nameZh,
    country: null,
    regionWord: country.subdivisionKind ? kindLabel : undefined,
    postal: options.blankIsUnchanged && check.kind === 'missing' ? null : postalCodeHint(check, country.nameZh),
    region: subdivisionHint(catalogue.subdivisions, entry.region, kindLabel),
    phonePlaceholder: country.callingCode ? `+${country.callingCode}` : undefined,
  };
}
