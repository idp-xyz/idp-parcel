// 公司主体的对照：一家公司一列，同一项资料排在同一行。行怎么分组、一格里写什么、缺了去哪儿补、复制出去是什么样、拖过来放不放
// 得下，都在这里算，组件只管画。纯函数，node:test 钉着。
//
// 「要补的」只取三处已有的判断：开票资料那一格（companyProfileCell）、资料提醒（profileMaintenanceNotes）、主体信息待补
// （legalEntityNeedsAttention）。右栏、列表与待办条数的是同一批，这里不另立一套；别的空格只是没填，不催。

import type {
  ContactPurpose,
  CreditPolicyRecord,
  GroupLegalEntityRecord,
  LegalEntityBankAccountRecord,
  LegalEntityContactRecord,
  LegalEntityProfileContent,
  LegalEntityProfileRevisionRecord,
  LegalEntityRevisionRecord,
  PartyRelationshipRecord,
  RegisteredAddressRecord,
  RulePackageRecord,
  SettlementPolicyRecord,
  SupplierAgreementRecord,
  TaxRegistrationNumberRecord,
} from './api';
import { formatInstant } from '../moment';
import { agreementDue, agreementState } from './agreement-management';
import { relationshipsOfPartyHash } from './business-parties-address';
import { lastCompanyChange, type CompanySummary, type CompanyTask } from './company-directory';
import { canReviseCompanyProfile, identityTakesRevisions } from './identity-write-entries';
import { identityLayerCellsOf, type RegistrationNumberTypeNameOf } from './legal-entity-identity';
import { legalEntityNeedsAttention } from './legal-entity-list';
import { addressCopyText, addressLinesOf, contactPurposeLabels, groupedAmount, invoiceTitleRowsOf, languageTagLabel, representativeLabel, waitingProfileRevision } from './legal-entity-profile';
import { contactRowOf, type ProfileEditRequest, type ProfileSeed } from './legal-entity-profile-sections';
import {
  creditPoliciesOfLegalEntity,
  policyPeriods,
  referenceRegisterHash,
  rulePackagesOfLegalEntity,
  settlementPoliciesOfLegalEntity,
  supplierAgreementsOfLegalEntity,
} from './legal-entity-references';
import { validityNote, validityStateOf } from './license-validity';
import { deliveringRole, roleCounts, shorten, stageOf, type Relation } from './party-network';
import { policyKindLabels, profileRevisionLabel } from './presentation';

/** 右栏的五个签。 */
export type CompanyPanelTab = 'overview' | 'contacts' | 'profile' | 'history' | 'related';

export type Reading<T> = { kind: 'pending' } | { kind: 'unread' } | { kind: 'answered'; value: T };

/** 对照里的一列。 */
export interface Subject {
  row: GroupLegalEntityRecord;
  id: string;
  /** 全称；往来单位档案查不到时是编码。 */
  name: string;
  /** 列头上的名字：常用名，没有就是去掉「有限公司」的全称。 */
  short: string;
  summary: CompanySummary;
  /** 能改资料：有写授予、没停用、注册地登过。 */
  may: boolean;
  /** 能更正注册地与注册号：有写授予、没停用。 */
  mayCorrect: boolean;
}

/** 码译成的字，与「今天」。 */
export interface Words {
  country: (code: string) => string;
  currency: (code: string) => string;
  typeName: RegistrationNumberTypeNameOf;
  /** 按编码找公司主体的名称；找不到交回编码。 */
  company: (id: string) => string;
  operator: (id: string | undefined) => string | null;
  today: string;
}

export interface Signing {
  partners: Reading<readonly Pick<Relation, 'role' | 'stage' | 'unitId'>[]>;
  agreements: Reading<{ inUse: number; due: number; waiting: number; total: number }>;
  /** 有效期内几版；一版都没有是空串，有效期登得不成段、数不出来是 null。 */
  settlement: Reading<string | null>;
  credit: Reading<string | null>;
  packages: Reading<string | null>;
}
export interface Versions {
  current: LegalEntityProfileRevisionRecord | null;
  /** 登了、还没生效的那一版；它的生效时间已经算上公司自己哪天生效。 */
  waiting: LegalEntityProfileRevisionRecord | null;
  last: { at: string; by: string | undefined } | null;
}

export type GroupId = 'company' | 'invoice' | 'account' | 'number' | 'contact' | 'address' | 'signing' | 'version';
export const groupNames: Record<GroupId, string> = {
  company: '公司',
  invoice: '开票资料',
  account: '收款账户',
  number: '税号与证照',
  contact: '联系人',
  address: '地址',
  signing: '签约情况',
  version: '资料版本',
};
export const groupOrder = Object.keys(groupNames) as GroupId[];
/** 打开右栏时停在哪一签。 */
export const tabOfGroup: Record<GroupId, CompanyPanelTab> = { company: 'overview', invoice: 'overview', account: 'overview', number: 'overview', contact: 'contacts', address: 'overview', signing: 'related', version: 'profile' };
/** 能整组复制出去的：签约情况与版本是别处的事，复制出去没有用。 */
export const groupsWithText: readonly GroupId[] = ['company', 'invoice', 'account', 'number', 'contact', 'address'];

/** 去哪儿填：右栏里的一区、整版资料，或「更正主体信息」。 */
export type Errand = { kind: 'section'; request: ProfileEditRequest } | { kind: 'whole' } | { kind: 'identity' };

export interface Issue {
  task: Exclude<CompanyTask, 'all' | 'maintenance'>;
  group: GroupId;
  /** 写在哪一行；没有自己那一行的（一个账户都没有、一位联系人都没有）是空串，写在组头上。 */
  line: string;
  text: string;
  tone: 'warn' | 'bad';
  /** null 是在这一页补不了，只能打开右栏看怎么办。 */
  errand: Errand | null;
}

export interface Piece {
  text: string;
  /** 点一下复制出去的；不给就只是看的字。 */
  copy?: string;
  /** 复制的是什么，进提示与读屏名。 */
  what?: string;
  look?: 'name' | 'mono' | 'quiet' | 'tag' | 'warn' | 'bad';
  href?: string;
}
/** 一格里的一块：一个账户、一位联系人、一个地址各成一块，能拖的整块拖。 */
export interface Block {
  lines: Piece[][];
  /** 整块复制出去的样子；空串是没有可复制的。 */
  text: string;
  lift?: Lift;
  /** 一格里有好几块时，这一块怎么叫、改它去哪儿：右键点中的是哪一位、哪个账户，改的就是哪一个。 */
  called?: string;
  errand?: Errand | null;
}
export interface Line {
  id: string;
  group: GroupId;
  label: string;
  /** 打开右栏时停在哪一签。 */
  tab: CompanyPanelTab;
}
export interface Cell {
  id: string;
  companyId: string;
  line: Line;
  blocks: Block[];
  /** 没有内容时：还在读、没读到、登了但还没到生效时间。都不是就是没填。 */
  state?: 'pending' | 'unread' | 'later';
  issues: Issue[];
  /** 改这一格去哪儿；null 是这一格不能改。 */
  errand: Errand | null;
}
export interface GroupCell {
  id: string;
  companyId: string;
  group: GroupId;
  /** 收起时用一句话说这一组有什么。 */
  text: string;
  /** 公司那组是主体状态，开票那组是能不能开票。 */
  pill?: { code?: string; label?: string; tone?: 'good' | 'info' | 'warn' | 'bad' | 'muted'; title?: string };
  issues: Issue[];
}
export interface Section {
  id: GroupId;
  heads: GroupCell[];
  lines: { line: Line; cells: Cell[] }[];
}

export const cellId = (line: string, companyId: string) => line + '|' + companyId;
export const companyIdOf = (cell: string) => cell.slice(cell.indexOf('|') + 1);
export const headId = (companyId: string) => cellId('head', companyId);
export const groupCellId = (group: GroupId, companyId: string) => cellId('group.' + group, companyId);

// ── 列 ──────────────────────────────────────────────────────

export function subjectOf(row: GroupLegalEntityRecord, summary: CompanySummary, mayWrite: boolean): Subject {
  const name = (row.partyNameKnown && row.partyName) || row.legalEntityId;
  return {
    row,
    id: row.legalEntityId,
    name,
    short: summary.profile?.companyFacts?.commonName?.trim() || shorten(name),
    summary,
    may: mayWrite && canReviseCompanyProfile(row),
    mayCorrect: mayWrite && identityTakesRevisions(row),
  };
}

/** 没排过的：停用的在后，编码从小到大。排过的照排的来，后来新登的接在后面。 */
export function arranged<T extends { id: string; row: { status: string } }>(subjects: readonly T[], order: readonly string[]): T[] {
  const place = new Map(order.map((id, i) => [id, i]));
  const at = (s: T) => place.get(s.id) ?? order.length;
  const closed = (s: T) => Number(s.row.status === 'DEACTIVATED');
  return [...subjects].sort((a, b) => at(a) - at(b) || closed(a) - closed(b) || a.id.localeCompare(b.id));
}
/** 把一家挪到另一家此刻的位置上，别的顺次让开，交回新的先后。`shown` 是眼前这几列；筛着没显出来的，在 `order` 里的位置不动。 */
export function movedTo(order: readonly string[], shown: readonly string[], id: string, target: string): string[] {
  const to = shown.indexOf(target);
  if (to < 0 || !shown.includes(id)) return [...order];
  const next = shown.filter((x) => x !== id);
  next.splice(to, 0, id);
  let at = 0;
  return [...order, ...shown.filter((x) => !order.includes(x))].map((x) => (shown.includes(x) ? next[at++] : x));
}

// ── 签约情况与版本：从整册的行里归到一家公司 ────────────────

/** 五本册，读到几本算几本。 */
export interface Registers {
  relations: Reading<readonly PartyRelationshipRecord[]>;
  agreements: Reading<readonly SupplierAgreementRecord[]>;
  settlement: Reading<readonly SettlementPolicyRecord[]>;
  credit: Reading<readonly CreditPolicyRecord[]>;
  packages: Reading<readonly RulePackageRecord[]>;
}
const mapped = <T, U>(reading: Reading<T>, to: (value: T) => U): Reading<U> => (reading.kind === 'answered' ? { kind: 'answered', value: to(reading.value) } : reading);

export function signingOf(row: Pick<GroupLegalEntityRecord, 'legalEntityId' | 'partyId'>, registers: Registers, now: number): Signing {
  const periods = (rows: Parameters<typeof policyPeriods>[0]) => (rows.length ? policyPeriods(rows, now) : '');
  const id = row.legalEntityId;
  return {
    // 我方公司作一方的内部合作两边都算：对这家公司来说，那也是一家往来的单位。代送授权不是一段合作，不在其内。
    partners: mapped(registers.relations, (rows) =>
      rows
        .filter((r) => r.category !== 'DELIVERY' && r.role !== deliveringRole && (r.counterpartyId === row.partyId || r.holderId === row.partyId))
        .map((r) => (r.counterpartyId === row.partyId ? { unitId: r.holderId, role: r.role, stage: stageOf(r, now) } : { unitId: r.counterpartyId, role: '~' + r.role, stage: stageOf(r, now) })),
    ),
    agreements: mapped(registers.agreements, (rows) => {
      const own = supplierAgreementsOfLegalEntity(id, rows);
      const count = (state: string) => own.filter((r) => agreementState(r, now) === state).length;
      return { inUse: count('已生效'), waiting: count('待生效'), due: own.filter((r) => agreementDue(r, now)).length, total: own.length };
    }),
    settlement: mapped(registers.settlement, (rows) => periods(settlementPoliciesOfLegalEntity(id, rows))),
    credit: mapped(registers.credit, (rows) => periods(creditPoliciesOfLegalEntity(id, rows))),
    packages: mapped(registers.packages, (rows) => periods(rulePackagesOfLegalEntity(id, rows))),
  };
}

export function versionsOf(
  row: Pick<GroupLegalEntityRecord, 'legalEntityId' | 'effectiveFrom' | 'deactivatedAt'>,
  effectiveRevision: number | undefined,
  profiles: readonly LegalEntityProfileRevisionRecord[],
  identities: readonly LegalEntityRevisionRecord[],
  now: number,
): Versions {
  const id = row.legalEntityId;
  const own = profiles.filter((r) => r.legalEntityId === id);
  const last = lastCompanyChange([...own, ...identities], id);
  return {
    current: own.find((r) => r.revision === effectiveRevision) ?? null,
    waiting: aheadOf(row, own, effectiveRevision, now),
    last: last ? { at: last.registeredAt, by: last.registeredBy } : null,
  };
}
/** 公司可以先登资料再生效，资料写的日子早于公司的也收：那一版要等到公司生效那天。停用了的，排着的那版永远用不上。 */
function aheadOf(row: Pick<GroupLegalEntityRecord, 'effectiveFrom' | 'deactivatedAt'>, own: readonly LegalEntityProfileRevisionRecord[], effectiveRevision: number | undefined, now: number): LegalEntityProfileRevisionRecord | null {
  if (row.deactivatedAt) return null;
  const opens = Date.parse(row.effectiveFrom);
  if (!(opens > now)) return waitingProfileRevision(own, effectiveRevision, now);
  const next = own.reduce<LegalEntityProfileRevisionRecord | null>((latest, r) => (r.revision > (latest?.revision ?? 0) ? r : latest), null);
  return next && { ...next, effectiveFrom: Date.parse(next.effectiveFrom) > opens ? next.effectiveFrom : row.effectiveFrom };
}

// ── 要补的 ──────────────────────────────────────────────────

const purposes = Object.keys(contactPurposeLabels) as ContactPurpose[];
const numberLine = (row: Pick<TaxRegistrationNumberRecord, 'countryCode' | 'typeCode'>, home: string) => `number.${row.countryCode || home}.${row.typeCode}`;
const inSection = (section: ProfileEditRequest['section'], more: Omit<ProfileEditRequest, 'section'> = {}): Errand => ({ kind: 'section', request: { section, ...more } });
const at = (path: string, row?: number) => ({ focus: { path: 'profiles[0].' + path, ...(row === undefined ? {} : { row }) } });

export function issuesOf({ row, summary }: Pick<Subject, 'row' | 'summary'>, today: string): Issue[] {
  const issues: Issue[] = [];
  const lacking = legalEntityNeedsAttention(row);
  if (lacking && !row.partyNameKnown) issues.push({ task: 'identity', group: 'company', line: 'company.name', text: '往来单位档案里查不到这家', tone: 'warn', errand: null });
  if (lacking && !row.identityLayerRegistered) issues.push({ task: 'identity', group: 'company', line: 'company.number', text: '注册地和注册号没登', tone: 'warn', errand: { kind: 'identity' } });
  const { profile, cell } = summary;
  if (summary.invoiceMissing && cell.kind === 'status') {
    issues.push({ task: 'invoice', group: 'invoice', line: 'invoice.title', text: profile ? '还没登开票抬头' : '还没登公司资料', tone: 'warn', errand: profile ? inSection('invoicing', at('invoiceTitle')) : { kind: 'whole' } });
  }
  if (!profile) return issues;
  const home = profile.registeredAddress.country;
  for (const note of summary.notes) {
    const errand: Errand = { kind: 'section', request: note.edit };
    const add = (issue: Omit<Issue, 'errand' | 'tone'>) => issues.push({ ...issue, errand, tone: note.kind === 'expired' ? 'bad' : 'warn' });
    if (note.kind === 'expired' || note.kind === 'soon') {
      const number = profile.taxRegistrationNumbers[note.edit.focus!.row!];
      add({ task: note.kind, group: 'number', line: numberLine(number, home), text: validityNote(validityStateOf(number.validUntil, today)) ?? note.title });
    } else if (note.kind === 'representative') add({ task: 'representative', group: 'company', line: 'company.representative', text: '没登代表人' });
    else if (note.kind === 'bank') add({ task: 'bank', group: 'account', line: '', text: '还没登收款账户' });
    else if (note.kind === 'contact') add({ task: 'contact', group: 'contact', line: '', text: profile.contacts.length ? '都没留电话和邮箱' : '还没登联系人' });
    else add({ task: 'contact', group: 'contact', line: 'contact.' + note.edit.focus!.path.split('.').pop(), text: '没指定主要联系人' });
  }
  return issues;
}
/** 一件要补的事写在哪一格；那一组收着时写在组头上。 */
export const spotOf = (issue: Issue, companyId: string, folded: readonly string[] = []) =>
  issue.line && !folded.includes(issue.group) ? cellId(issue.line, companyId) : groupCellId(issue.group, companyId);

// ── 复制出去的样子 ──────────────────────────────────────────

/** 一个收款账户整段：照汇款单上的次序，没填的不列。 */
function accountText(a: LegalEntityBankAccountRecord, words: Pick<Words, 'currency'>): string {
  return (
    [
      ['户名', a.holderName],
      ['开户行', a.bankName],
      ['账号', a.accountNumber],
      ['币种', words.currency(a.currency)],
      ['SWIFT', a.swiftCode],
      ['清算行号', a.clearingCode],
      ['开户行地址', a.bankAddress],
      ['中间行', [a.intermediaryBankName, a.intermediarySwiftCode].filter(Boolean).join(' ')],
    ] as const
  )
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}：${value}`)
    .join('\n');
}
const contactLine = (c: LegalEntityContactRecord) => [c.name, c.department, c.position, c.phone, c.email].filter(Boolean).join(' ');
const defaultFirst = (rows: readonly LegalEntityBankAccountRecord[]) => [...rows].sort((a, b) => Number(!!b.defaultForCurrency) - Number(!!a.defaultForCurrency));

/** 开票资料里带哪个账户：注册资本那个币种的，没有就取哪个币种的默认账户，再没有取第一个。 */
export function invoiceAccountOf(profile: LegalEntityProfileContent): LegalEntityBankAccountRecord | undefined {
  const accounts = defaultFirst(profile.bankAccounts ?? []);
  return accounts.find((a) => a.currency === profile.companyFacts?.registeredCapital?.currency) ?? accounts[0];
}
/**
 * 开票资料整段，发给对方开票用：抬头、税号、地址电话、开户行账号。税号取本国发的、名称里说得出是税号的登记号，一个都没有就取公司
 * 注册号——海关注册编码和别国的增值税号不能顶替，对方照着开出来的票作废。没登抬头是 null：缺了抬头的那一段发出去，对方也开不了票。
 */
export function invoiceText(row: GroupLegalEntityRecord, profile: LegalEntityProfileContent, words: Words): { text: string; account?: LegalEntityBankAccountRecord } | null {
  if (!profile.invoicingRegistered || !profile.invoiceTitle) return null;
  const home = profile.registeredAddress.country;
  const taxes = profile.taxRegistrationNumbers
    .filter((n) => (n.countryCode || home) === home)
    .map((n) => ({ typeName: words.typeName(home, n.typeCode, 'PROFILE') || n.typeCode, number: n.number }))
    .filter((n) => /税|\b(?:VAT|GST|TAX|TIN|EIN)\b/i.test(n.typeName));
  const numbers = taxes.length ? taxes : (identityLayerCellsOf(row, words.typeName)?.numberCells ?? []);
  const account = invoiceAccountOf(profile);
  const lines = [
    ['单位名称', profile.invoiceTitle],
    ...numbers.filter((n, i) => numbers.findIndex((m) => m.number === n.number) === i).map((n) => [n.typeName, n.number]),
    ['地址', addressLinesOf(profile.registeredAddress).join(' ')],
    ['电话', profile.channels?.phone],
    ['开户行', account?.bankName],
    ['账号', account?.accountNumber],
  ];
  return { text: lines.filter(([, value]) => value).map(([label, value]) => `${label}：${value}`).join('\n'), account };
}
/** 这一格要填、要改时去哪儿：有要补的先补那一件。 */
export const errandOf = (cell: Cell): Errand | null => cell.issues.find((i) => i.errand)?.errand ?? cell.errand;
/** 复制了哪个账户，提示里说一句：几个币种都有账户时，人要知道带出去的是哪一个。 */
export const invoiceBrief = (account: LegalEntityBankAccountRecord | undefined, words: Pick<Words, 'currency'>) =>
  account ? `带的是${words.currency(account.currency)}账户，${account.bankName}，尾号 ${account.accountNumber.slice(-4)}` : '没登收款账户，这一段里没有开户行和账号';
export const cellText = (cell: Cell) =>
  cell.blocks
    .map((b) => b.text)
    .filter(Boolean)
    .join(cell.line.group === 'account' ? '\n\n' : '\n');
/** 一家公司一组的内容，一行一项。账户自带币种，不再写行名。 */
export function groupText(section: Section, companyId: string): string {
  return section.lines
    .flatMap(({ line, cells }) => {
      const text = cellText(cells.find((c) => c.companyId === companyId)!);
      return !text ? [] : line.group === 'account' ? [text] : [`${line.label}：${text.includes('\n') ? '\n' + text : text}`];
    })
    .join(section.id === 'account' ? '\n\n' : '\n');
}
/** 一家公司的全部资料，逐组分段。 */
export function wholeText(sections: readonly Section[], companyId: string): string {
  return sections
    .filter((s) => groupsWithText.includes(s.id))
    .flatMap((s) => {
      const text = groupText(s, companyId);
      return text ? [`【${groupNames[s.id]}】\n${text}`] : [];
    })
    .join('\n\n');
}

// ── 一格一格算出来 ──────────────────────────────────────────

const quiet = (text: string): Piece => ({ text, look: 'quiet' });
/** 只有一行字的一块，字本身就是复制出去的。 */
const oneLine = (text: string | undefined, what: string, look?: Piece['look'], after: Piece[] = []): Block[] => (text?.trim() ? [{ lines: [[{ text: text.trim(), copy: text.trim(), what, look }, ...after]], text: text.trim() }] : []);

/** 常见的先列；一样常见的照先遇到的次序。`rows` 按编码的次序给，换列的先后不改行的次序。 */
function common<T>(rows: readonly (readonly T[])[], keyOf: (item: T) => string): T[] {
  const seen = new Map<string, { item: T; count: number }>();
  for (const items of rows) {
    for (const key of new Set(items.map(keyOf))) {
      const known = seen.get(key);
      if (known) known.count++;
      else seen.set(key, { item: items.find((x) => keyOf(x) === key)!, count: 1 });
    }
  }
  return [...seen.values()].sort((a, b) => b.count - a.count).map((x) => x.item);
}

interface Built {
  line: Line;
  /** 资料里的内容；还没有生效的资料时不问。 */
  blocks: (s: Subject, profile: LegalEntityProfileContent | undefined) => Block[];
  errand?: (s: Subject, profile: LegalEntityProfileContent) => Errand;
  /** 不在资料里、另外读来的几行自己说读到没有。 */
  state?: (s: Subject) => Cell['state'];
  /** 改的是身份，不是资料。 */
  identity?: boolean;
}

export function boardOf(
  subjects: readonly Subject[],
  words: Words,
  signing: (id: string) => Signing,
  versions: (id: string) => Reading<Versions>,
): Section[] {
  const inOrder = arranged(subjects, []);
  const profiles = inOrder.flatMap((s) => (s.summary.profile ? [s.summary.profile] : []));
  // 一家都改不了的（只能看的人）没有地方可放，联系人和地址就不让拖起来。
  const carries = subjects.some((s) => s.may);
  const line = (id: string, label: string, tab: CompanyPanelTab = 'overview'): Line => ({ id, group: id.split('.')[0] as GroupId, label, tab });
  const fact = (key: string, label: string, text: (p: LegalEntityProfileContent) => string | undefined, path = 'companyFacts.' + key): Built => ({
    line: line('company.' + key, label),
    blocks: (_, p) => oneLine(p && text(p), label),
    errand: () => inSection('company', at(path)),
  });
  const channel = (key: 'phone' | 'email' | 'website', label: string): Built => ({
    line: line('company.' + key, label),
    blocks: (_, p) => oneLine(p?.channels?.[key], label, key === 'website' ? undefined : 'mono'),
    errand: () => inSection('representativeAndAddresses', at('channels.' + key)),
  });
  const numberName = (n: TaxRegistrationNumberRecord, home: string) => words.typeName(n.countryCode ?? home, n.typeCode, 'PROFILE') || n.typeCode;

  const company: Built[] = [
    { line: line('company.name', '公司全称'), blocks: (s) => oneLine(s.row.partyNameKnown ? s.row.partyName : undefined, '公司全称', 'name') },
    fact('commonName', '常用名', (p) => p.companyFacts?.commonName),
    fact('englishName', '英文名称', (p) => p.companyFacts?.englishName),
    { line: line('company.country', '注册地'), identity: true, blocks: (s) => (s.row.identityLayerRegistered && s.row.registrationCountry ? [{ lines: [[{ text: words.country(s.row.registrationCountry) }]], text: words.country(s.row.registrationCountry) }] : []) },
    {
      line: line('company.number', '注册号'),
      identity: true,
      blocks: (s) => (identityLayerCellsOf(s.row, words.typeName)?.numberCells ?? []).map((n) => ({ lines: [[{ text: n.number, copy: n.number, what: n.typeName, look: 'mono' }], [quiet(n.typeName)]], text: n.number })),
    },
    {
      line: line('company.representative', '代表人'),
      blocks: (_, p) => oneLine(p?.representative?.name, '代表人姓名', undefined, p?.representative ? [quiet(representativeLabel(p.representative.kind))] : []),
      errand: () => inSection('representativeAndAddresses', at('representative')),
    },
    fact('legalForm', '法律形式', (p) => p.companyFacts?.legalForm),
    fact('incorporationDate', '成立日期', (p) => p.companyFacts?.incorporationDate),
    fact('registeredCapital', '注册资本', (p) => {
      const capital = p.companyFacts?.registeredCapital;
      return capital && `${groupedAmount(capital.amount)} ${capital.currency}`;
    }),
    ...(profiles.some((p) => p.companyFacts?.parentLegalEntityId) ? [fact('parentLegalEntityId', '上级公司', (p) => p.companyFacts?.parentLegalEntityId && words.company(p.companyFacts.parentLegalEntityId))] : []),
    channel('phone', '公司电话'),
    channel('email', '公司邮箱'),
    channel('website', '网址'),
  ];

  const languages = common(profiles.map((p) => (p.invoicingRegistered ? (p.invoiceTitles ?? []) : [])), (t) => t.language.trim().toLowerCase());
  const invoice: Built[] = [
    {
      line: line('invoice.title', '开票抬头'),
      blocks: (_, p) => {
        const main = p && invoiceTitleRowsOf(p).find((t) => t.primary);
        return oneLine(main?.title, '开票抬头', 'name');
      },
      errand: () => inSection('invoicing', at('invoiceTitle')),
    },
    ...languages.map(({ language }): Built => {
      const name = languageTagLabel(language).replace(/（.*$/, '');
      const own = (p: LegalEntityProfileContent) => (p.invoiceTitles ?? []).findIndex((t) => t.language.trim().toLowerCase() === language.trim().toLowerCase());
      return {
        line: line('invoice.' + language.trim().toLowerCase(), name + '抬头'),
        blocks: (_, p) => oneLine(p?.invoicingRegistered ? p.invoiceTitles?.[own(p)]?.title : undefined, name + '开票抬头'),
        errand: (_, p) => inSection('invoicing', own(p) < 0 ? { seed: { kind: 'title', language } } : at(`invoiceTitles[${own(p)}].title`)),
      };
    }),
  ];

  const currencies = common(profiles.map((p) => p.bankAccounts ?? []), (a) => a.currency);
  const account = currencies.map(({ currency }): Built => {
    const own = (p: LegalEntityProfileContent) => defaultFirst((p.bankAccounts ?? []).filter((a) => a.currency === currency));
    const edits = (p: LegalEntityProfileContent, a: LegalEntityBankAccountRecord) => {
      const row = p.bankAccounts!.indexOf(a);
      return inSection('bankAccounts', at(`bankAccounts[${row}].accountNumber`, row));
    };
    const named = words.currency(currency);
    return {
      line: line('account.' + currency, named),
      blocks: (s, p) =>
        !p
          ? []
          : own(p).map((a, _, all): Block => ({
              text: accountText(a, words),
              called: `尾号 ${a.accountNumber.slice(-4)} 的账户`,
              errand: edits(p, a),
              lines: [
                [{ text: a.bankName, copy: a.bankName, what: '开户行', look: 'name' }, ...(all.length > 1 && a.defaultForCurrency ? [{ text: '默认', look: 'tag' as const }] : []), ...(a.label ? [quiet(a.label)] : [])],
                [{ text: a.accountNumber, copy: a.accountNumber, what: named + '账号', look: 'mono' }],
                ...(a.swiftCode ? [[quiet('SWIFT'), { text: a.swiftCode, copy: a.swiftCode, what: 'SWIFT', look: 'mono' as const }]] : []),
                // 户名就是公司自己时不再写一遍；写成别的才要让人看见。
                ...([s.name, p.invoiceTitle].includes(a.holderName) ? [] : [[quiet('户名'), { text: a.holderName, copy: a.holderName, what: '户名' }]]),
              ],
            })),
      errand: (s, p) => {
        const first = own(p)[0];
        return first ? edits(p, first) : inSection('bankAccounts', { seed: { kind: 'account', currency, holderName: s.row.partyNameKnown ? s.name : '' } });
      },
    };
  });

  const types = common(
    profiles.map((p) => p.taxRegistrationNumbers.map((n) => ({ n, home: p.registeredAddress.country }))),
    ({ n, home }) => numberLine(n, home),
  );
  const number = types.map(({ n: sample, home }): Built => {
    const id = numberLine(sample, home);
    const issuer = sample.countryCode || home;
    const own = (p: LegalEntityProfileContent) => p.taxRegistrationNumbers.filter((n) => numberLine(n, p.registeredAddress.country) === id);
    const edits = (p: LegalEntityProfileContent, n: TaxRegistrationNumberRecord) => {
      const row = p.taxRegistrationNumbers.indexOf(n);
      return inSection('invoicing', at(`taxRegistrationNumbers[${row}].number`, row));
    };
    // 同名的类型在几个国家都有时，行名上写明是哪一国的。
    const label = numberName(sample, home);
    const shared = types.some((t) => numberLine(t.n, t.home) !== id && numberName(t.n, t.home) === label);
    return {
      line: line(id, label + (shared ? ` · ${words.country(issuer)}` : '')),
      blocks: (_, p) =>
        !p
          ? []
          : own(p).map((n) => ({
              text: n.number,
              called: n.number,
              errand: edits(p, n),
              // 过期与临期那一句由这一格要补的事来写，这里只写到哪天。
              lines: [[{ text: n.number, copy: n.number, what: label, look: 'mono' }], [quiet(n.validUntil ? `有效期至 ${n.validUntil}` : '长期有效')]],
            })),
      errand: (_, p) => {
        const first = own(p)[0];
        return first ? edits(p, first) : inSection('invoicing', { seed: { kind: 'number', typeCode: sample.typeCode, ...(issuer === p.registeredAddress.country ? {} : { countryCode: issuer }) } });
      },
    };
  });

  const people = (p: LegalEntityProfileContent, purpose: ContactPurpose | null) => {
    const own = p.contacts.map((contact, index) => ({ contact, index })).filter(({ contact }) => (purpose ? contact.purposes?.includes(purpose) : !contact.purposes?.length));
    const leads = (c: LegalEntityContactRecord) => !!purpose && !!c.primaryFor?.includes(purpose);
    return own.sort((a, b) => Number(leads(b.contact)) - Number(leads(a.contact)));
  };
  const editsContact = (index: number) => inSection('contacts', at(`contacts[${index}]`, index));
  const contactBuilt = (purpose: ContactPurpose | null, label: string): Built => ({
    line: line('contact.' + (purpose ?? 'other'), label, 'contacts'),
    blocks: (s, p) =>
      !p
        ? []
        : people(p, purpose).map(({ contact: c, index }, i, all): Block => {
            const title = [c.department, c.position].filter(Boolean).join(' ');
            const lead = all.length > 1 && !!purpose && !!c.primaryFor?.includes(purpose);
            const phone: Piece[] = c.phone ? [{ text: c.phone, copy: c.phone, what: c.name + '的电话', look: 'mono' }] : [];
            const email: Piece[] = c.email ? [{ text: c.email, copy: c.email, what: c.name + '的邮箱', look: 'mono' }] : [];
            const head: Piece[] = [{ text: c.name, copy: c.name, what: '姓名', look: 'name' }, ...(lead ? [{ text: '主要', look: 'tag' as const }] : []), ...(title ? [quiet(title)] : [])];
            return {
              text: contactLine(c),
              lines: i === 0 ? [head, phone, email].filter((l) => l.length) : [[...head.slice(0, 1), ...(phone.length ? phone : email)]],
              called: c.name,
              errand: editsContact(index),
              ...(carries ? { lift: { kind: 'contact' as const, id: s.id, index, label: c.name, contact: c, purpose } } : {}),
            };
          }),
    errand: (_, p) => {
      const first = people(p, purpose)[0];
      if (first) return editsContact(first.index);
      return inSection('contacts', { seed: { kind: 'contact', contact: { name: '', ...(purpose ? { purposes: [purpose] } : {}) } } });
    },
  });
  const contact = [
    ...purposes.map((p) => contactBuilt(p, contactPurposeLabels[p])),
    ...(profiles.some((p) => people(p, null).length) ? [contactBuilt(null, '没写用途')] : []),
  ];

  const place = (kind: AddressKind): Built => ({
    line: line('address.' + kind, addressNames[kind]),
    blocks: (s, p) => {
      const own = p?.[addressKeys[kind]];
      if (!p || !own) return [];
      const text = addressCopyText(own, own.country ? words.country(own.country) : '');
      const what = addressNames[kind];
      const same = kind !== 'registered' && sameAddress(own, p.registeredAddress);
      return [
        {
          text,
          ...(carries ? { lift: { kind: 'address' as const, id: s.id, from: kind, label: `${s.short}的${what}`, address: own } } : {}),
          lines: same ? [[{ text: '与注册地址相同', copy: text, what }]] : text.split('\n').map((t, i, all) => [i === all.length - 1 && own.country ? quiet(t) : { text: t, copy: text, what }]),
        },
      ];
    },
    errand: () => inSection('representativeAndAddresses', at(addressKeys[kind] + '.lines')),
  });
  const address = [place('registered'), place('office'), place('mail')];

  const elsewhere = (id: string, label: string, tab: CompanyPanelTab, read: (s: Subject) => Reading<Piece[][]>): Built => ({
    line: line(id, label, tab),
    blocks: (s) => {
      const answer = read(s);
      const lines = answer.kind === 'answered' ? answer.value.filter((l) => l.length) : [];
      return lines.length ? [{ lines, text: '' }] : [];
    },
    state: (s) => {
      const { kind } = read(s);
      return kind === 'answered' ? undefined : kind;
    },
  });
  const policy = (key: 'settlement' | 'credit' | 'packages', label: string, kind: Parameters<typeof referenceRegisterHash>[0]) =>
    elsewhere('signing.' + key, label, 'related', (s) => mapped(signing(s.id)[key], (text) => (text === '' ? [] : [[{ text: text ?? '有效期登得不成段，数不出来', href: referenceRegisterHash(kind, s.id) }]])));
  const signed = [
    elsewhere('signing.partners', '往来单位', 'related', (s) =>
      mapped(signing(s.id).partners, (rows) => {
        const text = roleCounts(rows as Relation[]);
        return text ? [[{ text, href: relationshipsOfPartyHash(s.row.partyId) }]] : [];
      }),
    ),
    elsewhere('signing.agreements', '供应商协议', 'related', (s) =>
      mapped(signing(s.id).agreements, ({ inUse, due, waiting, total }): Piece[][] =>
        total === 0
          ? []
          : [
              [{ text: inUse ? `在用 ${inUse} 份` : '没有在用的', href: referenceRegisterHash('supplier-agreement', s.id) }, ...(waiting ? [quiet(`待生效 ${waiting} 份`)] : [])],
              due ? [{ text: `${due} 份快到期`, look: 'warn' }] : [],
            ],
      ),
    ),
    policy('settlement', policyKindLabels.SETTLEMENT_POLICY, 'settlement-policy'),
    policy('credit', policyKindLabels.CREDIT_POLICY, 'credit-policy'),
    policy('packages', policyKindLabels.ACCEPTANCE_RULE_PACKAGE, 'rule-package'),
  ];

  const from = (r: LegalEntityProfileRevisionRecord, tail: string): Piece[] => [{ text: profileRevisionLabel(r.revision) }, quiet(`${formatInstant(r.effectiveFrom, { precision: 'day' })} ${tail}`)];
  const waitingOf = (read: Reading<Versions>) => (read.kind === 'answered' ? read.value.waiting : null);
  const waiting = inOrder.some((s) => waitingOf(versions(s.id)));
  const version = [
    elsewhere('version.current', '当前生效', 'profile', (s) => mapped(versions(s.id), (v) => (v.current ? [from(v.current, '起')] : []))),
    ...(waiting ? [elsewhere('version.waiting', '排着的一版', 'profile', (s) => mapped(versions(s.id), (v) => (v.waiting ? [from(v.waiting, '起生效')] : [])))] : []),
    elsewhere('version.last', '最近更新', 'history', (s) => mapped(versions(s.id), (v) => (v.last ? [[{ text: formatInstant(v.last.at, { precision: 'minute' }) }, ...(words.operator(v.last.by) ? [quiet(words.operator(v.last.by)!)] : [])]] : []))),
  ];

  const built: Record<GroupId, Built[]> = { company, invoice, account, number, contact, address, signing: signed, version };
  const due = new Map(subjects.map((s) => [s.id, issuesOf(s, words.today)]));
  // 登了资料、还没到生效时间：这几格不是没填，再让人填一遍就多登出一版。
  const later = new Set(subjects.filter((s) => !s.summary.profile && waitingOf(versions(s.id))).map((s) => s.id));
  return groupOrder.map((group): Section => {
    const lines = built[group].map((b) => ({
      line: b.line,
      cells: subjects.map((s): Cell => {
        const { profile, cell } = s.summary;
        const blocks = b.blocks(s, profile);
        const inProfile = !b.identity && b.line.id !== 'company.name';
        const state = b.state ? b.state(s) : !inProfile ? undefined : cell.kind !== 'status' ? (cell.kind === 'pending' ? 'pending' : 'unread') : later.has(s.id) ? 'later' : undefined;
        const issues = due.get(s.id)!.filter((i) => i.line === b.line.id).map((i) => ({ ...i, errand: allowed(i.errand, s) }));
        const errand = b.identity ? { kind: 'identity' as const } : !b.errand || state ? null : profile ? b.errand(s, profile) : { kind: 'whole' as const };
        return { id: cellId(b.line.id, s.id), companyId: s.id, line: b.line, blocks: s.may ? blocks : blocks.map((x) => ({ ...x, errand: null })), ...(state && !blocks.length ? { state } : {}), issues, errand: allowed(errand, s) };
      }),
    }));
    return { id: group, lines, heads: subjects.map((s) => headOf(group, s, lines.map((l) => l.cells.find((c) => c.companyId === s.id)!), due.get(s.id)!, signing, versions)) };
  });
}
const allowed = (errand: Errand | null, s: Subject): Errand | null => (errand && (errand.kind === 'identity' ? s.mayCorrect : s.may) ? errand : null);

function headOf(group: GroupId, s: Subject, cells: readonly Cell[], due: readonly Issue[], signing: (id: string) => Signing, versions: (id: string) => Reading<Versions>): GroupCell {
  const { profile, cell } = s.summary;
  const filled = cells.filter((c) => c.blocks.length);
  const first = (id: string) => cells.find((c) => c.line.id === id)?.blocks[0]?.lines[0]?.map((p) => p.text).join(' ') ?? '';
  const day = (at: string) => formatInstant(at, { precision: 'day' });
  const base = { id: groupCellId(group, s.id), companyId: s.id, group, issues: due.filter((i) => i.group === group).map((i) => ({ ...i, errand: allowed(i.errand, s) })) };
  switch (group) {
    case 'company': {
      const title = s.row.deactivatedAt ? `${day(s.row.deactivatedAt)} 停用` : `${day(s.row.effectiveFrom)} 起生效`;
      return { ...base, pill: { code: s.row.status, title }, text: first('company.country') };
    }
    case 'invoice':
      return { ...base, text: first('invoice.title'), ...(cell.kind === 'status' ? { pill: { label: cell.status.label, tone: cell.status.tone, title: cell.status.description } } : {}) };
    case 'account':
      return { ...base, text: s.summary.bankCount ? `${s.summary.bankCount} 个 · ${s.summary.currencies.join('、')}` : '' };
    case 'number':
      return { ...base, text: profile?.taxRegistrationNumbers.length ? `${profile.taxRegistrationNumbers.length} 个` : '' };
    case 'contact':
      return { ...base, text: profile?.contacts.length ? `${profile.contacts.length} 位` : '' };
    case 'address':
      return { ...base, text: filled.map((c) => c.line.label.replace('地址', '')).join('、') };
    case 'signing': {
      const { partners, agreements } = signing(s.id);
      return { ...base, text: [partners.kind === 'answered' ? roleCounts(partners.value as Relation[]) : '', agreements.kind === 'answered' && agreements.value.inUse ? `在用协议 ${agreements.value.inUse} 份` : ''].filter(Boolean).join(' · ') };
    }
    case 'version': {
      const read = versions(s.id);
      const { current, waiting } = read.kind === 'answered' ? read.value : { current: null, waiting: null };
      return { ...base, text: current ? profileRevisionLabel(current.revision) : waiting ? profileRevisionLabel(waiting.revision) + '待生效' : '' };
    }
  }
}

/** 光标能走到的格子，一行一组：列头、组头、没收起的各行。 */
export const gridRows = (sections: readonly Section[], folded: readonly string[], columns: readonly { id: string }[]): string[][] => [
  columns.map((c) => headId(c.id)),
  ...sections.flatMap((s) => [s.heads.map((h) => h.id), ...(folded.includes(s.id) ? [] : s.lines.map((l) => l.cells.map((c) => c.id)))]),
];

// ── 拖放 ────────────────────────────────────────────────────

type AddressKind = 'registered' | 'office' | 'mail';
const addressKeys = { registered: 'registeredAddress', office: 'officeAddress', mail: 'correspondenceAddress' } as const;
const addressNames: Record<AddressKind, string> = { registered: '注册地址', office: '办公地址', mail: '通信地址' };
const sameAddress = (a: RegisteredAddressRecord | undefined, b: RegisteredAddressRecord | undefined) => !!a && !!b && addressCopyText(a, a.country) === addressCopyText(b, b.country);

export type Lift =
  | { kind: 'company'; id: string; label: string }
  | { kind: 'contact'; id: string; index: number; label: string; contact: LegalEntityContactRecord; purpose: ContactPurpose | null }
  | { kind: 'address'; id: string; from: AddressKind; label: string; address: RegisteredAddressRecord };
export interface Place {
  companyId: string;
  line?: string;
}
export interface Verdict {
  tone: 'go' | 'no';
  text: string;
  /** 放得下时打开哪一区、先放好什么；换列的先后没有这一格。 */
  request?: ProfileEditRequest;
}
/** 还没压到放得下的地方时，提示里写能放到哪。 */
export const liftHints: Record<Lift['kind'], string> = {
  company: '放到另一家公司的位置上，换先后',
  contact: '放到另一家公司，把这位也加过去；放到别的用途，让这位兼管',
  address: '放到办公地址或通信地址那一行，哪家公司都行',
};
/** 这家公司的资料此刻为什么放不进东西；放得进是空串。 */
function refusalOf(s: Subject): string {
  if (s.may && s.summary.profile) return '';
  if (s.row.deactivatedAt) return `${s.short}已经停用，资料不能再改`;
  if (!s.row.identityLayerRegistered) return `先补${s.short}的注册地和注册号`;
  return s.summary.cell.kind === 'status' ? `${s.short}此刻没有生效的资料，放不进去` : `${s.short}的资料没读到，先重试`;
}

/** 放到这里行不行；放回原处是 null，什么也不说。 */
export function verdictOf(subjects: readonly Subject[], lift: Lift, to: Place): Verdict | null {
  const target = subjects.find((s) => s.id === to.companyId);
  if (!target) return null;
  const home = target.id === lift.id;
  if (lift.kind === 'company') return home ? null : { tone: 'go', text: `排到「${target.short}」的位置` };
  const refusal = refusalOf(target);
  if (lift.kind === 'contact') {
    const word = to.line?.startsWith('contact.') ? to.line.slice(8) : '';
    const purpose = purposes.find((p) => p === word) ?? null;
    if (home && (!purpose || lift.contact.purposes?.includes(purpose))) return null;
    if (refusal) return { tone: 'no', text: refusal };
    const row = contactRowOf(target.summary.profile!.contacts, lift.contact, home ? lift.index : undefined);
    const known = target.summary.profile!.contacts[row];
    const seeded = (seed: ProfileSeed): ProfileEditRequest => ({ section: 'contacts', seed });
    if (known) {
      if (!purpose || known.purposes?.includes(purpose)) return { tone: 'no', text: `${target.short}已经有${lift.label}` };
      return { tone: 'go', text: `${home ? '' : target.short + '已经有这位，'}让${lift.label}兼管${contactPurposeLabels[purpose]}`, request: seeded({ kind: 'duty', contact: known, row, purpose }) };
    }
    const { primaryFor: _, ...contact } = lift.contact;
    return { tone: 'go', text: `把${lift.label}加到${target.short}${purpose ? `，负责${contactPurposeLabels[purpose]}` : ''}`, request: seeded({ kind: 'contact', contact: { ...contact, purposes: purpose ? [purpose] : contact.purposes } }) };
  }
  const row = to.line?.startsWith('address.') ? (to.line.slice(8) as AddressKind) : lift.from;
  if (home && row === lift.from) return null;
  if (refusal) return { tone: 'no', text: refusal };
  if (row === 'registered') return { tone: 'no', text: '注册地址照注册文件填，不从别处带。放到办公地址或通信地址那一行' };
  const own = target.summary.profile![addressKeys[row]];
  if (sameAddress(own, lift.address)) return { tone: 'no', text: `${target.short}的${addressNames[row]}已经是这个` };
  return {
    tone: 'go',
    text: own ? `换掉${target.short}现在的${addressNames[row]}` : `填作${target.short}的${addressNames[row]}`,
    request: { section: 'representativeAndAddresses', seed: { kind: 'address', to: row === 'office' ? 'officeAddress' : 'correspondenceAddress', address: lift.address } },
  };
}
/** 拖放能做的一条一条列出来，给右键菜单用：触屏上拖动要留给滚动，键盘也拖不了。 */
export function destinationsOf(subjects: readonly Subject[], lift: Lift): { place: Place; verdict: Verdict }[] {
  const places: Place[] =
    lift.kind === 'contact'
      ? [...purposes.map((p) => ({ companyId: lift.id, line: 'contact.' + p })), ...subjects.filter((s) => s.id !== lift.id).map((s) => ({ companyId: s.id }))]
      : lift.kind === 'address'
        ? subjects.flatMap((s) => ['address.office', 'address.mail'].map((line) => ({ companyId: s.id, line })))
        : [];
  return places.flatMap((place) => {
    const verdict = verdictOf(subjects, lift, place);
    return verdict?.tone === 'go' ? [{ place, verdict }] : [];
  });
}
