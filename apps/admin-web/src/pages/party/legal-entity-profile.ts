// 公司主体详情「公司资料」区的纯逻辑（票 legal-entity-profile/04 第 2 项；ADR-0145 决定三、五、六）：登记表单的草稿 → 载荷、
// 本地编码层问题、修订号建议、资料状态判读，以及表单预填与保存前差异预览要的两个方向的折算（票 company-subject-ux/04）。
// 全部是纯函数，node:test 钉着；组件 LegalEntityProfileSection.tsx 只负责摆。
//
// **不算校验结论**（票面「不做」）：公司主体在不在册、地址国家与身份上的注册国家对不对得上、登记号合不合目录、修订连不连续，
// 一律送上去让服务端答。本地只多一类「必填未填」的编码层提示（legalEntityProfileMissingFields），那是在说格空着，不是在判
// 领域规则。载荷镜像受控 CLI `register-legal-entity-profiles` 的一项、不带租户格——理由同法人登记表单（legal-entity-form.ts 文件头）。

import type { ProfileEditRequest } from './legal-entity-profile-sections';
import { validityNote, validityReminders } from './license-validity';
import type {
  ContactPurpose,
  ContactSocialAccountRecord,
  LegalEntityBankAccountRecord,
  LegalEntityRepresentativeRecord,
  LegalEntityContactRecord,
  LegalEntityProfileContent,
  LegalEntityProfileResolutionResponseBody,
  LegalEntityProfileRevisionRecord,
  CompanyFactsRecord,
  LocalizedInvoiceTitleRecord,
  ProfileChannelsRecord,
  ProfileLogoRecord,
  RegisteredAddressRecord,
  RegistrationNumberTypeRecord,
  TaxRegistrationNumberRecord,
} from './api';
import { wallTimeToRfc3339 } from '../moment';
import { revisionOf } from './registration-form';

export interface TaxNumberDraft {
  /** 发号的国家 / 地区；空串即公司自己的注册国家 / 地区，载荷里不带这一键。 */
  country: string;
  typeCode: string;
  number: string;
  /** 有效期的最后一天，`date` 输入框原值（YYYY-MM-DD）；空串即长期有效。 */
  validUntil: string;
}

/** 新加的一行监管登记号：发号国家 / 地区先按注册地，不标有效期。 */
export const emptyTaxNumberDraft: TaxNumberDraft = { country: '', typeCode: '', number: '', validUntil: '' };

/** 收款账户一行的文本框原值：可缺的格空串即缺席，折成载荷时再判。 */
export type BankAccountDraft = Record<Exclude<keyof LegalEntityBankAccountRecord, 'defaultForCurrency'>, string> & {
  /** 这个账户是它那个币种的默认收款账户。 */
  defaultForCurrency: boolean;
};

/** 新加的一行收款账户。 */
export const emptyBankAccountDraft: BankAccountDraft = {
  label: '',
  holderName: '',
  bankName: '',
  accountNumber: '',
  swiftCode: '',
  bankAddress: '',
  currency: '',
  note: '',
  clearingCode: '',
  intermediaryBankName: '',
  intermediarySwiftCode: '',
  defaultForCurrency: false,
};

/** 收款账户里必填的格与它在缺项清单里的名字；次序照表单里格的次序。 */
const bankAccountRequiredFields: readonly (readonly ['holderName' | 'bankName' | 'accountNumber' | 'currency', string])[] = [
  ['holderName', '户名'],
  ['bankName', '开户行'],
  ['accountNumber', '账号 / IBAN'],
  ['currency', '币种'],
];

export const contactPurposeLabels: Record<ContactPurpose, string> = {
  GENERAL: '日常联系',
  BUSINESS: '商务',
  OPERATIONS: '运营',
  FINANCE: '财务',
  LEGAL: '法务',
};

export interface ContactDraft {
  name: string;
  email: string;
  phone: string;
  department?: string;
  position?: string;
  purposes?: ContactPurpose[];
  primaryFor?: ContactPurpose[];
  socialAccounts?: ContactSocialAccountRecord[];
}

export interface LegalEntityProfileDraft {
  /** 对象页上那个公司主体，不是输入格：资料挂在哪个主体上由页面定。 */
  legalEntityId: string;
  /** 文本框原值；编成整数在组载荷时做。 */
  revision: string;
  basis: string;
  /** `datetime-local` 原值，可以在未来：资料可以登记未来生效的修订（ADR-0145 决定三）。留空即缺席。 */
  effectiveFrom: string;
  addressCountry: string;
  /** 注册地址逐行原文，一行一段；空行不送。 */
  addressLines: string;
  taxNumbers: TaxNumberDraft[];
  /** 开票抬头；留空即这笔不带开票资料（键缺席）——空串服务端照样拒，不当缺席。 */
  invoiceTitle: string;
  /** 主抬头的语言标签（BCP 47）；留空即不标。 */
  invoiceTitleLanguage: string;
  /** 其他语言的抬头逐行；整行空着不送。 */
  invoiceTitles: LocalizedInvoiceTitleRecord[];
  /** 收款账户逐行；整行空着不送，填了一部分的行由缺项判读点名，不静默丢掉。 */
  bankAccounts: BankAccountDraft[];
  contacts: ContactDraft[];
  representativeKind: '' | LegalEntityRepresentativeRecord['kind'];
  representativeName: string;
  officeCountry: string;
  officeLines: string;
  correspondenceCountry: string;
  correspondenceLines: string;
  /** 公司自己的电话、邮箱与网址；三格都空即这一版不带。 */
  companyPhone: string;
  companyEmail: string;
  companyWebsite: string;
  /** 三种地址上单列的城市、省州与邮编；都可空，街道门牌仍在各行里。 */
  addressCity: string;
  addressSubdivision: string;
  addressPostalCode: string;
  officeCity: string;
  officeSubdivision: string;
  officePostalCode: string;
  correspondenceCity: string;
  correspondenceSubdivision: string;
  correspondencePostalCode: string;
  /** 公司概况；全部为空即这一版不带。注册资本的金额可以带千分位，组载荷时去掉。 */
  commonName: string;
  englishName: string;
  legalForm: string;
  incorporationDate: string;
  capitalAmount: string;
  capitalCurrency: string;
  parentLegalEntityId: string;
  /** 公司标志；null 即这一版不带。 */
  logo: ProfileLogoRecord | null;
}

export interface LegalEntityProfileItem {
  legalEntityId: string;
  revision?: number;
  basis: string;
  effectiveFrom?: string;
  registeredAddress?: RegisteredAddressRecord;
  taxRegistrationNumbers?: TaxRegistrationNumberRecord[];
  invoiceTitle?: string;
  invoiceTitleLanguage?: string;
  invoiceTitles?: LocalizedInvoiceTitleRecord[];
  bankAccounts?: LegalEntityBankAccountRecord[];
  contacts?: LegalEntityContactRecord[];
  representative?: LegalEntityRepresentativeRecord;
  officeAddress?: RegisteredAddressRecord;
  correspondenceAddress?: RegisteredAddressRecord;
  channels?: ProfileChannelsRecord;
  companyFacts?: CompanyFactsRecord;
  logo?: ProfileLogoRecord;
}

export interface LegalEntityProfilePayload {
  profiles: LegalEntityProfileItem[];
}

export function emptyLegalEntityProfileDraft(legalEntityId: string): LegalEntityProfileDraft {
  return {
    legalEntityId,
    revision: '',
    basis: '',
    effectiveFrom: '',
    addressCountry: '',
    addressLines: '',
    taxNumbers: [],
    invoiceTitle: '',
    invoiceTitleLanguage: '',
    invoiceTitles: [],
    bankAccounts: [],
    contacts: [],
    representativeKind: '',
    representativeName: '',
    officeCountry: '',
    officeLines: '',
    correspondenceCountry: '',
    correspondenceLines: '',
    companyPhone: '',
    companyEmail: '',
    companyWebsite: '',
    addressCity: '',
    addressSubdivision: '',
    addressPostalCode: '',
    officeCity: '',
    officeSubdivision: '',
    officePostalCode: '',
    correspondenceCity: '',
    correspondenceSubdivision: '',
    correspondencePostalCode: '',
    commonName: '',
    englishName: '',
    legalForm: '',
    incorporationDate: '',
    capitalAmount: '',
    capitalCurrency: '',
    parentLegalEntityId: '',
    logo: null,
  };
}

/**
 * 草稿 → 载荷。各格去首尾空白后原样带；可缺的键留空即缺席、不送空串（Intake 对它们「给了就得立得住」，空串会被当成
 * 给了而答形状错；缺席才轮到用例按 ADR-0145 答「未受理」并点名）。注册地址国家与各行全空才算没给，填了一部分照带。
 */
export function legalEntityProfilePayloadOf(
  draft: LegalEntityProfileDraft,
  timeZone: string,
): LegalEntityProfilePayload {
  const item: LegalEntityProfileItem = { legalEntityId: draft.legalEntityId.trim(), basis: draft.basis.trim() };
  const revision = revisionOf(draft.revision);
  if (revision !== undefined) item.revision = revision;
  if (draft.effectiveFrom.trim() !== '') {
    const moment = wallTimeToRfc3339(draft.effectiveFrom, timeZone);
    if (moment !== null) item.effectiveFrom = moment;
  }
  const country = draft.addressCountry.trim();
  const registered = addressPayload(draft.addressCountry, draft.addressLines, draft.addressCity, draft.addressSubdivision, draft.addressPostalCode);
  if (registered) item.registeredAddress = registered;
  // 发号国家 / 地区留空或与注册地址同国即公司自己的注册国家 / 地区，不带键：同一个号只有一种写法。
  const taxes = draft.taxNumbers
    .map((row): TaxRegistrationNumberRecord => {
      const issuing = row.country.trim();
      const pair: TaxRegistrationNumberRecord = { typeCode: row.typeCode.trim(), number: row.number.trim() };
      if (row.validUntil.trim() !== '') pair.validUntil = row.validUntil.trim();
      return issuing === '' || issuing === country ? pair : { countryCode: issuing, ...pair };
    })
    .filter((row) => row.typeCode !== '' || row.number !== '');
  if (taxes.length > 0) item.taxRegistrationNumbers = taxes;
  const title = draft.invoiceTitle.trim();
  if (title !== '') item.invoiceTitle = title;
  const titleLanguage = draft.invoiceTitleLanguage.trim();
  if (titleLanguage !== '') item.invoiceTitleLanguage = titleLanguage;
  const titles = draft.invoiceTitles
    .map((row) => ({ language: row.language.trim(), title: row.title.trim() }))
    .filter((row) => row.language !== '' || row.title !== '');
  if (titles.length > 0) item.invoiceTitles = titles;
  const accounts = draft.bankAccounts.flatMap((row) => {
    const account = bankAccountPayload(row);
    return account ? [account] : [];
  });
  if (accounts.length > 0) item.bankAccounts = accounts;
  const contacts = draft.contacts.flatMap((row) => {
    const contact: LegalEntityContactRecord = { name: row.name.trim() };
    if (row.email.trim()) contact.email = row.email.trim();
    if (row.phone.trim()) contact.phone = row.phone.trim();
    if (row.department?.trim()) contact.department = row.department.trim();
    if (row.position?.trim()) contact.position = row.position.trim();
    if (row.purposes?.length) contact.purposes = [...row.purposes];
    if (row.primaryFor?.length) contact.primaryFor = [...row.primaryFor];
    const accounts = (row.socialAccounts ?? []).map(({ platform, account }) => ({ platform: platform.trim(), account: account.trim() }));
    if (accounts.length) contact.socialAccounts = accounts;
    return Object.values(contact).some((value) => (Array.isArray(value) ? value.length > 0 : value !== ''))
      ? [contact]
      : [];
  });
  if (contacts.length > 0) item.contacts = contacts;
  if (draft.representativeKind && draft.representativeName.trim()) {
    item.representative = { kind: draft.representativeKind, name: draft.representativeName.trim() };
  }
  const office = addressPayload(draft.officeCountry, draft.officeLines, draft.officeCity, draft.officeSubdivision, draft.officePostalCode);
  const correspondence = addressPayload(
    draft.correspondenceCountry,
    draft.correspondenceLines,
    draft.correspondenceCity,
    draft.correspondenceSubdivision,
    draft.correspondencePostalCode,
  );
  if (office) item.officeAddress = office;
  if (correspondence) item.correspondenceAddress = correspondence;
  const channels = channelsPayload(draft);
  if (channels) item.channels = channels;
  const facts = companyFactsPayload(draft);
  if (facts) item.companyFacts = facts;
  if (draft.logo) item.logo = { ...draft.logo };
  return { profiles: [item] };
}

/** 公司联系方式三格折成载荷：各格去首尾空白，空的不带键；三格都空交回 undefined，整个键缺席。 */
function channelsPayload(draft: Pick<LegalEntityProfileDraft, 'companyPhone' | 'companyEmail' | 'companyWebsite'>): ProfileChannelsRecord | undefined {
  const channels: ProfileChannelsRecord = {};
  if (draft.companyPhone.trim()) channels.phone = draft.companyPhone.trim();
  if (draft.companyEmail.trim()) channels.email = draft.companyEmail.trim();
  if (draft.companyWebsite.trim()) channels.website = draft.companyWebsite.trim();
  return Object.keys(channels).length > 0 ? channels : undefined;
}

/** 注册资本金额的文本框原值 → 载荷里的十进制字面量：去掉千分位逗号与空格，别的不动，形状对不对由服务端答。 */
export function capitalAmountOf(typed: string): string {
  return typed.replace(/[,，\s]/g, '');
}

/** 金额的读出写法：整数部分每三位一个逗号，小数部分原样。不是十进制数字面量的原样交回。 */
export function groupedAmount(amount: string): string {
  const match = /^(\d+)(\.\d+)?$/.exec(amount.trim());
  return match ? match[1].replace(/\B(?=(\d{3})+$)/g, ',') + (match[2] ?? '') : amount;
}

/** 公司概况折成载荷：填了的格带键；注册资本金额与币种填了一个就带（缺的那个由服务端点名）；都空交回 undefined。 */
function companyFactsPayload(
  draft: Pick<LegalEntityProfileDraft, 'commonName' | 'englishName' | 'legalForm' | 'incorporationDate' | 'capitalAmount' | 'capitalCurrency' | 'parentLegalEntityId'>,
): CompanyFactsRecord | undefined {
  const facts: CompanyFactsRecord = {};
  if (draft.commonName.trim()) facts.commonName = draft.commonName.trim();
  if (draft.englishName.trim()) facts.englishName = draft.englishName.trim();
  if (draft.legalForm.trim()) facts.legalForm = draft.legalForm.trim();
  if (draft.incorporationDate.trim()) facts.incorporationDate = draft.incorporationDate.trim();
  const amount = capitalAmountOf(draft.capitalAmount);
  const currency = draft.capitalCurrency.trim();
  if (amount || currency) facts.registeredCapital = { amount, currency };
  if (draft.parentLegalEntityId.trim()) facts.parentLegalEntityId = draft.parentLegalEntityId.trim();
  return Object.keys(facts).length > 0 ? facts : undefined;
}

/** 表单里一格「必填未填」：路径是那一格认领问题的 JSON 路径，标签给按钮旁的缺项清单。 */
export interface ProfileMissingField {
  path: string;
  label: string;
}

/**
 * 必填未填的格，按表单从上到下的次序：注册地址国家 / 地区与地址、各联系人的姓名、来源单据、生效时间。只看格空没空，
 * 国家对不对得上身份、时间连不连续仍由服务端答。联系人行整行空着也算：行是操作者加的，格上标着「姓名 *」，静默丢掉
 * 会让人以为登上去了。
 */
export function legalEntityProfileMissingFields(draft: LegalEntityProfileDraft): ProfileMissingField[] {
  const missing: ProfileMissingField[] = [];
  if (draft.addressCountry.trim() === '') missing.push({ path: 'profiles[0].registeredAddress', label: '注册地址国家 / 地区' });
  if (draft.addressLines.trim() === '') missing.push({ path: 'profiles[0].registeredAddress.lines', label: '注册地址' });
  draft.bankAccounts.forEach((row, index) => {
    for (const [key, label] of bankAccountRequiredFields) {
      if (row[key].trim() === '') missing.push({ path: `profiles[0].bankAccounts[${index}].${key}`, label: `收款账户 ${index + 1} ${label}` });
    }
  });
  draft.contacts.forEach((row, index) => {
    if (row.name.trim() === '') missing.push({ path: `profiles[0].contacts[${index}]`, label: `联系人 ${index + 1} 姓名` });
  });
  if (draft.basis.trim() === '') missing.push({ path: 'profiles[0].basis', label: '来源单据' });
  if (draft.effectiveFrom.trim() === '') missing.push({ path: 'profiles[0].effectiveFrom', label: '生效时间' });
  return missing;
}

/** 把缺项并进问题表，让各格在自己底下也显出来；只在操作者点过保存之后才并，之前空着的格不该一片红。 */
export function problemsWithMissing(
  problems: Record<string, string[]>,
  missing: readonly ProfileMissingField[],
): Record<string, string[]> {
  const merged: Record<string, string[]> = { ...problems };
  for (const field of missing) merged[field.path] = [...(merged[field.path] ?? []), '必填未填'];
  return merged;
}

/** 本地提示编码、成对输入与联系人分工问题；是否受理仍由服务端领域规则裁决。 */
export function legalEntityProfileLocalProblems(
  draft: LegalEntityProfileDraft,
  timeZone: string,
): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  if (revisionOf(draft.revision) === undefined) {
    problems['profiles[0].revision'] = ['修订号要填正整数'];
  }
  if (draft.effectiveFrom.trim() !== '' && wallTimeToRfc3339(draft.effectiveFrom, timeZone) === null) {
    problems['profiles[0].effectiveFrom'] = ['生效时刻要是可解析的日期时间'];
  }
  const halfRows = draft.taxNumbers
    .map((row, index) => ({ index, typeCode: row.typeCode.trim(), number: row.number.trim() }))
    .filter((row) => (row.typeCode === '') !== (row.number === ''));
  if (halfRows.length > 0) {
    problems['profiles[0].taxRegistrationNumbers'] = halfRows.map((row) => `第 ${row.index + 1} 行：类型与号要成对填`);
  }
  for (const field of ['commonName', 'englishName'] as const) {
    if (/[\r\n\0]/.test(draft[field].trim())) problems['profiles[0].companyFacts.' + field] = ['请填写单行名称'];
  }
  // 邮箱与网址服务端只看这两条（ProfileChannels 的构造门），这里先说，省一次往返。
  if (draft.companyEmail.trim() !== '' && (!draft.companyEmail.includes('@') || /\s/.test(draft.companyEmail.trim()))) {
    problems['profiles[0].channels.email'] = ['邮箱要带「@」、不含空格'];
  }
  if (/\s/.test(draft.companyWebsite.trim())) problems['profiles[0].channels.website'] = ['网址不含空格'];
  // 注册资本：金额与币种要成对，金额是不带符号的十进制数（千分位逗号组载荷时去掉）。
  const capitalAmount = capitalAmountOf(draft.capitalAmount);
  if (Boolean(capitalAmount) !== Boolean(draft.capitalCurrency.trim())) {
    problems['profiles[0].companyFacts.registeredCapital'] = ['注册资本的金额与币种要一起填'];
  } else if (capitalAmount !== '' && !/^(0|[1-9][0-9]{0,17})(\.[0-9]{1,4})?$/.test(capitalAmount)) {
    problems['profiles[0].companyFacts.registeredCapital'] = ['金额填数字，至多四位小数，如 5,000,000 或 5000000.00'];
  }
  if (draft.parentLegalEntityId.trim() !== '' && draft.parentLegalEntityId.trim() === draft.legalEntityId.trim()) {
    problems['profiles[0].companyFacts.parentLegalEntityId'] = ['上级公司不能是这家公司自己'];
  }
  if (Boolean(draft.representativeKind) !== Boolean(draft.representativeName.trim())) {
    problems['profiles[0].representative'] = ['身份类型与姓名需要成对填写'];
  }
  // 语言版本挂在主抬头上（ADR-0359 决定四）：主抬头空着时这两格无处可挂，服务端会拒；先在格下说清，免得人以为抬头
  // 填在「其他语言」里也算。语言不重复（主抬头的语言也算、不分大小写）同样是服务端规则，这里只省一次往返。
  const titleRows = draft.invoiceTitles.map((row) => ({ language: row.language.trim(), title: row.title.trim() }));
  if (draft.invoiceTitle.trim() === '' && (draft.invoiceTitleLanguage.trim() !== '' || titleRows.some((row) => row.language || row.title))) {
    problems['profiles[0].invoiceTitle'] = ['主抬头语言与其他语言的抬头要挂在开票抬头上：先填开票抬头，或清掉它们'];
  }
  const seenLanguages = new Set<string>();
  if (draft.invoiceTitleLanguage.trim()) seenLanguages.add(draft.invoiceTitleLanguage.trim().toLowerCase());
  for (const [index, row] of titleRows.entries()) {
    const path = `profiles[0].invoiceTitles[${index}]`;
    if (!row.language || !row.title) {
      if (row.language || row.title) problems[path] = ['语言与抬头需要成对填写；不需要的行请移除'];
      continue;
    }
    const key = row.language.toLowerCase();
    if (seenLanguages.has(key)) problems[path] = ['此语言已经填写'];
    seenLanguages.add(key);
  }
  // 同一版里（币种，账号）不得重复是服务端的规则（ADR-0359 决定三）；这里只在两行填成一样时先提一句，省一次往返。
  const seenAccounts = new Set<string>();
  for (const [index, row] of draft.bankAccounts.entries()) {
    const key = JSON.stringify([row.currency.trim(), row.accountNumber.trim()]);
    if (row.accountNumber.trim() === '') continue;
    if (seenAccounts.has(key)) problems[`profiles[0].bankAccounts[${index}]`] = ['此币种与账号已经填写'];
    seenAccounts.add(key);
  }
  // 一个币种至多一个默认账户，也是服务端的规则；后勾的那一行提示。
  const defaultCurrencies = new Set<string>();
  for (const [index, row] of draft.bankAccounts.entries()) {
    const currency = row.currency.trim();
    if (!row.defaultForCurrency || currency === '') continue;
    if (defaultCurrencies.has(currency)) problems[`profiles[0].bankAccounts[${index}].defaultForCurrency`] = ['此币种已有默认账户，先取消那一个'];
    defaultCurrencies.add(currency);
  }
  for (const [key, country, lines, parts] of [
    ['officeAddress', draft.officeCountry, draft.officeLines, draft.officeCity + draft.officeSubdivision + draft.officePostalCode],
    [
      'correspondenceAddress',
      draft.correspondenceCountry,
      draft.correspondenceLines,
      draft.correspondenceCity + draft.correspondenceSubdivision + draft.correspondencePostalCode,
    ],
  ]) {
    // 只填了城市、省州或邮编而没有国家与街道行的，也不成一个地址。
    if (Boolean(country.trim()) !== Boolean(lines.trim()) || (parts.trim() !== '' && !country.trim()))
      problems[`profiles[0].${key}`] = ['国家 / 地区与地址需要一起填写'];
  }
  const primary = new Set<ContactPurpose>();
  for (const [index, row] of draft.contacts.entries()) {
    const path = `profiles[0].contacts[${index}]`;
    if (
      !row.name.trim() &&
      (row.email.trim() ||
        row.phone.trim() ||
        row.department?.trim() ||
        row.position?.trim() ||
        row.purposes?.length ||
        row.primaryFor?.length ||
        row.socialAccounts?.length)
    ) {
      problems[path] = ['请填写联系人姓名'];
    }
    const seenAccounts = new Set<string>();
    for (const [accountIndex, social] of (row.socialAccounts ?? []).entries()) {
      const socialPath = `${path}.socialAccounts[${accountIndex}]`;
      const platform = social.platform.trim();
      const account = social.account.trim();
      const key = JSON.stringify([platform.toLowerCase(), account]);
      if (!platform || !account) problems[socialPath] = ['平台与账号需要成对填写；不需要的行请移除'];
      else if (seenAccounts.has(key)) problems[socialPath] = ['此平台与账号已经填写'];
      seenAccounts.add(key);
    }
    for (const purpose of row.primaryFor ?? []) {
      if (!(row.purposes ?? []).includes(purpose)) problems[path] = ['主要联系用途需要先选为联系用途'];
      if (primary.has(purpose)) problems[path] = [`${contactPurposeLabels[purpose]}已指名其他主要联系人`];
      primary.add(purpose);
    }
  }
  return problems;
}

/**
 * 修订号建议值：已取回的资料修订里最大的修订号 + 1，没有为 1。只省一次翻册，连续性由服务端判。取最大而不借
 * suggestedNextRevision：那份共用规则吃的是「每个对象一行最新修订」的目录列表，这里拿到的是整条修订链。
 */
export function suggestedProfileRevision(
  revisions: readonly LegalEntityProfileRevisionRecord[] | null,
  legalEntityId: string,
): number {
  const id = legalEntityId.trim();
  const latest = (revisions ?? [])
    .filter((row) => row.legalEntityId === id)
    .reduce((highest, row) => Math.max(highest, row.revision), 0);
  return latest + 1;
}

/**
 * 排着的那一版：登了、还没到生效时间，版本号又比此刻有效的大，到了日子就由它取代现在这一版；没有为 null。任一时刻有效的是到了
 * 时间的里版本号最大的，所以在它之前再登一版，会把它整个顶掉（往来单位的 waitingBusinessPartyProfile 同一条规则）。
 */
export function waitingProfileRevision(
  revisions: readonly LegalEntityProfileRevisionRecord[] | null,
  effectiveRevision: number | undefined,
  at: number,
): LegalEntityProfileRevisionRecord | null {
  return (revisions ?? []).reduce<LegalEntityProfileRevisionRecord | null>(
    (latest, row) => (row.revision > (latest?.revision ?? effectiveRevision ?? 0) && Date.parse(row.effectiveFrom) > at ? row : latest),
    null,
  );
}

export type LegalEntityProfileStatusTone = 'good' | 'info' | 'warn' | 'bad' | 'muted';

export interface LegalEntityProfileStatus {
  label: string;
  tone: LegalEntityProfileStatusTone;
  description: string;
}

/**
 * 资料状态的词与一句说明，词照 company-subject-ux spec「统一用语」：可开票 / 缺开票抬头 / 暂无生效资料 / 主体未生效 / 主体已停用。
 * 缺开票抬头是明确的非成功——开立方据此拒开，这里不拿默认值补齐，说明句直接说后果。
 */
export function legalEntityProfileStatusOf(
  resolution: Pick<LegalEntityProfileResolutionResponseBody, 'outcome' | 'incompleteCause' | 'effectiveRevision'>,
): LegalEntityProfileStatus {
  if (resolution.outcome === 'RESOLVED') {
    if (resolution.effectiveRevision === undefined) {
      return { label: '状态未识别', tone: 'bad', description: '查询结果没有返回当前生效的资料版本。' };
    }
    return {
      label: '可开票',
      tone: 'good',
      description: '当前有生效资料且开票资料齐全。',
    };
  }
  if (resolution.outcome === 'PROFILE_INCOMPLETE') {
    if (resolution.incompleteCause === 'NO_EFFECTIVE_REVISION') {
      return { label: '暂无生效资料', tone: 'warn', description: '这个日期没有生效的资料。' };
    }
    if (resolution.incompleteCause === 'NO_INVOICING_DETAILS') {
      if (resolution.effectiveRevision === undefined) {
        return { label: '状态未识别', tone: 'bad', description: '缺开票抬头的查询结果没有返回对应的生效版本。' };
      }
      return { label: '缺开票抬头', tone: 'warn', description: '请在当前资料中补充主抬头，生效后方可用于开票。' };
    }
    return { label: '状态未识别', tone: 'bad', description: '资料查询没有返回可识别的缺失原因。' };
  }
  if (resolution.outcome === 'LEGAL_ENTITY_NOT_EFFECTIVE') {
    return { label: '主体未生效', tone: 'info', description: '公司主体在这个日期还没有生效。' };
  }
  if (resolution.outcome === 'LEGAL_ENTITY_DEACTIVATED') {
    return { label: '主体已停用', tone: 'muted', description: '公司主体已停用，不能再用于签约或开票。' };
  }
  if (resolution.outcome === 'LEGAL_ENTITY_NOT_REGISTERED') {
    return { label: '主体不在册', tone: 'bad', description: '当前租户没有登记这个公司主体。' };
  }
  return { label: '状态未识别', tone: 'bad', description: '读取结果包含无法识别的资料状态。' };
}

/** 资料层（监管登记号）的类型候选：目录里 layer 为 PROFILE 且国家 = 注册地址国家的类型，显目录译名；已停用的照列、括注。 */
export function profileTaxTypeOptions(
  types: readonly RegistrationNumberTypeRecord[],
  country: string,
): { value: string; label: string }[] {
  const code = country.trim();
  return types
    .filter((type) => type.layer === 'PROFILE' && type.countryCode === code)
    .map((type) => ({
      value: type.typeCode,
      label: `${type.typeName}${type.deactivatedAt !== undefined ? '（已停用）' : ''}`,
    }));
}

/**
 * 按时点解析要问的时刻：留空即「此刻」（取自调用方给的 now），填了就按操作者时区把墙钟换成 RFC 3339；换不出来交 null，
 * 由调用方拦着不发请求。
 */
export function resolutionInstantOf(wallTime: string, timeZone: string, now: Date): string | null {
  if (wallTime.trim() === '') return now.toISOString();
  return wallTimeToRfc3339(wallTime, timeZone);
}

export function representativeLabel(kind: string): string {
  return kind === 'LEGAL_REPRESENTATIVE' ? '法定代表人' : kind === 'RESPONSIBLE_PERSON' ? '登记负责人' : kind;
}

/**
 * 抬头语言的常用候选（BCP 47）：跨境单据常见的四种。别的标签可手填，是不是 BCP 47 的形状由服务端判、在不在注册表里
 * 谁都不判（ADR-0359 决定四）。显示时经 languageTagLabel 译成「简体中文（zh-Hans）」，译不出原样显标签。
 */
export const invoiceTitleLanguageOptions: readonly { value: string; label: string }[] = [
  { value: 'zh-Hans', label: '简体中文（zh-Hans）' },
  { value: 'zh-Hant', label: '繁体中文（zh-Hant）' },
  { value: 'en', label: '英语（en）' },
  { value: 'ja', label: '日语（ja）' },
];

export function languageTagLabel(tag: string): string {
  const key = tag.trim().toLowerCase();
  return invoiceTitleLanguageOptions.find((option) => option.value.toLowerCase() === key)?.label ?? tag.trim();
}

export interface InvoiceTitleRow {
  /** BCP 47 语言标签；主抬头没标语言时是空串，读出显「—」。 */
  language: string;
  title: string;
  /** 主抬头——「可开票」的判据只看它（ADR-0359 决定四）。 */
  primary: boolean;
}

/**
 * 读出里的开票抬头清单（票 company-subject-ux/12 第 2 条）：一种语言一行，主抬头排第一，其余照登记次序。主抬头与其他
 * 语言的抬头此前分两格、两种排法，其实是同一类内容；并成一张清单后读的人只看「语言 → 抬头」。没登记开票资料即空表。
 */
export function invoiceTitleRowsOf(
  content: Pick<LegalEntityProfileContent, 'invoicingRegistered' | 'invoiceTitle' | 'invoiceTitleLanguage' | 'invoiceTitles'>,
): InvoiceTitleRow[] {
  if (!content.invoicingRegistered) return [];
  const primary: InvoiceTitleRow[] = content.invoiceTitle
    ? [{ language: content.invoiceTitleLanguage ?? '', title: content.invoiceTitle, primary: true }]
    : [];
  return [...primary, ...(content.invoiceTitles ?? []).map((row) => ({ language: row.language, title: row.title, primary: false }))];
}

/**
 * 收款账户一行折成载荷：各格去首尾空白，可缺的格空着即键缺席；整行空着交 undefined 不送。必填格空着照送空串——
 * 缺项判读（legalEntityProfileMissingFields）在送之前就会点名拦下，这里不替它判。
 */
function bankAccountPayload(row: BankAccountDraft): LegalEntityBankAccountRecord | undefined {
  const { defaultForCurrency, ...texts } = row;
  const value = Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, text.trim()])) as typeof texts;
  // 整行空着不送；只勾了「默认」别的都没填，也是空行。
  if (Object.values(value).every((text) => text === '')) return undefined;
  const account: LegalEntityBankAccountRecord = {
    holderName: value.holderName,
    bankName: value.bankName,
    accountNumber: value.accountNumber,
    currency: value.currency,
  };
  if (value.label) account.label = value.label;
  if (value.swiftCode) account.swiftCode = value.swiftCode;
  if (value.bankAddress) account.bankAddress = value.bankAddress;
  if (value.note) account.note = value.note;
  if (value.clearingCode) account.clearingCode = value.clearingCode;
  if (value.intermediaryBankName) account.intermediaryBankName = value.intermediaryBankName;
  if (value.intermediarySwiftCode) account.intermediarySwiftCode = value.intermediarySwiftCode;
  if (defaultForCurrency) account.defaultForCurrency = true;
  return account;
}

/** 一个地址折成载荷：国家、各行与单列的三格全空才算没给，填了一部分照带，缺的由服务端点名。 */
function addressPayload(country: string, lines: string, city = '', subdivision = '', postalCode = ''): RegisteredAddressRecord | undefined {
  const value: RegisteredAddressRecord = {
    country: country.trim(),
    lines: lines
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
  };
  if (city.trim()) value.city = city.trim();
  if (subdivision.trim()) value.subdivision = subdivision.trim();
  if (postalCode.trim()) value.postalCode = postalCode.trim();
  return value.country || value.lines.length || value.city || value.subdivision || value.postalCode ? value : undefined;
}

/** 地址上单列的三格拼成的一行：城市、省州、邮编，空的不占位；三格都没填是空串。 */
export function addressLocalityLine(address: Pick<RegisteredAddressRecord, 'city' | 'subdivision' | 'postalCode'>): string {
  return [address.city, address.subdivision, address.postalCode].map((part) => (part ?? '').trim()).filter(Boolean).join(' ');
}

/** 没有地址显「—」（spec「统一用语」的空值规则）：空值不是结论句，不配一句话。只给 title 与对比用；读出按行走 addressLinesOf。 */
export function addressText(address?: RegisteredAddressRecord): string {
  return address ? [address.country, ...address.lines, addressLocalityLine(address)].filter(Boolean).join(' · ') : '—';
}

/**
 * 读出里逐行显示的地址行：地址按行录入（addressPayload 按换行拆），就按行显，不再用「 · 」串成一段——串起来的一段折到
 * 两三行后，眼睛得在点和括号里找断句。空行与首尾空白剔掉（录入时裁过，旧数据与批量导入的未必）。国家不在这里：
 * 它经基础数据译名（CountryLabel 是 React 件）、由读出件另作末行。
 */
export function addressLinesOf(address: RegisteredAddressRecord): string[] {
  // 单列的城市、省州、邮编排在街道行之后、国家之前，另成一行。
  return [...address.lines.map((line) => line.trim()), addressLocalityLine(address)].filter((line) => line !== '');
}

/**
 * 地址整段复制出去的文字（票 company-subject-ux/14）：录入的行各占一行，国家译名作末行——与读出一行一行对得上，贴进
 * 别处仍是一份能用的地址。国家译名由调用方按基础数据查好传进来，这里不碰名表；空译名就不带末行。
 */
export function addressCopyText(address: RegisteredAddressRecord, countryName: string): string {
  return [...addressLinesOf(address), ...(countryName ? [countryName] : [])].join('\n');
}

export interface ReadoutTextSegment {
  text: string;
  /** 真即这一段不许在内部折行：前一个字 + 一组全角括号。 */
  glue: boolean;
}

const FULLWIDTH_OPENERS = '（［【「『《〈〔｛';
const FULLWIDTH_CLOSERS = '）］】」』》〉〕｝';

/**
 * 读出文字的折行分段（票 company-subject-ux/12 第 4 条）：全角开括号连同它前面一个字和到闭括号为止的一组，归成不许内部
 * 折行的一段。浏览器按 UAX #14 在「司」与「（」之间折行，折下去的那行以全角「（」开头，而「（」的字形靠右半格、左半格
 * 是空白，看着像悬挂缩进。`text-spacing-trim` / `hanging-punctuation` 都没用——微软雅黑与文泉驿都不带 halt 特性，
 * 实测行首「（」的进距一点没收；`word-break: keep-all` 也拦不住「字（」之间的折点。把前一个字粘进去，折点只能落在更前面，
 * 行首就不会是「（」。相邻两组（「（上海）（演示）」）并成一段；文字以开括号起头则这一组自成一段。不插零宽字符：
 * 户名、账号要被复制去付款系统，看不见的字符会跟着走。
 */
export function glueBracketGroups(text: string): ReadoutTextSegment[] {
  const segments: ReadoutTextSegment[] = [];
  let plain = '';
  for (let index = 0; index < text.length; index += 1) {
    const kind = FULLWIDTH_OPENERS.indexOf(text[index]);
    if (kind < 0) {
      plain += text[index];
      continue;
    }
    const closer = text.indexOf(FULLWIDTH_CLOSERS[kind], index + 1);
    const end = closer < 0 ? text.length - 1 : closer;
    const group = text.slice(index, end + 1);
    const previous = segments[segments.length - 1];
    if (plain === '' && previous?.glue) {
      previous.text += group;
    } else if (plain === '') {
      segments.push({ text: group, glue: true });
    } else {
      const head = plain.slice(0, -1);
      if (head !== '') segments.push({ text: head, glue: false });
      segments.push({ text: plain.slice(-1) + group, glue: true });
    }
    plain = '';
    index = end;
  }
  if (plain !== '') segments.push({ text: plain, glue: false });
  return segments;
}

export function legalEntityContactCountOf(resolution: LegalEntityProfileResolutionResponseBody | undefined): number | undefined {
  if (!resolution || !resolution.effectiveRevision) return undefined;
  if (resolution.outcome === 'RESOLVED' ||
      (resolution.outcome === 'PROFILE_INCOMPLETE' && resolution.incompleteCause === 'NO_INVOICING_DETAILS')) {
    return resolution.effectiveRevision.contacts.length;
  }
  return undefined;
}

export interface ProfileMaintenanceNote {
  kind: 'expired' | 'soon' | 'representative' | 'bank' | 'contact' | 'primary';
  title: string;
  detail?: string;
  action: '核对' | '补充' | '添加' | '指定';
  edit: ProfileEditRequest;
}

export function profileMaintenanceNotes(
  content: LegalEntityProfileContent,
  /** 给了今天的日历日才提证照到期；typeNameOf 把类型码译成目录里的名字，不给按码显。 */
  validity?: { today: string; typeNameOf?: (row: TaxRegistrationNumberRecord) => string },
): ProfileMaintenanceNote[] {
  const notes: ProfileMaintenanceNote[] = [];
  if (validity) {
    for (const { row, state } of validityReminders(content.taxRegistrationNumbers, validity.today)) {
      // 提醒按到期日排序，编辑表单仍用原登记顺序。
      const index = content.taxRegistrationNumbers.indexOf(row);
      notes.push({
        kind: state.kind,
        title: `${validity.typeNameOf?.(row) ?? row.typeCode} · ${validityNote(state)}`,
        detail: `${row.number}\n有效期至 ${row.validUntil}`,
        action: '核对',
        edit: { section: 'invoicing', focus: { row: index, path: `profiles[0].taxRegistrationNumbers[${index}].validUntil` } },
      });
    }
  }
  if (!content.representative) {
    notes.push({
      kind: 'representative', title: '法定代表人或负责人', action: '补充',
      edit: { section: 'representativeAndAddresses', focus: { path: 'profiles[0].representative' } },
    });
  }
  if (!content.bankAccounts?.length) {
    notes.push({
      kind: 'bank', title: '收款账户', detail: '未登记时，单据不显示收款信息。', action: '添加',
      edit: { section: 'bankAccounts', addRow: true },
    });
  }
  if (!content.contacts.length) {
    notes.push({ kind: 'contact', title: '业务联系人', action: '添加', edit: { section: 'contacts', addRow: true } });
  } else if (!content.contacts.some((row) => row.email || row.phone || row.socialAccounts?.length)) {
    notes.push({
      kind: 'contact', title: '联系人信息', detail: '可填写电话、邮箱或社交账号。', action: '补充',
      edit: { section: 'contacts', focus: { row: 0, path: 'profiles[0].contacts[0].email' } },
    });
  }
  const purposes = new Set(content.contacts.flatMap((row) => row.purposes ?? []));
  for (const purpose of purposes) {
    if (content.contacts.some((row) => row.primaryFor?.includes(purpose))) continue;
    const index = content.contacts.findIndex((row) => row.purposes?.includes(purpose));
    notes.push({
      kind: 'primary', title: `${contactPurposeLabels[purpose] ?? purpose}主要联系人`, action: '指定',
      edit: { section: 'contacts', focus: { row: index, path: `profiles[0].contacts[${index}].primaryFor.${purpose}` } },
    });
  }
  return notes;
}

/**
 * 表单打开时的草稿：基于一版已登记的内容（当前生效的那一版，或操作者另选的）预填内容格；来源单据、生效时间与版本号
 * 不沿用——那三格说的是「这一次更新」，不是资料内容。没有基线就是空白草稿。
 */
export function legalEntityProfileDraftBasedOn(
  legalEntityId: string,
  base: LegalEntityProfileContent | null,
): LegalEntityProfileDraft {
  const empty = emptyLegalEntityProfileDraft(legalEntityId);
  return base === null ? empty : { ...empty, ...profileDraftContentOf(base) };
}

/**
 * 草稿折成资料内容的形状，给保存前的差异预览与当前生效版比（compareLegalEntityProfiles）。经载荷折一遍而不直接读草稿：
 * 预览要说的是「将要送上去的」，去空白、空行不送、半空的联系人行丢掉，都与载荷一致；开票抬头缺席即这一版不带开票资料，
 * 与服务端对载荷的读法同一条。版本号、来源单据与生效时间不参与比较，照载荷带着只为凑齐形状。
 */
export function profileComparisonContentOf(draft: LegalEntityProfileDraft, timeZone: string): LegalEntityProfileContent {
  const item = legalEntityProfilePayloadOf(draft, timeZone).profiles[0];
  const content: LegalEntityProfileContent = {
    revision: item.revision ?? 0,
    basis: item.basis,
    effectiveFrom: item.effectiveFrom ?? '',
    registeredAddress: item.registeredAddress ?? { country: '', lines: [] },
    taxRegistrationNumbers: item.taxRegistrationNumbers ?? [],
    invoicingRegistered: item.invoiceTitle !== undefined,
    contacts: item.contacts ?? [],
  };
  if (item.invoiceTitle !== undefined) content.invoiceTitle = item.invoiceTitle;
  if (item.invoiceTitleLanguage !== undefined) content.invoiceTitleLanguage = item.invoiceTitleLanguage;
  if (item.invoiceTitles) content.invoiceTitles = item.invoiceTitles;
  if (item.bankAccounts) content.bankAccounts = item.bankAccounts;
  if (item.representative) content.representative = item.representative;
  if (item.officeAddress) content.officeAddress = item.officeAddress;
  if (item.correspondenceAddress) content.correspondenceAddress = item.correspondenceAddress;
  if (item.channels) content.channels = item.channels;
  if (item.companyFacts) content.companyFacts = item.companyFacts;
  if (item.logo) content.logo = item.logo;
  return content;
}

export function profileDraftContentOf(
  content: LegalEntityProfileContent,
): Omit<LegalEntityProfileDraft, 'legalEntityId' | 'revision' | 'basis' | 'effectiveFrom'> {
  return {
    addressCountry: content.registeredAddress.country,
    addressLines: content.registeredAddress.lines.join('\n'),
    invoiceTitle: content.invoicingRegistered ? (content.invoiceTitle ?? '') : '',
    invoiceTitleLanguage: content.invoicingRegistered ? (content.invoiceTitleLanguage ?? '') : '',
    invoiceTitles: content.invoicingRegistered ? (content.invoiceTitles ?? []).map((row) => ({ ...row })) : [],
    taxNumbers: content.taxRegistrationNumbers.map((row) => ({
      country: row.countryCode ?? '',
      typeCode: row.typeCode,
      number: row.number,
      validUntil: row.validUntil ?? '',
    })),
    bankAccounts: (content.bankAccounts ?? []).map((row) => ({
      label: row.label ?? '',
      holderName: row.holderName,
      bankName: row.bankName,
      accountNumber: row.accountNumber,
      swiftCode: row.swiftCode ?? '',
      bankAddress: row.bankAddress ?? '',
      currency: row.currency,
      note: row.note ?? '',
      clearingCode: row.clearingCode ?? '',
      intermediaryBankName: row.intermediaryBankName ?? '',
      intermediarySwiftCode: row.intermediarySwiftCode ?? '',
      defaultForCurrency: row.defaultForCurrency === true,
    })),
    contacts: content.contacts.map((row) => ({
      ...row,
      email: row.email ?? '',
      phone: row.phone ?? '',
      purposes: [...(row.purposes ?? [])],
      primaryFor: [...(row.primaryFor ?? [])],
      socialAccounts: row.socialAccounts?.map((account) => ({ ...account })),
    })),
    representativeKind: content.representative?.kind ?? '',
    representativeName: content.representative?.name ?? '',
    officeCountry: content.officeAddress?.country ?? '',
    officeLines: content.officeAddress?.lines.join('\n') ?? '',
    correspondenceCountry: content.correspondenceAddress?.country ?? '',
    correspondenceLines: content.correspondenceAddress?.lines.join('\n') ?? '',
    companyPhone: content.channels?.phone ?? '',
    companyEmail: content.channels?.email ?? '',
    companyWebsite: content.channels?.website ?? '',
    addressCity: content.registeredAddress.city ?? '',
    addressSubdivision: content.registeredAddress.subdivision ?? '',
    addressPostalCode: content.registeredAddress.postalCode ?? '',
    officeCity: content.officeAddress?.city ?? '',
    officeSubdivision: content.officeAddress?.subdivision ?? '',
    officePostalCode: content.officeAddress?.postalCode ?? '',
    correspondenceCity: content.correspondenceAddress?.city ?? '',
    correspondenceSubdivision: content.correspondenceAddress?.subdivision ?? '',
    correspondencePostalCode: content.correspondenceAddress?.postalCode ?? '',
    commonName: content.companyFacts?.commonName ?? '',
    englishName: content.companyFacts?.englishName ?? '',
    legalForm: content.companyFacts?.legalForm ?? '',
    incorporationDate: content.companyFacts?.incorporationDate ?? '',
    capitalAmount: content.companyFacts?.registeredCapital?.amount ?? '',
    capitalCurrency: content.companyFacts?.registeredCapital?.currency ?? '',
    parentLegalEntityId: content.companyFacts?.parentLegalEntityId ?? '',
    logo: content.logo ? { ...content.logo } : null,
  };
}
