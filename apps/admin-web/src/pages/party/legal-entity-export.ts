// 公司主体清单的导出：一家公司一行，登记事实之外带上它此刻的当前资料——拿这份表去对账、报备、交给会计或律师的人要的是
// 地址、税号与账户，不只是列表上那几列。纯拼表，读资料与下载由页面做；列是固定的，哪一家没登某一格就空着，表头不随数据变。

import { rowsToCsv } from '../../templates/list-selection';
import type { ApiResult } from '../catalogue-api';
import type {
  GroupLegalEntityRecord,
  LegalEntityProfileContent,
  LegalEntityProfileResolutionResponseBody,
  RegisteredAddressRecord,
} from './api';
import { addressLinesOf, legalEntityProfileStatusOf, representativeLabel } from './legal-entity-profile';
import { validityReminders, validityNote } from './license-validity';

export interface LegalEntityExportItem {
  entity: GroupLegalEntityRecord;
  /** 这家公司此刻的当前资料那一问的答复；读不到的照样出一行，资料各列空着、资料状态写「读不到」。 */
  resolution: ApiResult<LegalEntityProfileResolutionResponseBody>;
}

/** 码 → 人读的名字，都由页面按基础数据与目录给；查不到的交回码本身。 */
export interface LegalEntityExportNames {
  /** 时刻的显示写法，与页面上同一个（本机时区）；表里不摆 UTC 原串，那与列表上看到的日子对不上。 */
  instant: (value: string) => string;
  status: (code: string) => string;
  country: (code: string) => string;
  currency: (code: string) => string;
  identityType: (country: string, typeCode: string) => string;
  profileType: (country: string, typeCode: string) => string;
  /** 另一家公司主体的名称；清单里没有的交回 undefined。 */
  entityName: (legalEntityId: string) => string | undefined;
}

interface Column {
  id: string;
  header: string;
  text: (item: LegalEntityExportItem, profile: LegalEntityProfileContent | undefined) => string;
}

const joined = (parts: readonly (string | undefined)[], separator = ' ') => parts.filter((part) => part !== undefined && part !== '').join(separator);

function addressOneLine(address: RegisteredAddressRecord | undefined, names: LegalEntityExportNames): string {
  return address ? joined([...addressLinesOf(address), address.country ? names.country(address.country) : '']) : '';
}

function columnsOf(names: LegalEntityExportNames, today: string): Column[] {
  const facts = (profile: LegalEntityProfileContent | undefined) => profile?.companyFacts;
  return [
    { id: 'id', header: '公司编码', text: ({ entity }) => entity.legalEntityId },
    { id: 'name', header: '公司名称', text: ({ entity }) => (entity.partyNameKnown ? (entity.partyName ?? '') : '') },
    { id: 'status', header: '状态', text: ({ entity }) => names.status(entity.status) },
    { id: 'country', header: '注册国家 / 地区', text: ({ entity }) => (entity.registrationCountry ? names.country(entity.registrationCountry) : '') },
    {
      id: 'identity-numbers',
      header: '注册号',
      text: ({ entity }) =>
        (entity.lifetimeRegistrationNumbers ?? [])
          .map((row) => `${names.identityType(entity.registrationCountry ?? '', row.typeCode)} ${row.number}`)
          .join('；'),
    },
    { id: 'effective-from', header: '生效时间', text: ({ entity }) => names.instant(entity.effectiveFrom) },
    {
      id: 'profile-status',
      header: '开票资料',
      text: ({ resolution }) => (resolution.kind === 'outcome' ? legalEntityProfileStatusOf(resolution.body).label : '读不到'),
    },
    { id: 'profile-revision', header: '资料版本', text: (_item, profile) => (profile ? String(profile.revision) : '') },
    { id: 'common-name', header: '常用名', text: (_item, profile) => facts(profile)?.commonName ?? '' },
    { id: 'english-name', header: '英文名称', text: (_item, profile) => facts(profile)?.englishName ?? '' },
    { id: 'legal-form', header: '法律形式', text: (_item, profile) => facts(profile)?.legalForm ?? '' },
    { id: 'incorporation-date', header: '成立日期', text: (_item, profile) => facts(profile)?.incorporationDate ?? '' },
    { id: 'capital-amount', header: '注册资本', text: (_item, profile) => facts(profile)?.registeredCapital?.amount ?? '' },
    { id: 'capital-currency', header: '注册资本币种', text: (_item, profile) => facts(profile)?.registeredCapital?.currency ?? '' },
    { id: 'parent-id', header: '上级公司编码', text: (_item, profile) => facts(profile)?.parentLegalEntityId ?? '' },
    {
      id: 'parent-name',
      header: '上级公司名称',
      text: (_item, profile) => {
        const parent = facts(profile)?.parentLegalEntityId;
        return parent ? (names.entityName(parent) ?? '') : '';
      },
    },
    {
      id: 'representative',
      header: '代表人 / 负责人',
      text: (_item, profile) => (profile?.representative ? `${representativeLabel(profile.representative.kind)} ${profile.representative.name}` : ''),
    },
    { id: 'address', header: '注册地址', text: (_item, profile) => (profile ? profile.registeredAddress.lines.map((line) => line.trim()).filter(Boolean).join(' ') : '') },
    { id: 'address-city', header: '注册地址城市', text: (_item, profile) => profile?.registeredAddress.city ?? '' },
    { id: 'address-subdivision', header: '注册地址省州', text: (_item, profile) => profile?.registeredAddress.subdivision ?? '' },
    { id: 'address-postal-code', header: '注册地址邮编', text: (_item, profile) => profile?.registeredAddress.postalCode ?? '' },
    { id: 'office-address', header: '办公地址', text: (_item, profile) => addressOneLine(profile?.officeAddress, names) },
    { id: 'correspondence-address', header: '通信地址', text: (_item, profile) => addressOneLine(profile?.correspondenceAddress, names) },
    { id: 'phone', header: '公司电话', text: (_item, profile) => profile?.channels?.phone ?? '' },
    { id: 'email', header: '公司邮箱', text: (_item, profile) => profile?.channels?.email ?? '' },
    { id: 'website', header: '公司网址', text: (_item, profile) => profile?.channels?.website ?? '' },
    { id: 'invoice-title', header: '开票抬头', text: (_item, profile) => profile?.invoiceTitle ?? '' },
    {
      id: 'tax-numbers',
      header: '监管登记号',
      text: (_item, profile) =>
        (profile?.taxRegistrationNumbers ?? [])
          .map((row) => {
            const country = row.countryCode ?? profile?.registeredAddress.country ?? '';
            return joined([
              row.countryCode ? names.country(row.countryCode) : '',
              names.profileType(country, row.typeCode),
              row.number,
              row.validUntil ? `（有效期至 ${row.validUntil}）` : '',
            ]);
          })
          .join('；'),
    },
    {
      id: 'validity',
      header: '证照到期提醒',
      text: (_item, profile) =>
        validityReminders(profile?.taxRegistrationNumbers ?? [], today)
          .map(({ row, state }) => `${row.number} ${validityNote(state)}`)
          .join('；'),
    },
    {
      id: 'bank-accounts',
      header: '收款账户',
      text: (_item, profile) =>
        (profile?.bankAccounts ?? [])
          .map((account) =>
            joined([
              account.currency,
              account.accountNumber,
              account.holderName,
              account.bankName,
              account.swiftCode ? `SWIFT ${account.swiftCode}` : '',
              account.clearingCode ? `清算行号 ${account.clearingCode}` : '',
              account.defaultForCurrency ? '默认' : '',
            ]),
          )
          .join('；'),
    },
    {
      id: 'contacts',
      header: '联系人',
      text: (_item, profile) => (profile?.contacts ?? []).map((contact) => joined([contact.name, contact.phone, contact.email])).join('；'),
    },
  ];
}

/** 导出的 CSV 文本（带 BOM，Excel 直接打开不乱码）。today 是本机的日历日，只用来算证照到期提醒那一列。 */
export function legalEntityExportCsv(items: readonly LegalEntityExportItem[], names: LegalEntityExportNames, today: string): string {
  return rowsToCsv(items, columnsOf(names, today), (item, column) =>
    column.text(item, item.resolution.kind === 'outcome' ? item.resolution.body.effectiveRevision : undefined),
  );
}

/** 下载的文件名：「公司主体-20261214.csv」。 */
export function legalEntityExportFileName(today: string): string {
  return `公司主体-${today.replace(/-/g, '')}.csv`;
}
