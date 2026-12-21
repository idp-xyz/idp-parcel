import { equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { GroupLegalEntityRecord, LegalEntityProfileContent } from './api';
import { legalEntityExportCsv, legalEntityExportFileName, type LegalEntityExportNames } from './legal-entity-export';

const names: LegalEntityExportNames = {
  instant: (value) => value.slice(0, 10),
  status: (code) => (code === 'EFFECTIVE' ? '生效中' : code),
  country: (code) => (code === 'CN' ? '中国（CN）' : code),
  currency: (code) => code,
  identityType: (_country, typeCode) => (typeCode === 'SYN-ID' ? '合成注册号' : typeCode),
  profileType: (_country, typeCode) => (typeCode === 'SYN-TAX' ? '合成税号' : typeCode),
  entityName: (legalEntityId) => (legalEntityId === 'SYN-LE-HQ' ? 'SYN 总部' : undefined),
};

const entity = (legalEntityId: string, partyName: string): GroupLegalEntityRecord => ({
  tenantId: 'SYN-TENANT-01',
  legalEntityId,
  kind: 'RESPONSIBLE_LEGAL_ENTITY',
  partyId: `party-${legalEntityId}`,
  partyName,
  partyNameKnown: true,
  status: 'EFFECTIVE',
  revision: 1,
  basis: 'SYN-BASIS',
  effectiveFrom: '2026-01-01T00:00:00Z',
  registeredAt: '2026-01-01T00:00:00Z',
  identityLayerRegistered: true,
  registrationCountry: 'CN',
  lifetimeRegistrationNumbers: [{ typeCode: 'SYN-ID', number: 'SYN-ID-0001' }],
});

const profile: LegalEntityProfileContent = {
  revision: 3,
  basis: 'SYN-BASIS',
  effectiveFrom: '2026-01-01T00:00:00Z',
  registeredAddress: { country: 'CN', lines: ['SYN 路 1 号', 'SYN 大厦, 2 层'], city: 'SYN 市', subdivision: '广东省', postalCode: '518000' },
  taxRegistrationNumbers: [
    { typeCode: 'SYN-TAX', number: 'SYN-TAX-0001', validUntil: '2026-12-20' },
    { countryCode: 'DE', typeCode: 'SYN-EORI', number: 'SYN-EORI-0001' },
  ],
  invoicingRegistered: true,
  invoiceTitle: 'SYN 抬头',
  contacts: [{ name: 'SYN 联系人', phone: '+86 000 0000 0000' }],
  bankAccounts: [{ holderName: 'SYN 户名', bankName: 'SYN 银行', accountNumber: 'SYN-0001', currency: 'USD', clearingCode: '000000000', defaultForCurrency: true }],
  channels: { email: 'syn@example.invalid' },
  companyFacts: { commonName: 'SYN', englishName: 'SYN Co', legalForm: '有限责任公司', incorporationDate: '2019-07-01', registeredCapital: { amount: '5000000', currency: 'CNY' }, parentLegalEntityId: 'SYN-LE-HQ' },
};

const lines = (csv: string) => csv.replace(/^﻿/, '').split('\r\n').filter((line) => line !== '');

test('一家公司一行，登记事实之外带上此刻的当前资料', () => {
  const csv = legalEntityExportCsv(
    [{ entity: entity('SYN-LE-01', 'SYN 子公司'), resolution: { kind: 'outcome', status: 200, body: { outcome: 'RESOLVED', legalEntityId: 'SYN-LE-01', at: '2026-12-14T00:00:00Z', effectiveRevision: profile } } }],
    names,
    '2026-12-14',
  );
  ok(csv.startsWith('﻿'), 'Excel 靠 BOM 认 UTF-8');
  const [header, row] = lines(csv);
  ok(header.startsWith('公司编码,公司名称,状态,注册国家 / 地区,注册号,生效时间,开票资料,资料版本,常用名,英文名称,法律形式,成立日期,注册资本,注册资本币种,上级公司编码,上级公司名称'));
  ok(row.startsWith('SYN-LE-01,SYN 子公司,生效中,中国（CN）,合成注册号 SYN-ID-0001,2026-01-01,可开票,3,SYN,SYN Co,有限责任公司,2019-07-01,5000000,CNY,SYN-LE-HQ,SYN 总部'));
  // 含逗号的地址行加引号；单列的三格各占一列。
  ok(row.includes('"SYN 路 1 号 SYN 大厦, 2 层",SYN 市,广东省,518000'), row);
  ok(row.includes('合成税号 SYN-TAX-0001 （有效期至 2026-12-20）；DE SYN-EORI SYN-EORI-0001'), row);
  ok(row.includes('SYN-TAX-0001 还有 6 天到期'), row);
  ok(row.includes('USD SYN-0001 SYN 户名 SYN 银行 清算行号 000000000 默认'), row);
});

test('资料读不到或没有生效版的照样出一行，资料各列空着；表头不随数据变', () => {
  const full = legalEntityExportCsv([], names, '2026-12-14');
  const csv = legalEntityExportCsv(
    [
      { entity: entity('SYN-LE-02', 'SYN 读不到'), resolution: { kind: 'noAnswer', status: 502, code: 'UPSTREAM' } as never },
      {
        entity: entity('SYN-LE-03', 'SYN 没登资料'),
        resolution: { kind: 'outcome', status: 200, body: { outcome: 'PROFILE_INCOMPLETE', incompleteCause: 'NO_EFFECTIVE_REVISION', legalEntityId: 'SYN-LE-03', at: '2026-12-14T00:00:00Z' } },
      },
    ],
    names,
    '2026-12-14',
  );
  const [header, unreadable, unregistered] = lines(csv);
  equal(header, lines(full)[0]);
  ok(unreadable.startsWith('SYN-LE-02,SYN 读不到,生效中,中国（CN）,合成注册号 SYN-ID-0001,2026-01-01,读不到,,'));
  ok(unregistered.includes(',暂无生效资料,,'));
  equal(unreadable.split(',').length, header.split(',').length);
});

test('文件名带当天日期', () => {
  equal(legalEntityExportFileName('2026-12-14'), '公司主体-20261214.csv');
});
