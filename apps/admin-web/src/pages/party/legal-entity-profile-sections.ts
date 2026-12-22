// 公司资料的分区编辑（票 company-subject-section-edit/01、02）：读出的每张卡各有自己的「编辑」，卡体就地变成只装这一组格的表单。
// 服务端只收整版资料（CONTEXT「法人资料」：资料链不可覆盖），分区只是界面上的分区：提交仍是「此刻的当前版 + 这一组
// 的改动」拼成的整版新资料。本文件是纯判读——分区表、路径归属、新行、来源单据的自动写法——node:test 钉着；组件只摆。

import type { ContactPurpose, LegalEntityContactRecord, RegisteredAddressRecord } from './api';
import { emptyBankAccountDraft, emptyTaxNumberDraft, type LegalEntityProfileDraft, type ProfileMissingField } from './legal-entity-profile';
import type { ProfileChangeKind, ProfileComparison } from './legal-entity-profile-history';

/** 分区，与读出的卡（LegalEntityProfileContent）一一对应。 */
export type ProfileSectionId = 'company' | 'representativeAndAddresses' | 'invoicing' | 'bankAccounts' | 'contacts';

/** 表单里的各组格（LegalEntityProfileFields 的 FormGroup）；读出的「代表人、地址与联系方式」一张卡对应其中两组。 */
export type ProfileFieldGroupId = 'company' | 'representative' | 'addresses' | 'invoicing' | 'bankAccounts' | 'contacts';

export interface ProfileSection {
  id: ProfileSectionId;
  title: string;
  groups: readonly ProfileFieldGroupId[];
  /** 这一区认领的 JSON 路径前缀：缺项按它分「本区的」与「别区的」。 */
  pathPrefixes: readonly string[];
  /** 差异预览里属本区的 group 名（compareLegalEntityProfiles 给每一项标的那个词）。 */
  changeGroups: readonly string[];
  /** 逐行的区：「添加」打开抽屉时先加一空行，焦点滚到那一行的第一个必填格。 */
  list?: {
    key: 'bankAccounts' | 'contacts';
    addLabel: string;
    focusPath: (index: number) => string;
  };
}

export const profileSections: Record<ProfileSectionId, ProfileSection> = {
  company: {
    id: 'company',
    title: '公司概况',
    groups: ['company'],
    pathPrefixes: ['profiles[0].companyFacts', 'profiles[0].logo'],
    changeGroups: ['公司概况'],
  },
  representativeAndAddresses: {
    id: 'representativeAndAddresses',
    title: '代表人、地址与联系方式',
    groups: ['representative', 'addresses'],
    pathPrefixes: [
      'profiles[0].representative',
      'profiles[0].registeredAddress',
      'profiles[0].officeAddress',
      'profiles[0].correspondenceAddress',
      'profiles[0].channels',
    ],
    changeGroups: ['代表人信息', '地址信息', '公司联系方式'],
  },
  invoicing: {
    id: 'invoicing',
    title: '税务与开票',
    groups: ['invoicing'],
    pathPrefixes: ['profiles[0].invoiceTitle', 'profiles[0].invoiceTitleLanguage', 'profiles[0].invoiceTitles', 'profiles[0].taxRegistrationNumbers'],
    changeGroups: ['税务与开票'],
  },
  bankAccounts: {
    id: 'bankAccounts',
    title: '收款账户',
    groups: ['bankAccounts'],
    pathPrefixes: ['profiles[0].bankAccounts'],
    changeGroups: ['收款账户'],
    list: { key: 'bankAccounts', addLabel: '添加收款账户', focusPath: (index) => `profiles[0].bankAccounts[${index}].holderName` },
  },
  contacts: {
    id: 'contacts',
    title: '联系人',
    groups: ['contacts'],
    pathPrefixes: ['profiles[0].contacts'],
    changeGroups: ['联系人'],
    list: { key: 'contacts', addLabel: '添加联系人', focusPath: (index) => `profiles[0].contacts[${index}]` },
  },
};

/** 读出卡上「编辑」「添加」交给页面的请求；页面据它把那张卡切成编辑态。 */
export interface ProfileEditRequest {
  section: ProfileSectionId;
  addRow?: boolean;
  /** 从资料提醒进入时，展开对应行并定位到要核对的字段。 */
  focus?: { path: string; row?: number };
  /** 打开时就替人放好的内容：从别处拖来的联系人与地址，或只填好币种、类型、用途的一空行。 */
  seed?: ProfileSeed;
}

/** `contact` 不带姓名就是一空行，只勾好用途；`duty` 让已有的一位（第 `row` 行）兼管一种用途；`account`、`number` 与 `title` 只填好人已经点明的那一格。 */
export type ProfileSeed =
  | { kind: 'contact'; contact: LegalEntityContactRecord }
  | { kind: 'duty'; contact: LegalEntityContactRecord; row: number; purpose: ContactPurpose }
  | { kind: 'address'; to: 'officeAddress' | 'correspondenceAddress'; address: RegisteredAddressRecord }
  | { kind: 'account'; currency: string; holderName: string }
  | { kind: 'number'; typeCode: string; countryCode?: string }
  | { kind: 'title'; language: string };

/** 页面持有的编辑态：哪家公司的哪一区在编（票 02）；钉住公司，换了行就不算这一份。一次只编一区。 */
export interface ProfileSectionEditing extends ProfileEditRequest {
  legalEntityId: string;
  addRow: boolean;
}

export function profileSectionEditingOf(legalEntityId: string, request: ProfileEditRequest): ProfileSectionEditing {
  return { ...request, legalEntityId, addRow: request.addRow === true };
}

/** 这条 JSON 路径归不归这一区。 */
export function profileSectionOwnsPath(section: ProfileSection, path: string): boolean {
  return section.pathPrefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}.`) || path.startsWith(`${prefix}[`));
}

/**
 * 必填缺项按区分两摞：本区的照旧点名、滚到格；别区的（例如改联系人时注册地址还空着）这张抽屉里没有那一格，只能列出来
 * 指路整张表单。来源单据与生效时间两格属「这次更新」，分区抽屉里也有，算本区的。
 */
export function splitMissingBySection(
  section: ProfileSection,
  missing: readonly ProfileMissingField[],
): { inside: ProfileMissingField[]; outside: ProfileMissingField[] } {
  const inside: ProfileMissingField[] = [];
  const outside: ProfileMissingField[] = [];
  for (const field of missing) {
    const own = profileSectionOwnsPath(section, field.path) || field.path === 'profiles[0].basis' || field.path === 'profiles[0].effectiveFrom';
    (own ? inside : outside).push(field);
  }
  return { inside, outside };
}

/** 从「添加」打开：逐行的区末尾加一空行并交回该行的焦点路径；不逐行的区原样交回。 */
export function draftWithNewRow(
  section: ProfileSection,
  draft: LegalEntityProfileDraft,
): { draft: LegalEntityProfileDraft; focusPath: string | null } {
  if (section.list === undefined) return { draft, focusPath: null };
  if (section.list.key === 'bankAccounts') {
    const index = draft.bankAccounts.length;
    return {
      draft: {
        ...draft,
        bankAccounts: [
          ...draft.bankAccounts,
          { ...emptyBankAccountDraft },
        ],
      },
      focusPath: section.list.focusPath(index),
    };
  }
  const index = draft.contacts.length;
  return {
    draft: {
      ...draft,
      contacts: [...draft.contacts, { name: '', email: '', phone: '', department: '', position: '', purposes: [], primaryFor: [] }],
    },
    focusPath: section.list.focusPath(index),
  };
}

type ContactIdentity = Pick<LegalEntityContactRecord, 'name' | 'phone' | 'email'>;
/** 是不是同一位：姓名相同、电话或邮箱也对得上是 2；姓名相同、有一边什么都没留是 1；不是同一位是 0。 */
function contactLikeness(a: ContactIdentity, b: ContactIdentity): 0 | 1 | 2 {
  const plain = (text: string | undefined) => (text ?? '').trim().toLowerCase();
  if (plain(a.name) !== plain(b.name)) return 0;
  if ((!!plain(a.phone) && plain(a.phone) === plain(b.phone)) || (!!plain(a.email) && plain(a.email) === plain(b.email))) return 2;
  const bare = (c: ContactIdentity) => !plain(c.phone) && !plain(c.email);
  return bare(a) || bare(b) ? 1 : 0;
}
/**
 * 这位联系人在册上是第几行；没有是 -1。`row` 是点名的那一行，还对得上就是它：同名的两位里有一位没留电话时，按姓名找会找到另一位。
 * 没点名就先认电话或邮箱对得上的，再认只有姓名相同的。
 */
export function contactRowOf(contacts: readonly ContactIdentity[], contact: ContactIdentity, row?: number): number {
  if (row !== undefined && contacts[row] && contactLikeness(contacts[row], contact)) return row;
  const exact = contacts.findIndex((one) => contactLikeness(one, contact) === 2);
  return exact < 0 ? contacts.findIndex((one) => contactLikeness(one, contact) === 1) : exact;
}

/** 只是开了一空行：人还没填，取消时不必问「放弃修改？」。 */
export function seedIsBlank(seed: ProfileSeed): boolean {
  return seed.kind === 'account' || seed.kind === 'number' || seed.kind === 'title' || (seed.kind === 'contact' && seed.contact.name.trim() === '');
}

/**
 * 把内容放进草稿，交回焦点路径与要展开的那一行。放进去的联系人，哪种用途还没人主要负责就由这位负责：不这样做，存完紧跟着就多出
 * 一条「没指定主要联系人」。要兼管的那一位在打开表单这一刻已经不在册上时，草稿原样交回。
 */
export function draftWithSeed(draft: LegalEntityProfileDraft, seed: ProfileSeed): { draft: LegalEntityProfileDraft; focusPath: string | null; row?: number } {
  const unled = (purposes: readonly ContactPurpose[]) => purposes.filter((p) => !draft.contacts.some((row) => row.primaryFor?.includes(p)));
  switch (seed.kind) {
    case 'contact': {
      const row = draft.contacts.length;
      const purposes = [...(seed.contact.purposes ?? [])];
      return {
        draft: {
          ...draft,
          contacts: [
            ...draft.contacts,
            {
              ...seed.contact,
              email: seed.contact.email ?? '',
              phone: seed.contact.phone ?? '',
              department: seed.contact.department ?? '',
              position: seed.contact.position ?? '',
              purposes,
              primaryFor: unled(purposes),
              socialAccounts: seed.contact.socialAccounts?.map((account) => ({ ...account })),
            },
          ],
        },
        focusPath: `profiles[0].contacts[${row}]`,
        row,
      };
    }
    case 'duty': {
      const row = contactRowOf(draft.contacts, seed.contact, seed.row);
      if (row < 0) return { draft, focusPath: null };
      return {
        draft: {
          ...draft,
          contacts: draft.contacts.map((one, at) =>
            at === row
              ? { ...one, purposes: [...new Set([...(one.purposes ?? []), seed.purpose])], primaryFor: [...new Set([...(one.primaryFor ?? []), ...unled([seed.purpose])])] }
              : one,
          ),
        },
        focusPath: `profiles[0].contacts[${row}].primaryFor.${seed.purpose}`,
        row,
      };
    }
    case 'address': {
      const part = seed.to === 'officeAddress' ? 'office' : 'correspondence';
      const { country, lines, city = '', subdivision = '', postalCode = '' } = seed.address;
      return {
        draft: { ...draft, [part + 'Country']: country, [part + 'Lines']: lines.join('\n'), [part + 'City']: city, [part + 'Subdivision']: subdivision, [part + 'PostalCode']: postalCode },
        focusPath: `profiles[0].${seed.to}.lines`,
      };
    }
    case 'account': {
      const row = draft.bankAccounts.length;
      return {
        draft: { ...draft, bankAccounts: [...draft.bankAccounts, { ...emptyBankAccountDraft, currency: seed.currency, holderName: seed.holderName }] },
        focusPath: `profiles[0].bankAccounts[${row}].bankName`,
        row,
      };
    }
    case 'title': {
      const row = draft.invoiceTitles.length;
      return { draft: { ...draft, invoiceTitles: [...draft.invoiceTitles, { language: seed.language, title: '' }] }, focusPath: `profiles[0].invoiceTitles[${row}].title` };
    }
    case 'number': {
      const row = draft.taxNumbers.length;
      return {
        draft: { ...draft, taxNumbers: [...draft.taxNumbers, { ...emptyTaxNumberDraft, country: seed.countryCode ?? '', typeCode: seed.typeCode }] },
        focusPath: `profiles[0].taxRegistrationNumbers[${row}].number`,
        row,
      };
    }
  }
}

const changeVerbs: Record<Exclude<ProfileChangeKind, 'unchanged'>, string> = { added: '新增', modified: '修改', removed: '移除' };

/**
 * 分区保存时来源单据的自动写法（产品策略，spec「三类归法」）：「更新联系人：新增 张三、修改 李四」。按主体归并——
 * 一个联系人改了三格是一处「修改」，不是三处；主体名里带着本区名的（「收款账户 · 人民币（CNY） …」）去掉那个前缀。
 * 最多点三处，其余并成「等 N 处」：来源单据是一行字，不是变更日志，整份差异在版本历史里。什么都没改时写「尚无改动」——
 * 那时保存钮是禁用的（票 06），这一句只是让人看见格里为什么还空着。
 */
export function profileSectionBasisOf(section: Pick<ProfileSection, 'title' | 'changeGroups'>, comparison: ProfileComparison): string {
  const entries = new Map<string, { label: string; kinds: Set<ProfileChangeKind> }>();
  for (const field of comparison.fields) {
    if (field.kind === 'unchanged' || !section.changeGroups.includes(field.group)) continue;
    const raw = field.subject || field.field;
    const label = raw.startsWith(`${section.title} · `) ? raw.slice(section.title.length + 3) : raw;
    const key = field.contactKey ?? label;
    const entry = entries.get(key) ?? { label, kinds: new Set<ProfileChangeKind>() };
    entry.kinds.add(field.kind);
    entries.set(key, entry);
  }
  const parts = [...entries.values()].map((entry) => {
    const verb = entry.kinds.size === 1 ? changeVerbs[[...entry.kinds][0] as Exclude<ProfileChangeKind, 'unchanged'>] : '修改';
    return `${verb} ${entry.label}`;
  });
  if (parts.length === 0) return `更新${section.title}：尚无改动`;
  const shown = parts.slice(0, 3).join('、');
  return `更新${section.title}：${parts.length > 3 ? `${shown} 等 ${parts.length} 处` : shown}`;
}

/** 各区在页面上从上到下的次序：读出卡、整版表单的卡与自动写的来源单据都照它排。 */
export const profileSectionOrder: readonly ProfileSectionId[] = ['company', 'representativeAndAddresses', 'invoicing', 'bankAccounts', 'contacts'];

/** 一家公司头一次登记资料时自动写的来源单据：没有上一版可比，说不出「改了什么」。 */
export const firstProfileBasis = '首次登记公司资料';

/**
 * 整版保存时来源单据的自动写法（与 profileSectionBasisOf 同一条产品策略）：只动了一区就用那一区的写法，点得出改了哪几处；
 * 动了几区就点出是哪几区——来源单据是一行字，逐处的差异在保存前的核对表与版本历史里。
 */
export function profileUpdateBasisOf(comparison: ProfileComparison): string {
  const changedGroups = new Set(comparison.fields.filter((field) => field.kind !== 'unchanged').map((field) => field.group));
  if (changedGroups.size === 0) return '更新公司资料：尚无改动';
  const touched = profileSectionOrder.map((id) => profileSections[id]).filter((section) => section.changeGroups.some((group) => changedGroups.has(group)));
  if (touched.length === 1) return profileSectionBasisOf(touched[0], comparison);
  return touched.length === 0 ? '更新公司资料' : `更新公司资料：${touched.map((section) => section.title).join('、')}`;
}
