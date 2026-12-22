// 往来单位资料（ADR-0369）的表单纯逻辑：草稿 → 载荷、必填未填、本地编码层问题、修订号建议与「基于此刻有效的一版」预填。
// 资料各项的形状与法人资料一样，所以草稿就是法人资料那一份（LegalEntityProfileDraft）外加其他语言名称，字段组件也共用
// （LegalEntityProfileFields）；这里只做两处不同：主体是往来单位、不带法定代表人，注册地址可缺。全部是纯函数，node:test 钉着。
//
// 不裁领域门：往来单位在不在册、是不是我方公司、注册地址国家对不对得上、号合不合目录，一律送上去由服务端答。

import type { ApiResult } from '../catalogue-api';
import type {
  BusinessPartyProfileRevisionListResponseBody,
  BusinessPartyProfileRevisionRecord,
  LegalEntityProfileContent,
  LocalizedPartyNameRecord,
} from './api';
import type { RegistrationNumberTypeNameOf } from './legal-entity-identity';
import {
  emptyLegalEntityProfileDraft,
  languageTagLabel,
  legalEntityProfileLocalProblems,
  legalEntityProfileMissingFields,
  legalEntityProfilePayloadOf,
  profileComparisonContentOf,
  profileDraftContentOf,
  type LegalEntityProfileDraft,
  type LegalEntityProfileItem,
  type ProfileMissingField,
} from './legal-entity-profile';
import {
  compareLegalEntityProfiles,
  type ProfileChangeKind,
  type ProfileComparison,
  type ProfileFieldChange,
} from './legal-entity-profile-history';
import { profileSectionBasisOf } from './legal-entity-profile-sections';
import { labelOf, orderedServiceCategories, partyServiceCategoryLabels } from './presentation';

/** 法人资料草稿的那一份（legalEntityId 一格不用，留空）外加往来单位编码、其他语言名称与服务类型。 */
export interface BusinessPartyProfileDraft extends LegalEntityProfileDraft {
  partyId: string;
  names: LocalizedPartyNameRecord[];
  serviceCategories: string[];
}

export type BusinessPartyProfileItem = Omit<LegalEntityProfileItem, 'legalEntityId' | 'representative' | 'companyFacts'> & {
  commonName?: string;
  partyId: string;
  names?: LocalizedPartyNameRecord[];
  serviceCategories?: string[];
};

export interface BusinessPartyProfilePayload {
  profiles: BusinessPartyProfileItem[];
}

export function emptyBusinessPartyProfileDraft(partyId: string): BusinessPartyProfileDraft {
  return { ...emptyLegalEntityProfileDraft(''), partyId, names: [], serviceCategories: [] };
}

/**
 * 草稿 → 载荷：内容各格照法人资料的编码（去空白、空行不送、可缺即缺席），再换主体格、去掉法定代表人，带上其他语言名称（整行空着
 * 不送，填了一半照送，由服务端点名）与服务类型（照词表次序，一项没勾即缺席）。
 */
export function businessPartyProfilePayloadOf(draft: BusinessPartyProfileDraft, timeZone: string): BusinessPartyProfilePayload {
  // 常用名属于本版本，法定名称仍由单位身份登记维护。
  const {
    legalEntityId: _subject,
    representative: _representative,
    companyFacts: _companyFacts,
    ...content
  } = legalEntityProfilePayloadOf(draft, timeZone).profiles[0];
  const item: BusinessPartyProfileItem = { partyId: draft.partyId.trim(), ...content };
  if (draft.commonName.trim()) item.commonName = draft.commonName.trim();
  const names = draft.names
    .map((row) => ({ language: row.language.trim(), name: row.name.trim() }))
    .filter((row) => row.language !== '' || row.name !== '');
  if (names.length > 0) item.names = names;
  const serviceCategories = orderedServiceCategories(draft.serviceCategories);
  if (serviceCategories.length > 0) item.serviceCategories = serviceCategories;
  return { profiles: [item] };
}

/** 必填未填：法人资料那一份去掉注册地址两格——往来单位资料的注册地址可缺。 */
export function businessPartyProfileMissingFields(draft: BusinessPartyProfileDraft): ProfileMissingField[] {
  return legalEntityProfileMissingFields(draft, '来源单据').filter((field) => !field.path.startsWith('profiles[0].registeredAddress'));
}

/** 本地编码层问题：法人资料那几条，外加其他语言名称成对、语言不重复。 */
export function businessPartyProfileLocalProblems(draft: BusinessPartyProfileDraft, timeZone: string): Record<string, string[]> {
  const problems = legalEntityProfileLocalProblems(draft, timeZone);
  const common = 'profiles[0].companyFacts.commonName';
  if (problems[common]) {
    problems['profiles[0].commonName'] = problems[common];
    delete problems[common];
  }
  // 注册地址在法人资料里是必填（缺项清单管它），这里可缺，就与办公、通信地址同一条：国家与地址行要么都填、要么都空。
  if (Boolean(draft.addressCountry.trim()) !== Boolean(draft.addressLines.trim())) {
    problems['profiles[0].registeredAddress'] = ['国家 / 地区与地址需要一起填写'];
  }
  const seen = new Set<string>();
  draft.names.forEach((row, index) => {
    const language = row.language.trim();
    const name = row.name.trim();
    const path = `profiles[0].names[${index}]`;
    if (!language || !name) {
      if (language || name) problems[path] = ['语言与名称需要成对填写；不需要的行请移除'];
      return;
    }
    if (seen.has(language.toLowerCase())) problems[path] = ['此语言已经填写'];
    seen.add(language.toLowerCase());
  });
  return problems;
}

/** 修订号建议值：已取回的修订里最大的 + 1，没有为 1。连续性由服务端判。 */
export function suggestedBusinessPartyProfileRevision(revisions: readonly BusinessPartyProfileRevisionRecord[] | null): number {
  return (revisions ?? []).reduce((highest, row) => Math.max(highest, row.revision), 0) + 1;
}

/** 此刻有效的那一笔：服务端答的修订号对上的那一行；没有一笔生效、或答复里找不到为 null。 */
export function effectiveBusinessPartyProfile(
  body: BusinessPartyProfileRevisionListResponseBody,
): BusinessPartyProfileRevisionRecord | null {
  if (body.effectiveRevision === undefined) return null;
  return body.revisions.find((row) => row.revision === body.effectiveRevision) ?? null;
}

/**
 * 排着的那一版：登了、还没到生效时间，版本号又比此刻有效的大，到了日子就由它取代现在这一版；没有为 null。任一时刻有效的是到了
 * 时间的里版本号最大的，所以在它之前再登一版，会把它整个顶掉。
 */
export function waitingBusinessPartyProfile(
  body: Pick<BusinessPartyProfileRevisionListResponseBody, 'revisions' | 'effectiveRevision'>,
): BusinessPartyProfileRevisionRecord | null {
  return body.revisions.reduce<BusinessPartyProfileRevisionRecord | null>(
    (latest, row) => (row.revision > (latest?.revision ?? body.effectiveRevision ?? 0) ? row : latest),
    null,
  );
}

/**
 * 抬头名称下那一行：此刻有效资料里的其他语言名称。有英文取英文——对外单据与海外往来最常用；没有就取登记的第一个；没有为 null。
 */
export function otherLanguageNameOf(record: Pick<BusinessPartyProfileRevisionRecord, 'names'> | null): string | null {
  const names = (record?.names ?? []).filter((row) => row.name.trim() !== '');
  if (names.length === 0) return null;
  const english = names.find((row) => /^en(-|$)/i.test(row.language.trim()));
  return (english ?? names[0]).name;
}

/**
 * 客户缺联系人提示的判据：此刻持有客户角色，此刻有效的资料里却一位联系人都没有（没有资料也算）。只是提示——下单与对账要找得到
 * 人；不拦任何操作，也不替租户定几位才够。
 */
export function customerLacksContacts(
  roles: readonly string[],
  record: Pick<BusinessPartyProfileRevisionRecord, 'contacts'> | null,
): boolean {
  return roles.includes('CUSTOMER') && (record?.contacts ?? []).length === 0;
}

/**
 * 头部事实「资料」那一格。读到了却没有生效版时分开说「尚无生效版本」（登过、都在未来生效）与「未登记」；还在读是「…」，读不到
 * 是「读不到」——不拿「未登记」冒充，那会让人以为对方真没登资料。
 */
export function businessPartyProfileVersionFact(
  answer: ApiResult<BusinessPartyProfileRevisionListResponseBody> | null,
  partyId: string,
): string {
  if (answer === null) return '…';
  if (answer.kind !== 'outcome') return '读不到';
  if (answer.body.partyId !== partyId) return '…';
  const effective = effectiveBusinessPartyProfile(answer.body);
  if (effective) return `第 ${effective.revision} 版`;
  return answer.body.revisions.length > 0 ? '尚无生效版本' : '未登记';
}

/**
 * 读出几处共用的资料状态：还在读或读不到只给一句灰字；读到了却没有生效的一版是空状态（登过、都在未来生效的另说一句）；
 * 有生效版就交出那一版。别家的答复（换行时上一家的还没换掉）当作还在读。对象页的读出与工作台右栏各签都从这里判。
 */
export type BusinessPartyProfileState =
  | { kind: 'note'; text: string }
  | { kind: 'empty'; scheduled: boolean; body: BusinessPartyProfileRevisionListResponseBody }
  | { kind: 'present'; record: BusinessPartyProfileRevisionRecord; body: BusinessPartyProfileRevisionListResponseBody };

export function businessPartyProfileStateOf(
  answer: ApiResult<BusinessPartyProfileRevisionListResponseBody> | null,
  partyId: string,
): BusinessPartyProfileState {
  if (answer === null) return { kind: 'note', text: '正在读取资料…' };
  if (answer.kind !== 'outcome') return { kind: 'note', text: '资料暂时读不到，稍后刷新再看。' };
  if (answer.body.partyId !== partyId) return { kind: 'note', text: '正在读取资料…' };
  const record = effectiveBusinessPartyProfile(answer.body);
  if (record) return { kind: 'present', record, body: answer.body };
  return { kind: 'empty', scheduled: answer.body.revisions.length > 0, body: answer.body };
}

/** 资料空着时那一块的话：一句标题，下面几行说空在哪、下一步去哪。 */
export interface ProfileEmptyNote {
  title: string;
  lines: string[];
}

/** 客户有资料却没有联系人时的那句提示（判据 customerLacksContacts）。 */
export const customerWithoutContactsLine = '这家单位是客户，资料里还没有联系人；建议登记一位，下单和对账时找得到人。';

/**
 * 登过停用的往来单位资料空着时说的那一句：登记册不再收它新的一版资料（identity-write-entries.ts 的 identityTakesRevisions 为假），
 * 「在『更新资料』里登记」对它是假话，入口也不摆。说「已登记停用」而不说「已停用」：停用时点还没到的同样不收。
 */
export const profileClosedLine = '这家单位已登记停用，不再收新的资料。';

/**
 * 「概要」里资料空着：没登过与登过却都在未来生效分开说；是客户再补一句建议。`takesRevisions` 为假（登过停用）时去处换成
 * profileClosedLine，建议也不提——登不了的事不建议。
 */
export function profileSummaryEmptyNoteOf(scheduled: boolean, roles: readonly string[], takesRevisions: boolean): ProfileEmptyNote {
  const title = scheduled ? '还没有生效的资料' : '还没有登记资料';
  if (!takesRevisions) return { title, lines: scheduled ? ['已登记的版本都在未来生效。', profileClosedLine] : [profileClosedLine] };
  return {
    title,
    lines: [
      scheduled ? '已登记的版本都在未来生效。' : '联系人、地址、税号与收款账户都在「更新资料」里登记。',
      ...(customerLacksContacts(roles, null) ? ['这家单位是客户，建议登记一位联系人，下单和对账时找得到人。'] : []),
    ],
  };
}

/**
 * 「联系人」里一位都没有。登过却都还没生效的说去处（就地加会顶掉等着生效的那一版，PartyPanelCards.tsx 的 ContactEditing）；登过
 * 停用的（`takesRevisions` 为假）换成 profileClosedLine。
 */
export function profileContactsEmptyNoteOf(
  state: Exclude<BusinessPartyProfileState, { kind: 'note' }>,
  takesRevisions: boolean,
): ProfileEmptyNote {
  const scheduled = state.kind === 'empty' && state.scheduled;
  return {
    title: scheduled ? '还没有生效的资料' : '还没有联系人',
    lines: [!takesRevisions ? profileClosedLine : scheduled ? '已登记的版本都在未来生效，要改请用「更新资料」。' : '商务、运营、财务、法务各找谁，登在这里。'],
  };
}

/** 「资料版本」里一版都没有；登过停用的不再说「登记后」。 */
export function profileVersionsEmptyNoteOf(takesRevisions: boolean): ProfileEmptyNote {
  return { title: '还没有登记资料', lines: [takesRevisions ? '登记后每一版都列在这里，旧版本不会被覆盖。' : profileClosedLine] };
}

/** 往来单位的修订折成法人资料内容的形状，好借法人资料的预填折算与保存前的比较：注册地址缺席折成空的。 */
export function businessPartyProfileContentOf(record: BusinessPartyProfileRevisionRecord): LegalEntityProfileContent {
  return {
    companyFacts: record.commonName ? { commonName: record.commonName } : undefined,
    logo: record.logo,
    revision: record.revision,
    basis: record.basis,
    effectiveFrom: record.effectiveFrom,
    registeredAddress: record.registeredAddress ?? { country: '', lines: [] },
    taxRegistrationNumbers: record.taxRegistrationNumbers,
    invoicingRegistered: record.invoicingRegistered,
    invoiceTitle: record.invoiceTitle,
    invoiceTitleLanguage: record.invoiceTitleLanguage,
    invoiceTitles: record.invoiceTitles,
    contacts: record.contacts,
    officeAddress: record.officeAddress,
    correspondenceAddress: record.correspondenceAddress,
    bankAccounts: record.bankAccounts,
    channels: record.channels,
  };
}

/**
 * 表单打开时的草稿：基于此刻有效的那一版预填内容格；来源单据、生效时间与版本号不沿用——那三格说的是「这一次更新」。没有基线
 * 就是空白草稿。
 */
export function businessPartyProfileDraftBasedOn(
  partyId: string,
  base: BusinessPartyProfileRevisionRecord | null,
): BusinessPartyProfileDraft {
  const empty = emptyBusinessPartyProfileDraft(partyId);
  if (base === null) return empty;
  return {
    ...empty,
    ...profileDraftContentOf(businessPartyProfileContentOf(base)),
    names: (base.names ?? []).map((row) => ({ ...row })),
    serviceCategories: [...(base.serviceCategories ?? [])],
  };
}

/**
 * 其他语言名称的改动，一种语言一行：语言是键（服务端也按语言判重复、不分大小写），换了语言是一移除一新增，名称变了才是修改。
 * 法人资料没有这一格，借来的那份比较（compareLegalEntityProfiles）不管它。
 */
function otherLanguageNameChanges(
  before: readonly LocalizedPartyNameRecord[],
  after: readonly LocalizedPartyNameRecord[],
): ProfileFieldChange[] {
  const keyed = (rows: readonly LocalizedPartyNameRecord[]) =>
    new Map(rows.filter((row) => row.language.trim() !== '').map((row) => [row.language.trim().toLowerCase(), row] as const));
  const left = keyed(before);
  const right = keyed(after);
  const changes: ProfileFieldChange[] = [];
  let sequence = 0;
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const was = left.get(key)?.name.trim() ?? '';
    const now = right.get(key)?.name.trim() ?? '';
    const kind: ProfileChangeKind = was === now ? 'unchanged' : !was ? 'added' : !now ? 'removed' : 'modified';
    changes.push({
      id: `other-language-name-${++sequence}`,
      group: '名称与地址',
      subject: '',
      detail: '',
      field: `其他语言名称 · ${languageTagLabel((right.get(key) ?? left.get(key))!.language.trim())}`,
      before: was,
      after: now,
      kind,
    });
  }
  return changes;
}

/** 服务类型在差异比较与来源单据里的组名，也是那张卡的卡名。 */
export const serviceCategoriesGroup = '服务类型';

/** 服务类型的改动，勾上或去掉的每一项一行；没动的不列——它是一组勾选，不是逐格的内容。 */
function serviceCategoryChanges(before: readonly string[], after: readonly string[], withUnchanged = false): ProfileFieldChange[] {
  const was = new Set(before);
  const now = new Set(after);
  return orderedServiceCategories([...new Set([...before, ...after])])
    .filter((code) => withUnchanged || was.has(code) !== now.has(code))
    .map((code): ProfileFieldChange => ({
      id: `service-category-${code}`,
      group: serviceCategoriesGroup,
      subject: '',
      detail: '',
      field: labelOf(partyServiceCategoryLabels, code),
      before: was.has(code) ? '已勾选' : '',
      after: now.has(code) ? '已勾选' : '',
      kind: was.has(code) === now.has(code) ? 'unchanged' : now.has(code) ? 'added' : 'removed',
    }));
}

// 两类资料共享常用名与标志。单位详情把这两格归入编辑表单的「名称与地址」。
function partyProfileFields(fields: ProfileFieldChange[]): ProfileFieldChange[] {
  return fields.flatMap(field => {
    if (field.group === '代表人信息') return [];
    if (field.group !== '公司概况') return [field];
    if (field.id !== 'common-name' && field.id !== 'logo') return [];
    return [{ ...field, group: '名称与地址', field: field.id === 'logo' ? '单位标志' : field.field }];
  });
}
const blankProfileContent: LegalEntityProfileContent = {
  revision: 0,
  basis: '',
  effectiveFrom: '',
  registeredAddress: { country: '', lines: [] },
  taxRegistrationNumbers: [],
  invoicingRegistered: false,
  contacts: [],
};

/**
 * 「资料版本」里一版相对它前一版改了什么，也是这一版的全部内容：两边都空着的项不列（那一项这两版都没登），没变的项留着、
 * 标未变化——页面缺省只显有变化的，要看全貌就连没变的一起显。before 缺席即头一版，与一份空白资料比，登了的项都是新增；
 * 「开票资料」那一格两边都有字（未登记 / 已登记），头一版没登开票时不列它，登了的照新增列、不带「未登记」那半句。
 * 排法同保存前的核对（businessPartyProfileComparisonOf）：服务类型、其他语言名称在前，内容各格借法人资料的比较。
 */
export function businessPartyProfileRevisionChangesOf(
  before: BusinessPartyProfileRevisionRecord | undefined,
  after: BusinessPartyProfileRevisionRecord,
  typeNameOf?: RegistrationNumberTypeNameOf,
): ProfileComparison {
  const comparison = compareLegalEntityProfiles(
    before ? businessPartyProfileContentOf(before) : blankProfileContent,
    businessPartyProfileContentOf(after),
    typeNameOf,
  );
  const fields = [
    ...serviceCategoryChanges(before?.serviceCategories ?? [], after.serviceCategories ?? [], true),
    ...otherLanguageNameChanges(before?.names ?? [], after.names ?? []),
    ...partyProfileFields(comparison.fields),
  ].filter((field) => field.before !== '' || field.after !== '');
  if (before) return { ...comparison, fields };
  return {
    ...comparison,
    fields: fields
      .filter((field) => field.kind !== 'unchanged')
      .map((field): ProfileFieldChange => ({ ...field, before: '', kind: 'added' })),
  };
}

/** 版本行上的那句提要：头一版说首次登记，其余说改了几项；一项没改的也说出来——那一版只换了来源单据或生效时间。 */
export function businessPartyProfileRevisionSummaryOf(first: boolean, comparison: ProfileComparison): string {
  if (first) return '首次登记';
  const changed = comparison.fields.filter((field) => field.kind !== 'unchanged').length;
  return changed === 0 ? '内容与上一版相同' : `改了 ${changed} 项`;
}

/** 比较里的项按组收拢，组照头一次出现的次序：页面一组一个小标题，「已勾选」「邮箱」这类项才读得出说的是哪一块。 */
export function profileChangesByGroup(fields: readonly ProfileFieldChange[]): { group: string; fields: ProfileFieldChange[] }[] {
  const groups: { group: string; fields: ProfileFieldChange[] }[] = [];
  for (const field of fields) {
    const found = groups.find((entry) => entry.group === field.group);
    if (found) found.fields.push(field);
    else groups.push({ group: field.group, fields: [field] });
  }
  return groups;
}

/**
 * 保存前核对用的比较（票 business-party-redesign/11）：将要送上去的内容与表单基于的那一版比。内容各格借法人资料那一份比较；
 * 服务类型与其他语言名称另比、排在最前——服务类型那张卡在最上面，其他语言名称在「名称与地址」卡的头一格。比的是将要送的那一份（经载荷折过），去空白、空行不送
 * 都已经算进去，与 businessPartyProfileChanged 判「有没有改动」用的是同一份载荷。
 */
export function businessPartyProfileComparisonOf(
  base: BusinessPartyProfileRevisionRecord,
  draft: BusinessPartyProfileDraft,
  timeZone: string,
  typeNameOf?: RegistrationNumberTypeNameOf,
): ProfileComparison {
  const comparison = compareLegalEntityProfiles(businessPartyProfileContentOf(base), profileComparisonContentOf(draft, timeZone), typeNameOf);
  const sending = businessPartyProfilePayloadOf(draft, timeZone).profiles[0];
  return {
    ...comparison,
    fields: [
      ...serviceCategoryChanges(base.serviceCategories ?? [], sending.serviceCategories ?? []),
      ...otherLanguageNameChanges(base.names ?? [], sending.names ?? []),
      ...partyProfileFields(comparison.fields),
    ],
  };
}

/** 资料表单的各张卡在差异比较里认领哪几组（compareLegalEntityProfiles 给每一项标的那个词，其他语言名称标的是卡名）。 */
const profileBasisSections = [
  { title: serviceCategoriesGroup, changeGroups: [serviceCategoriesGroup] },
  { title: '名称与地址', changeGroups: ['公司概况', '名称与地址', '地址信息', '公司联系方式'] },
  { title: '税务与开票', changeGroups: ['税务与开票'] },
  { title: '收款账户', changeGroups: ['收款账户'] },
  { title: '联系人', changeGroups: ['联系人'] },
] as const;

/** 一家单位头一次登记资料时自动写的来源单据：没有上一版可比，说不出「改了什么」。 */
export const firstBusinessPartyProfileBasis = '首次登记资料';

/**
 * 保存资料时来源单据的自动写法，与公司资料同一条产品策略（profileUpdateBasisOf）：只动了一张卡就点出改了哪几处，动了几张就
 * 点出是哪几张——来源单据是一行字，逐处的差异在保存前的核对表里。
 */
export function businessPartyProfileUpdateBasisOf(comparison: ProfileComparison): string {
  const changedGroups = new Set(comparison.fields.filter((field) => field.kind !== 'unchanged').map((field) => field.group));
  if (changedGroups.size === 0) return '更新资料：尚无改动';
  const touched = profileBasisSections.filter((section) => section.changeGroups.some((group) => changedGroups.has(group)));
  if (touched.length === 1) return profileSectionBasisOf(touched[0], comparison);
  return touched.length === 0 ? '更新资料' : `更新资料：${touched.map((section) => section.title).join('、')}`;
}

/** 将要送上去的内容与基线比有没有改动：只比内容各格，版本号、来源单据与生效时间不算。 */
export function businessPartyProfileChanged(
  base: BusinessPartyProfileDraft,
  draft: BusinessPartyProfileDraft,
  timeZone: string,
): boolean {
  const contentOf = (value: BusinessPartyProfileDraft) => {
    const { revision: _revision, basis: _basis, effectiveFrom: _from, ...content } = businessPartyProfilePayloadOf(value, timeZone).profiles[0];
    return JSON.stringify(content);
  };
  return contentOf(base) !== contentOf(draft);
}
