import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { CountryRecord, PostalRuleRecord, SubdivisionRecord } from './api';
import {
  addressReminders,
  callingCodeText,
  checkPostalCode,
  findSubdivision,
  postalCodeHint,
  postalRuleText,
  subdivisionHint,
  subdivisionKindLabel,
  subdivisionOptionLabel,
} from './country-rules';

const unitedStates: PostalRuleRecord = { used: true, required: true, pattern: '(\\d{5})(?:[ \\-](\\d{4}))?', examples: ['95014', '22162-1010'] };
const unitedKingdom: PostalRuleRecord = { used: true, required: true, pattern: 'GIR ?0AA|[A-Z]{1,2}\\d[A-Z\\d]? ?\\d[A-Z]{2}', examples: ['EC1Y 8SY'] };
const hongKong: PostalRuleRecord = { used: false, required: false };
const vietnam: PostalRuleRecord = { used: true, required: false, pattern: '\\d{5}\\d?', examples: ['70010'] };
const northKorea: PostalRuleRecord = { used: true, required: false };

// Covers: 邮编核对——整段比、先去空白转大写；必填而空着、当地不写却填了、填了不像，各是一种；没有规则或规则读不出当作合乎。
test('邮编像不像当地的', () => {
  equal(checkPostalCode(unitedStates, ' 95014 ').kind, 'fits');
  equal(checkPostalCode(unitedStates, '22162-1010').kind, 'fits');
  deepEqual(checkPostalCode(unitedStates, '9501'), { kind: 'malformed', examples: ['95014', '22162-1010'] });
  // 整段比：前五位对上、后面拖着别的字，不算合乎。
  equal(checkPostalCode(unitedStates, '95014X').kind, 'malformed');
  equal(checkPostalCode(unitedKingdom, 'ec1y 8sy').kind, 'fits');
  equal(checkPostalCode(unitedStates, '').kind, 'missing');
  equal(checkPostalCode(vietnam, '').kind, 'fits');
  equal(checkPostalCode(hongKong, '').kind, 'fits');
  equal(checkPostalCode(hongKong, '999077').kind, 'unexpected');
  equal(checkPostalCode(northKorea, '任何写法').kind, 'fits');
  equal(checkPostalCode(undefined, '12345').kind, 'fits');
  equal(checkPostalCode({ used: true, required: true, pattern: '(' }, '12345').kind, 'fits');
});

test('邮编的提醒与规则都说人话', () => {
  equal(postalCodeHint(checkPostalCode(unitedStates, '95014'), '美国'), null);
  equal(postalCodeHint(checkPostalCode(unitedStates, ''), '美国'), '美国的地址要带邮编。');
  equal(postalCodeHint(checkPostalCode(hongKong, '999077'), '中国香港'), '中国香港的地址通常不写邮编，请确认这一格。');
  equal(postalCodeHint(checkPostalCode(unitedStates, 'ABC'), '美国'), '不像美国的邮编，当地写作 95014、22162-1010 这样。');
  equal(postalCodeHint({ kind: 'malformed', examples: [] }, '某地'), '不像某地的邮编。');
  equal(postalRuleText(unitedStates), '必填，例如 95014、22162-1010');
  equal(postalRuleText(vietnam), '有邮编，地址上常不写，例如 70010');
  equal(postalRuleText(northKorea), '有邮编，地址上常不写');
  equal(postalRuleText(hongKong), '当地地址不写邮编');
});

const states: SubdivisionRecord[] = [
  { key: 'CA', name: 'California', isoCode: 'US-CA' },
  { key: 'AA', name: 'Armed Forces (AA)' },
];
const provinces: SubdivisionRecord[] = [{ key: '广东省', name: '广东省', latinName: 'Guangdong Sheng', isoCode: 'CN-GD' }];

// Covers: 省州——按写法、名称、拉丁写法、ISO 码（带不带前缀）都找得到，不分大小写；认得出但不是通行写法的提醒换写法，
// 认不出的说不在目录里；目录没收这个国家的省州时不核。
test('省州按人会写的几种样子找', () => {
  equal(findSubdivision(states, 'ca')?.key, 'CA');
  equal(findSubdivision(states, 'California')?.key, 'CA');
  equal(findSubdivision(states, 'US-CA')?.key, 'CA');
  equal(findSubdivision(provinces, 'guangdong sheng')?.key, '广东省');
  equal(findSubdivision(provinces, 'GD')?.key, '广东省');
  equal(findSubdivision(states, 'Kalifornien'), undefined);
  equal(findSubdivision(states, ' '), undefined);
  equal(subdivisionHint(states, 'CA', '州'), null);
  equal(subdivisionHint(states, 'California', '州'), '面单上通常写作「CA」。');
  equal(subdivisionHint(states, 'Kalifornien', '州'), '当地的州目录里没有这一个，请确认写法。');
  equal(subdivisionHint(states, '', '州'), null);
  equal(subdivisionHint([], '随便写', '省州'), null);
  equal(subdivisionOptionLabel(states[0]), 'CA　California');
  equal(subdivisionOptionLabel(provinces[0]), '广东省　Guangdong Sheng');
  equal(subdivisionOptionLabel({ key: 'Co. Dublin', name: 'Co. Dublin' }), 'Co. Dublin');
});

test('叫法与电话区号的显示', () => {
  equal(subdivisionKindLabel('STATE'), '州');
  equal(subdivisionKindLabel('PREFECTURE'), '都道府县');
  equal(subdivisionKindLabel(undefined), '省州');
  equal(callingCodeText('86'), '+86');
  equal(callingCodeText(undefined), '');
});

const usa: CountryRecord = {
  code: 'US',
  nameZh: '美国',
  nameEn: 'United States',
  region: 'NORTH_AMERICA',
  alpha3: 'USA',
  numeric: '840',
  callingCode: '1',
  postal: unitedStates,
  subdivisionKind: 'STATE',
  subdivisionCount: 2,
  groups: [],
  currencies: ['USD'],
};

// Covers: 一段地址的提醒——国家认出来了才核邮编与省州，并给当地的叫法与区号；码不在目录里只在目录读回之后才说；
// 「空着即不改」的补录表单不提醒邮编必填，填了不像的照样提醒。
test('一段地址各格的提醒', () => {
  const known = { loaded: true, country: usa, subdivisions: states };
  deepEqual(addressReminders({ countryCode: 'us', postalCode: '95014', region: 'CA' }, known), {
    countryName: '美国',
    country: null,
    regionWord: '州',
    postal: null,
    region: null,
    phonePlaceholder: '+1',
  });
  const off = addressReminders({ countryCode: 'US', postalCode: '', region: 'California' }, known);
  equal(off.postal, '美国的地址要带邮编。');
  equal(off.region, '面单上通常写作「CA」。');
  equal(addressReminders({ countryCode: 'US', postalCode: '', region: '' }, known, { blankIsUnchanged: true }).postal, null);
  equal(addressReminders({ countryCode: 'US', postalCode: 'ABC', region: '' }, known, { blankIsUnchanged: true }).postal?.startsWith('不像美国的邮编'), true);
  const missing = { loaded: true, country: undefined, subdivisions: [] };
  equal(addressReminders({ countryCode: 'ZZ', postalCode: '1', region: '' }, missing).country, '基础数据里没有这个代码，请填两位代码，如 SG。');
  equal(addressReminders({ countryCode: ' ', postalCode: '1', region: '' }, missing).country, null);
  equal(addressReminders({ countryCode: 'ZZ', postalCode: '1', region: '' }, { ...missing, loaded: false }).country, null);
});
