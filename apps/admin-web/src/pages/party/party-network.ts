// 往来单位那一页的模型：从各册记录推出单位、合作、代送授权和各家办到哪一步，再按筛选排成层级、合作矩阵与通讯录。
// 只算，不取数、不写，node:test 直接跑。
import type {
  BusinessPartyContactRecord,
  BusinessPartyRecord,
  ChannelAccountUseRecord,
  CustomerAccountRecord,
  CustomerContractRecord,
  GroupLegalEntityRecord,
  LegalEntityContactRecord,
  PartyRelationshipRecord,
  ProfileLogoRecord,
  ResolutionKeyRecord,
  SupplierAgreementRecord,
} from './api';
import { agreementDue, agreementEnd, agreementStart, agreementState } from './agreement-management';
import { endLabel, startLabel } from './agreement-period';
import { readAuthorizedDeliveryScope } from './authorized-delivery-scope';
import { contactPurposeLabels } from './legal-entity-profile';
import { directoryConditions, emptyDirectoryFilters, type DirectoryFilters } from './party-directory';
import { customerSideRoles, labelOf, partyRoleLabels, partyServiceCategoryLabels } from './presentation';
import { versionInUse } from './version-in-use';

export const deliveringRole = 'AUTHORIZED_DELIVERING_PARTY';
export const formRoles = ['CUSTOMER', 'RESELLER', 'SUPPLIER', 'CARRIER_AGENT', 'ACCOUNT_HOLDER'] as const;
/** 「~」开头的是反过来的那种：我方公司对这家单位担任角色。 */
export const roleOrder: readonly string[] = [...formRoles, ...formRoles.map((r) => '~' + r)];
export const roleName = (code: string): string => (!code ? '还没定角色' : code.startsWith('~') ? '我方作' + labelOf(partyRoleLabels, code.slice(1)) : labelOf(partyRoleLabels, code));
export const serviceNames = (codes: readonly string[]) => codes.map((c) => labelOf(partyServiceCategoryLabels, c)).join('、');
export const purposes = ['GENERAL', 'BUSINESS', 'OPERATIONS', 'FINANCE', 'LEGAL'] as const;
export type Purpose = (typeof purposes)[number];
export const purposeName = (p: string) => (contactPurposeLabels as Record<string, string>)[p] ?? p;

/** 必读的三册读不到整页不出；其余读不到只是那几步说不出来。 */
export interface Records {
  parties: readonly BusinessPartyRecord[];
  relations: readonly PartyRelationshipRecord[];
  entities: readonly GroupLegalEntityRecord[];
  accounts: readonly CustomerAccountRecord[] | null;
  contracts: readonly CustomerContractRecord[] | null;
  keys: readonly ResolutionKeyRecord[] | null;
  agreements: readonly SupplierAgreementRecord[] | null;
  uses: readonly ChannelAccountUseRecord[] | null;
  contacts: readonly BusinessPartyContactRecord[] | null;
}
export interface Company {
  /** 往来单位编码：合作关系连的是它，不是主体编号。 */
  id: string;
  entityIds: string[];
  name: string;
  short: string;
  logo?: ProfileLogoRecord;
  closed: boolean;
}
export interface Person {
  /** 单位编码加它在资料里的次序。 */
  key: string;
  index: number;
  record: LegalEntityContactRecord;
}
export interface Unit {
  id: string;
  name: string;
  short: string;
  logo?: ProfileLogoRecord;
  english: string;
  country: string;
  city: string;
  services: readonly string[];
  numbers: readonly string[];
  people: readonly Person[];
  row: BusinessPartyRecord;
  /** 我方公司作一方的内部合作里，它也占一行；平时不算在单位里。 */
  ours: boolean;
  status: string;
  /** 册上查不到它，只有合作关系里提到。 */
  nameless: boolean;
}
export type Stage = 'EFFECTIVE' | 'CANDIDATE' | 'SCHEDULED' | 'ENDED';
export interface Relation {
  id: string;
  unitId: string;
  companyId: string;
  role: string;
  stage: Stage;
  record: PartyRelationshipRecord;
}
/** 代送授权与历史外部关系：双方都不是「单位对我方公司」，各自成一行。 */
export interface Link {
  id: string;
  kind: 'delivery' | 'legacy';
  holderId: string;
  otherId: string;
  accountId: string;
  node: string;
  stage: Stage;
  record: PartyRelationshipRecord;
}
export interface Book {
  now: number;
  companies: Company[];
  units: Unit[];
  byId: ReadonlyMap<string, Unit>;
  relations: ReadonlyMap<string, Relation[]>;
  links: Link[];
  /** 同一份 `links`，按双方归好。 */
  linksOf: ReadonlyMap<string, Link[]>;
  /** 各单位此刻生效的资料里的名称与联系人；通讯录没读到时是空的，`records.contacts` 为 null。 */
  contacts: ReadonlyMap<string, BusinessPartyContactRecord>;
  accounts: ReadonlyMap<string, CustomerAccountRecord[]> | null;
  agreements: ReadonlyMap<string, SupplierAgreementRecord[]> | null;
  steps: ReadonlyMap<string, Step[]>;
  tasks: ReadonlyMap<string, ReadonlySet<Task>>;
  words: ReadonlyMap<string, string>;
  records: Records;
}

const put = <K, T>(map: Map<K, T[]>, key: K, row: T) => {
  const list = map.get(key);
  if (list) list.push(row);
  else map.set(key, [row]);
};
const byKey = <T>(rows: readonly T[], key: (row: T) => string) => {
  const map = new Map<string, T[]>();
  for (const row of rows) put(map, key(row), row);
  return map;
};
const rank = (list: readonly string[], id: string) => {
  const at = list.indexOf(id);
  return at < 0 ? list.length : at;
};
export const shorten = (name: string) => name.replace(/[（(][^（）()]*[）)]|有限责任公司|股份有限公司|有限公司/g, '') || name;
export const byName = (a: Unit, b: Unit) => a.short.localeCompare(b.short, 'zh-CN', { numeric: true }) || a.id.localeCompare(b.id);
export function stageOf(r: Pick<PartyRelationshipRecord, 'status' | 'effectiveStartsAt' | 'effectiveEndsAt'>, now: number): Stage {
  if (!['EFFECTIVE', 'CANDIDATE'].includes(r.status) || (r.effectiveEndsAt && Date.parse(r.effectiveEndsAt) <= now)) return 'ENDED';
  return r.status === 'CANDIDATE' ? 'CANDIDATE' : Date.parse(r.effectiveStartsAt) > now ? 'SCHEDULED' : 'EFFECTIVE';
}
export const stagePills: Record<Stage, { label: string; tone: 'good' | 'warn' | 'info' | 'muted' }> = {
  EFFECTIVE: { label: '合作中', tone: 'good' },
  CANDIDATE: { label: '待确认', tone: 'warn' },
  SCHEDULED: { label: '待生效', tone: 'info' },
  ENDED: { label: '已结束', tone: 'muted' },
};
/** 册上还记着已生效、约定的结束时间却已经过了：要么续期，要么登记到期。 */
export const pastEnd = (r: Parameters<typeof stageOf>[0], now: number) => r.status === 'EFFECTIVE' && stageOf(r, now) === 'ENDED';
/** 授权生效后叫「可以代送」：它不是一段合作。 */
export const linkPill = (l: Link) => (l.stage === 'EFFECTIVE' && l.kind === 'delivery' ? { label: '可以代送', tone: 'good' as const } : l.stage === 'EFFECTIVE' ? { label: '生效中', tone: 'good' as const } : stagePills[l.stage]);

export const dayText = (at: string) => startLabel(at).slice(0, 10);
export const untilText = (end?: string) => {
  if (!end) return '长期有效';
  const text = endLabel(end);
  return '到 ' + text.slice(0, 10) + (text.length > 10 ? '' : '（含）');
};
/** 结束了的写哪天结束；没到期的写到哪天为止。 */
export const spanText = (r: PartyRelationshipRecord, stage: Stage) =>
  stage === 'ENDED' ? `${dayText(r.effectiveStartsAt)} 起，${dayText(r.endedAt ?? r.effectiveEndsAt ?? r.registeredAt)} 结束` : `${dayText(r.effectiveStartsAt)} 起，${untilText(r.effectiveEndsAt)}`;

export function bookOf(records: Records, now: number): Book {
  const entities = byKey(records.entities, (e) => e.partyId);
  const rows = new Map(records.parties.map((p) => [p.partyId, p]));
  const contacts = new Map(records.contacts?.map((c) => [c.partyId, c]));
  const companies = [...entities].map(([id, own]): Company => {
    const row = rows.get(id);
    const name = row?.partyName ?? own[0].partyName ?? id;
    return { id, entityIds: own.map((e) => e.legalEntityId).sort(), name, short: row?.directory?.commonName || shorten(name), logo: row?.directory?.logo, closed: own.every((e) => e.status === 'DEACTIVATED') };
  });
  const ourIds = new Set(companies.map((c) => c.id));
  companies.sort((a, b) => Number(a.closed) - Number(b.closed) || a.entityIds[0].localeCompare(b.entityIds[0]));

  const unitOfRow = (row: BusinessPartyRecord, nameless = false): Unit => {
    const people = contacts.get(row.partyId)?.contacts ?? [];
    return {
      id: row.partyId,
      name: row.partyName,
      short: row.directory?.commonName || shorten(row.partyName),
      logo: row.directory?.logo,
      english: row.directory?.englishName ?? '',
      country: row.directory?.country ?? '',
      city: row.directory?.city ?? '',
      services: row.serviceCategories,
      numbers: row.directory?.numbers ?? [],
      people: people.map((record, index) => ({ key: row.partyId + '#' + index, index, record })),
      row,
      ours: ourIds.has(row.partyId),
      status: row.status,
      nameless,
    };
  };
  const units = new Map(records.parties.map((row) => [row.partyId, unitOfRow(row)]));
  /** 合作里提到、册上却查不到的：照编码列出来，不让这段合作不见了。 */
  const ghost = (id: string, name: string | undefined) => {
    if (units.has(id)) return;
    const row = { partyId: id, partyName: name || id, status: 'UNKNOWN', categories: [], serviceCategories: [], contactCount: 0, registeredAt: '', effectiveFrom: '', basis: '', revision: 0, tenantId: '', relationshipCounts: { asHolder: { live: 0, candidate: 0 }, asCounterparty: { live: 0, candidate: 0 } }, heldToward: { parties: 0, names: [] } } as BusinessPartyRecord;
    units.set(id, unitOfRow(row, true));
  };

  const pairs: Relation[] = [];
  const links: Link[] = [];
  for (const record of records.relations) {
    const { relationshipId: id, holderId, counterpartyId, role } = record;
    const stage = stageOf(record, now);
    ghost(holderId, record.holderName);
    ghost(counterpartyId, record.counterpartyName);
    if (record.category === 'DELIVERY' || role === deliveringRole) {
      const scope = readAuthorizedDeliveryScope(record.scope);
      links.push({ id, kind: 'delivery', holderId, otherId: counterpartyId, accountId: scope?.customerAccount ?? '', node: scope?.node ?? '', stage, record });
    } else if (ourIds.has(counterpartyId)) pairs.push({ id, unitId: holderId, companyId: counterpartyId, role, stage, record });
    else if (ourIds.has(holderId)) pairs.push({ id, unitId: counterpartyId, companyId: holderId, role: '~' + role, stage, record });
    else links.push({ id, kind: 'legacy', holderId, otherId: counterpartyId, accountId: '', node: '', stage, record });
  }
  const order = companies.map((c) => c.id);
  pairs.sort((a, b) => rank(roleOrder, a.role) - rank(roleOrder, b.role) || rank(order, a.companyId) - rank(order, b.companyId) || Date.parse(b.record.effectiveStartsAt) - Date.parse(a.record.effectiveStartsAt));
  const relations = byKey(pairs, (r) => r.unitId);
  const linksOf = byKey(links, (l) => l.holderId);
  for (const l of links) if (l.otherId !== l.holderId) put(linksOf, l.otherId, l);
  const book: Book = {
    now,
    companies,
    units: [...units.values()].sort(byName),
    byId: units,
    relations,
    links,
    linksOf,
    contacts,
    accounts: records.accounts && byKey(records.accounts, (a) => a.customerPartyId),
    agreements: records.agreements && byKey(records.agreements, (a) => a.supplier ?? ''),
    steps: new Map(),
    tasks: new Map(),
    words: new Map(),
    records,
  };
  book.steps = new Map(book.units.map((u) => [u.id, stepsFor(book, u)]));
  book.tasks = new Map(book.units.map((u) => [u.id, tasksFor(book, u)]));
  book.words = new Map(book.units.map((u) => [u.id, unitWords(book, u)]));
  return book;
}

export const unitOf = (book: Book, id: string) => book.byId.get(id);
export const companyOf = (book: Book, id: string) => book.companies.find((c) => c.id === id);
export const relationsOf = (book: Book, unitId: string, companyId = '') => (book.relations.get(unitId) ?? []).filter((r) => !companyId || r.companyId === companyId);
export const liveOf = (book: Book, unitId: string, companyId = '') => relationsOf(book, unitId, companyId).filter((r) => r.stage !== 'ENDED');
/** 单位停用以后还要去结束的那几段。待确认的没生效过，没有什么可结束的。 */
export const unendedOf = (book: Book, unitId: string) => liveOf(book, unitId).filter((r) => r.stage !== 'CANDIDATE');
/**
 * 待确认的还能不能去确认。有一方停用了的，确认了也不能再按它办新业务，紧接着又要去结束；历史外部关系登记口不收确认。
 */
export const confirmable = (book: Book, r: PartyRelationshipRecord) =>
  r.status === 'CANDIDATE' && r.category !== 'LEGACY' && [r.holderId, r.counterpartyId].every((id) => unitOf(book, id)?.status !== 'DEACTIVATED');
/** 等人去确认的那几段：待办条、行尾的「去确认」与筛选都按它数。 */
export const waits = (book: Book, r: Relation | Link) => r.stage === 'CANDIDATE' && confirmable(book, r.record);
export const linksOf = (book: Book, unitId: string): readonly Link[] => book.linksOf.get(unitId) ?? [];
export const rolesOf = (book: Book, unitId: string) => [...new Set(liveOf(book, unitId).map((r) => r.role))];
export const openAccountsOf = (book: Book, unitId: string) => (book.accounts?.get(unitId) ?? []).filter((a) => a.status !== 'DEACTIVATED');
export const buysFromUs = (roles: readonly string[]) => roles.some((r) => customerSideRoles.includes(r));
export const sellsToUs = (roles: readonly string[]) => roles.includes('SUPPLIER') || roles.includes('CARRIER_AGENT');
const inForce = (a: { effectiveStartsAt: string; effectiveEndsAt?: string }, now: number) => Date.parse(a.effectiveStartsAt) <= now && (!a.effectiveEndsAt || Date.parse(a.effectiveEndsAt) > now);
/**
 * 每份协议此刻算数的那一版：在用的和定了日子还没开始的，取最后开始的。发布新版不会自动收尾旧版：旧版没到期、没终止、没被收尾就还在用，
 * 哪怕后来出过的新版已经结束。判法与「供应商与采购」是同一个。
 */
export function agreementsOf(book: Book, unitId: string): SupplierAgreementRecord[] {
  const latest = new Map<string, SupplierAgreementRecord>();
  for (const a of book.agreements?.get(unitId) ?? []) {
    if (!['已生效', '待生效'].includes(agreementState(a, book.now))) continue;
    const was = latest.get(a.objectId);
    if (!was || Date.parse(agreementStart(a)) > Date.parse(agreementStart(was))) latest.set(a.objectId, a);
  }
  const end = (a: SupplierAgreementRecord) => Date.parse(agreementEnd(a) ?? '9999-01-01');
  return [...latest.values()].sort((a, b) => end(a) - end(b));
}

// ── 走到哪一步 ──────────────────────────────────────────────

export type StepKey = 'profile' | 'cooperation' | 'account' | 'contract' | 'basis' | 'agreement' | 'authorised';
export type Task = 'confirm' | 'delivery' | 'account' | 'contract' | 'basis' | 'cooperation' | 'agreement' | 'authorised' | 'coming' | 'expired' | 'soon' | 'incomplete' | 'nameless' | 'orphan';
export interface Step {
  key: StepKey;
  label: string;
  /** later：前一步没办，轮不到这一步。unread：那一册没读到，不能说没办。 */
  state: 'ready' | 'missing' | 'later' | 'unread';
  text: string;
  gap: string;
  task?: Task;
  /** 办了，但资料要人看一眼：证照到期、缺联系人或地址。 */
  warn?: string;
}
export const missingOf = (steps: readonly Step[]) => steps.filter((s) => s.state === 'missing');
export const stepsOf = (book: Book, unit: Unit) => book.steps.get(unit.id) ?? [];
/** 只替别人送货的单位不用和我们建立合作。 */
const deliversOnly = (book: Book, unit: Unit) => !relationsOf(book, unit.id).length && linksOf(book, unit.id).some((l) => l.kind === 'delivery' && l.holderId === unit.id && l.stage !== 'ENDED');

function stepsFor(book: Book, unit: Unit): Step[] {
  if (unit.status === 'DEACTIVATED' || unit.nameless) return [];
  const all = relationsOf(book, unit.id);
  // 我方公司的账户与协议登在别家名下，资料登在公司主体上：它自己没有这几步可走。
  if (unit.ours && !all.length) return [];
  const live = all.filter((r) => r.stage !== 'ENDED');
  const roles = [...new Set(live.map((r) => r.role))];
  const steps: Step[] = [];
  const add = (key: StepKey, label: string, state: Step['state'], text: string, gap = '', task?: Task) => steps.push({ key, label, state, text, gap, task });
  const unread = (key: StepKey, label: string) => add(key, label, 'unread', '暂时读不到，不确定办没办');
  const shorts = (list: readonly Relation[]) => book.companies.filter((c) => list.some((r) => r.companyId === c.id)).map((c) => c.short).join('、');

  const revision = book.contacts.get(unit.id)?.profileRevision;
  if (unit.ours) add('profile', '建档', 'ready', '资料登在公司主体上');
  else
    add('profile', '建档', 'ready', (revision ? `资料第 ${revision} 版，` : book.records.contacts ? '还没有登资料，' : '') + (unit.row.contactCount ? `${unit.row.contactCount} 位联系人` : '还没有联系人'));
  const issues = unit.row.directory?.issues ?? [];
  if (!unit.ours && issues.length) steps[0].warn = ['EXPIRED', 'SOON', 'MISSING'].filter((k) => issues.includes(k)).map((k) => issueNames[k]).join('，');

  const firm = live.filter((r) => r.stage === 'EFFECTIVE');
  const waiting = live.filter((r) => r.stage === 'CANDIDATE');
  const coming = live.filter((r) => r.stage === 'SCHEDULED');
  const tail = [waiting.length && firm.length ? `另有 ${waiting.length} 段待确认` : '', coming.length && firm.length ? `另有 ${coming.length} 段还没开始` : ''].filter(Boolean).join('，');
  if (firm.length) add('cooperation', '合作', 'ready', '和 ' + shorts(firm) + ' 合作中' + (tail ? '，' + tail : ''));
  else if (waiting.length) add('cooperation', '合作', 'missing', '和 ' + shorts(waiting) + ' 的合作还没确认', '合作还没确认', waiting.some((r) => waits(book, r)) ? 'confirm' : undefined);
  else if (coming.length) add('cooperation', '合作', 'ready', `和 ${shorts(coming)} 的合作 ${dayText(coming[0].record.effectiveStartsAt)} 开始`);
  else if (all.length) add('cooperation', '合作', 'missing', '和 ' + shorts(all) + ' 的合作已经结束', '合作已结束');
  else if (deliversOnly(book, unit)) add('cooperation', '合作', 'ready', '只替客户送货，不用另建合作');
  else add('cooperation', '合作', 'missing', '还没登记它和我们是什么关系', '还没建立合作', 'cooperation');

  if (unit.ours) return steps;
  // 还没生效的单位不按它办新业务，后面几步都等它生效。
  if (unit.status === 'REGISTERED') {
    const wait = '等单位生效后再办';
    if (buysFromUs(roles)) for (const [key, label] of [['account', '客户账户'], ['contract', '客户合同'], ['basis', '接单依据']] as const) add(key, label, 'later', wait);
    if (sellsToUs(roles)) add('agreement', '供应商协议', 'later', wait);
    if (roles.includes('ACCOUNT_HOLDER')) add('authorised', '账号使用授权', 'later', wait);
    return steps;
  }
  if (buysFromUs(roles)) {
    const accounts = openAccountsOf(book, unit.id);
    const ids = new Set(accounts.map((a) => a.accountId));
    if (!book.accounts) unread('account', '客户账户');
    else if (accounts.length) add('account', '客户账户', 'ready', accounts.length === 1 ? `${accounts[0].accountId}，${dayText(accounts[0].effectiveFrom)} 起` : `${accounts.length} 个：${[...ids].join('、')}`);
    else add('account', '客户账户', 'missing', '还没开，现在接不了它的单。下单、签合同、对账都要用', '还没开客户账户', 'account');
    // 同一份合同换过版的只算一份；截止或退役了的那一版状态不变，不能只看到期日。
    const signed = new Set(book.records.contracts?.filter((c) => ids.has(c.customerAccountId ?? '') && versionInUse(c, new Date(book.now))).map((c) => c.objectId)).size;
    if (!book.records.contracts) unread('contract', '客户合同');
    else if (signed) add('contract', '客户合同', 'ready', `已签 ${signed} 份`);
    else if (accounts.length) add('contract', '客户合同', 'missing', '还没签，价格、时效和赔付照合同算', '还没签客户合同', 'contract');
    else add('contract', '客户合同', 'later', '开了账户才能签');
    const keys = (book.records.keys ?? []).filter((k) => ids.has(k.customerAccountId));
    const by = [...new Set(keys.map((k) => k.versions.find((v) => v.version === k.currentVersion)?.legalEntity).map((id) => book.companies.find((c) => c.entityIds.includes(id ?? ''))?.short ?? id))].filter(Boolean).join('、');
    if (!book.records.keys) unread('basis', '接单依据');
    else if (keys.length) add('basis', '接单依据', 'ready', '由 ' + by + ' 接单');
    else if (signed) add('basis', '接单依据', 'missing', '还没登，要写明哪家公司接、按哪份合同', '还没登接单依据', 'basis');
    else add('basis', '接单依据', 'later', '写明由我们哪家公司接、按哪份合同');
  }
  if (sellsToUs(roles)) {
    const own = agreementsOf(book, unit.id);
    const due = own.filter((a) => agreementDue(a, book.now)).length;
    if (!book.agreements) unread('agreement', '供应商协议');
    else if (own.length) add('agreement', '供应商协议', 'ready', `${own.length} 份在用` + (due ? `，${due} 份快到期` : ''));
    else if (book.agreements.get(unit.id)?.length) add('agreement', '供应商协议', 'missing', '签过的都结束了，成本和对账照协议算', '供应商协议都结束了', 'agreement');
    else add('agreement', '供应商协议', 'missing', '还没签，成本和对账照协议算。只经别家转用、不直接结算的不用签', '还没签供应商协议', 'agreement');
  }
  if (roles.includes('ACCOUNT_HOLDER')) {
    const uses = book.records.uses?.filter((u) => u.grantor === unit.id && u.status === 'PUBLISHED' && inForce(u, book.now)).length ?? 0;
    if (!book.records.uses) unread('authorised', '账号使用授权');
    else if (uses) add('authorised', '账号使用授权', 'ready', `已登记 ${uses} 笔`);
    else add('authorised', '账号使用授权', 'missing', '还没登，登了才能用它的账号出面单', '还没登账号使用授权', 'authorised');
  }
  return steps;
}

/** 列表里那一格：差哪一步；都不差时说现在能做什么。 */
export function readyText(book: Book, unit: Unit): { text: string; missing: boolean } {
  // 状态那一枚已经写了「已停用」「名录里查不到」，这一格说的是还要办什么。
  if (unit.status === 'DEACTIVATED') {
    if (unendedOf(book, unit.id).length) return { text: '还有合作没结束', missing: true };
    if (openAccountsOf(book, unit.id).length) return { text: '还有账户没停用', missing: true };
    return { text: unit.row.deactivatedAt ? `${dayText(unit.row.deactivatedAt)} 停用` : '已停用', missing: false };
  }
  if (unit.nameless) return { text: '先登记这家单位', missing: true };
  if (unit.status === 'REGISTERED') return { text: `${dayText(unit.row.effectiveFrom)} 才生效`, missing: false };
  const steps = stepsOf(book, unit);
  const [first] = missingOf(steps);
  if (first) return { text: first.gap, missing: true };
  if (steps.some((s) => s.state === 'unread')) return { text: '有几步读不到', missing: false };
  const roles = rolesOf(book, unit.id);
  // 我方公司的账户与协议登在别家名下，这里说不出份数。
  if (unit.ours) return { text: '已建立合作', missing: false };
  if (buysFromUs(roles)) return { text: '开户办齐了', missing: false };
  if (!sellsToUs(roles)) return { text: steps.find((s) => s.key === 'cooperation')?.text.startsWith('只替') ? '可以代送' : '已建立合作', missing: false };
  const own = agreementsOf(book, unit.id);
  const due = own.filter((a) => agreementDue(a, book.now)).length;
  return due ? { text: `协议 ${due} 份快到期`, missing: true } : { text: `协议 ${own.length} 份在用`, missing: false };
}

// ── 要办的事 ────────────────────────────────────────────────

/** 数的是「家」还是「段」：待确认与名称对不上按段，别的按家。 */
const taskWords: Record<Task, { text: (n: number) => string; why: string }> = {
  confirm: { text: (n) => `${n} 段合作待确认`, why: '登记了还没确认，确认之前不能照它办业务' },
  delivery: { text: (n) => `${n} 条代送授权待确认`, why: '登记了还没确认，确认之前不能照它交货' },
  account: { text: (n) => `${n} 家还没开客户账户`, why: '下单、签合同、对账都要用客户账户' },
  contract: { text: (n) => `${n} 家还没签客户合同`, why: '价格、时效和赔付照合同算' },
  basis: { text: (n) => `${n} 家还没登接单依据`, why: '没写明由哪家公司接、按哪份合同，委托进来也接不了' },
  cooperation: { text: (n) => `${n} 家还没建立合作`, why: '还没登记它和我们是什么关系' },
  agreement: { text: (n) => `${n} 家没有在用的供应商协议`, why: '成本和对账照协议算' },
  authorised: { text: (n) => `${n} 家的渠道账号还没登使用授权`, why: '登了才能用它的账号出面单' },
  coming: { text: (n) => `${n} 家单位尚未生效`, why: '还没到生效时间，在那之前不按它办新业务' },
  expired: { text: (n) => `${n} 家证照已过期`, why: '资料里的税务或海关登记过了有效期' },
  soon: { text: (n) => `${n} 家证照即将到期`, why: '60 天内到期' },
  incomplete: { text: (n) => `${n} 家资料待补`, why: '没有生效的资料、没有联系人，或没有地址' },
  nameless: { text: (n) => `${n} 段合作查不到单位名称`, why: '合作里写的编码在名录里查不到' },
  orphan: { text: (n) => `${n} 家已停用，还有合作或账户没结束`, why: '停用单位不会连带结束合作、停用账户，要各自处理' },
};
export const taskOrder = Object.keys(taskWords) as Task[];
export const taskWhy = (task: Task) => taskWords[task].why;
export const isTask = (text: string): text is Task => text in taskWords;

function tasksFor(book: Book, unit: Unit): ReadonlySet<Task> {
  // 还没生效的单位只报「尚未生效」，不催它办后面的事。
  const found = new Set<Task>(unit.status === 'REGISTERED' ? [] : missingOf(stepsOf(book, unit)).flatMap((s) => (s.task ? [s.task] : [])));
  const live = liveOf(book, unit.id);
  const issues = unit.row.directory?.issues ?? [];
  if (live.some((r) => waits(book, r))) found.add('confirm');
  if (linksOf(book, unit.id).some((l) => l.kind === 'delivery' && waits(book, l))) found.add('delivery');
  if (unit.status === 'REGISTERED') found.add('coming');
  if (unit.nameless) found.add('nameless');
  if (unit.status === 'DEACTIVATED' && (unendedOf(book, unit.id).length || openAccountsOf(book, unit.id).length)) found.add('orphan');
  if (!unit.ours && unit.status !== 'DEACTIVATED') {
    if (issues.includes('EXPIRED')) found.add('expired');
    if (issues.includes('SOON')) found.add('soon');
    if (issues.includes('MISSING')) found.add('incomplete');
  }
  return found;
}
/** 能替它开客户账户的：买我们的服务、已经生效、一个账户也没有。与「走到哪一步」那张卡同一个判法，账户册没读到时谁也不算。 */
export const lacksAccount = (book: Book, unit: Unit) => book.tasks.get(unit.id)?.has('account') ?? false;
export const issueNames: Record<string, string> = { EXPIRED: '证照已过期', SOON: '证照即将到期', MISSING: '资料待补' };

/** 数的就是点进去看得到的那几家：列表平时不列结束了的合作，和这家公司只剩结束了的合作的单位也就不算。 */
export function tasksOf(book: Book, companyId: string): { task: Task; text: string }[] {
  const units = book.units.filter((u) => !companyId || liveOf(book, u.id, companyId).length > 0);
  const count = (task: Task) => {
    if (task === 'confirm') return units.reduce((n, u) => n + relationsOf(book, u.id, companyId).filter((r) => waits(book, r)).length, 0);
    if (task === 'delivery') return companyId ? 0 : book.links.filter((l) => l.kind === 'delivery' && waits(book, l)).length;
    if (task === 'nameless') {
      const links = companyId ? [] : book.links.filter((l) => l.stage !== 'ENDED' && [l.holderId, l.otherId].some((id) => unitOf(book, id)?.nameless));
      return units.filter((u) => u.nameless).reduce((n, u) => n + liveOf(book, u.id, companyId).length, links.length);
    }
    return units.filter((u) => book.tasks.get(u.id)?.has(task)).length;
  };
  return taskOrder.flatMap((task) => {
    const n = count(task);
    return n ? [{ task, text: taskWords[task].text(n) }] : [];
  });
}

// ── 筛选 ────────────────────────────────────────────────────

export interface Sort {
  key: string;
  dir: 1 | -1;
}
export const defaultSort: Sort = { key: 'name', dir: 1 };
/** 从「筛选」里选的条件；空串就是不限。 */
export interface Conditions {
  type: string;
  status: string;
  service: string;
  extra: DirectoryFilters;
}
export const noConditions: Conditions = { type: '', status: '', service: '', extra: emptyDirectoryFilters };
export interface Filter extends Conditions {
  companyId: string;
  task: Task | '';
  phrase: string;
  ended: boolean;
  sort: Sort;
}
export const noFilter: Filter = { ...noConditions, companyId: '', task: '', phrase: '', ended: false, sort: defaultSort };
export const narrowed = (f: Filter) => !!(f.companyId || f.task || f.phrase.trim() || f.type || f.status || f.service || Object.values(f.extra).some(Boolean));

const tokensOf = (phrase: string) => phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
const bare = (phone = '') => phone.replace(/\D/g, '');
const personWords = ({ record: c }: Person) =>
  [c.name, c.phone, bare(c.phone), c.email, c.department, c.position, ...(c.purposes ?? []).map(purposeName), ...(c.socialAccounts ?? []).flatMap((s) => [s.platform, s.account])].join('\n').toLowerCase();
function unitWords(book: Book, u: Unit): string {
  const relations = relationsOf(book, u.id);
  return [
    u.id,
    u.name,
    u.short,
    u.english,
    u.city,
    ...u.numbers,
    serviceNames(u.services),
    ...(book.contacts.get(u.id)?.names ?? []).map((n) => n.name),
    ...(u.row.externalReferences ?? []).flatMap((x) => [x.system, x.code]),
    ...relations.flatMap((r) => [roleName(r.role), r.record.scope, companyOf(book, r.companyId)?.short, r.id]),
    ...(book.accounts?.get(u.id) ?? []).map((a) => a.accountId),
    // 通讯录没读到时，至少还能按名录行上带的那一位找到这家。
    ...(book.records.contacts ? [] : [u.row.leadContact?.name, u.row.leadContact?.phone]),
  ]
    .join('\n')
    .toLowerCase();
}
const linkWords = (book: Book, l: Link) => [l.id, l.accountId, l.node, l.record.scope, l.record.basis, ...[l.holderId, l.otherId].flatMap((id) => [id, unitOf(book, id)?.name, unitOf(book, id)?.short])].join('\n').toLowerCase();

export interface Seen {
  unit: Unit;
  /** 筛到的那几段，从新到旧前面是在用的。 */
  relations: Relation[];
}
export interface Shown {
  units: Seen[];
  links: Link[];
}
const within = (value: string, since: string | undefined, until: string | undefined) => {
  const at = Date.parse(value);
  return (!since || at >= Date.parse(since)) && (!until || at <= Date.parse(until));
};
/** 角色、合作状态、我方公司三个条件落在同一段合作上：选了「客户」和「待确认」，找的是客户那一段待确认。 */
export function shownOf(book: Book, f: Filter): Shown {
  const tokens = tokensOf(f.phrase);
  const range = directoryConditions(f.extra);
  const companyId = f.companyId || f.extra.companyPartyId;
  const { relationship, registrationCountry, maintenance, hasContact } = f.extra;
  const byRelation = !!(companyId || (f.type && !['OURS', 'NONE'].includes(f.type)) || (relationship && relationship !== 'NONE') || f.task === 'confirm');
  const withEnded = f.ended || relationship === 'ENDED';
  const units = book.units.flatMap((unit): Seen[] => {
    const all = relationsOf(book, unit.id);
    const relations = all.filter(
      (r) =>
        (withEnded || r.stage !== 'ENDED') &&
        (!companyId || r.companyId === companyId) &&
        (!f.type || ['OURS', 'NONE'].includes(f.type) || r.role === f.type) &&
        (!relationship || relationship === 'NONE' || r.stage === relationship) &&
        (f.task !== 'confirm' || waits(book, r)),
    );
    if (byRelation && !relations.length) return [];
    // 我方公司平时不算单位，有内部合作才占一行。
    if (unit.ours && !relations.length && f.type !== 'OURS') return [];
    if (unit.nameless && !relations.length) return [];
    if (f.type === 'OURS' && !unit.ours) return [];
    if (f.type === 'NONE' && (unit.ours || liveOf(book, unit.id).length)) return [];
    if (relationship === 'NONE' && all.length) return [];
    if (f.status && unit.status !== f.status) return [];
    if (f.service && !unit.services.includes(f.service)) return [];
    if (registrationCountry && unit.country !== registrationCountry) return [];
    if (maintenance && !unit.row.directory?.issues.includes(maintenance)) return [];
    if (hasContact && (unit.nameless || String(unit.row.contactCount > 0) !== hasContact)) return [];
    if (!within(unit.row.effectiveFrom, range.effectiveSince?.[0], range.effectiveUntil?.[0])) return [];
    if (!within(unit.row.registeredAt, range.registeredSince?.[0], range.registeredUntil?.[0])) return [];
    if (f.task && !book.tasks.get(unit.id)?.has(f.task)) return [];
    if (tokens.length) {
      const words = book.words.get(unit.id)! + '\n' + unit.people.map(personWords).join('\n');
      if (!tokens.every((t) => words.includes(t))) return [];
    }
    return [{ unit, relations }];
  });
  const linkOnly = f.task === 'delivery' || f.task === 'nameless';
  const links = book.links.filter((l) => {
    if ((f.task && !linkOnly) || companyId || f.service || registrationCountry || maintenance || hasContact || f.extra.effectiveSince || f.extra.effectiveUntil || f.extra.registeredSince || f.extra.registeredUntil || f.status) return false;
    if (f.type && f.type !== (l.kind === 'delivery' ? deliveringRole : '')) return false;
    if (f.task === 'delivery' && (l.kind !== 'delivery' || !waits(book, l))) return false;
    if (f.task === 'nameless' && ![l.holderId, l.otherId].some((id) => unitOf(book, id)?.nameless)) return false;
    if (relationship ? l.stage !== relationship : !withEnded && l.stage === 'ENDED') return false;
    const words = tokens.length ? linkWords(book, l) : '';
    return tokens.every((t) => words.includes(t));
  });
  return { units: sorted(book, units, f.sort), links };
}
const farAway = 8640000000000000;
export const soonestEnd = (relations: readonly Relation[]) => Math.min(farAway, ...relations.map((r) => (r.record.effectiveEndsAt ? Date.parse(r.record.effectiveEndsAt) : farAway)));
function sorted(book: Book, list: Seen[], { key, dir }: Sort): Seen[] {
  const stage = (s: Seen) => rank(stageOrder, missingOf(stepsOf(book, s.unit))[0]?.gap ?? stageDone);
  const by: Record<string, (a: Seen, b: Seen) => number> = {
    code: (a, b) => a.unit.id.localeCompare(b.unit.id),
    'registered-at': (a, b) => Date.parse(a.unit.row.registeredAt) - Date.parse(b.unit.row.registeredAt),
    'effective-from': (a, b) => Date.parse(a.unit.row.effectiveFrom) - Date.parse(b.unit.row.effectiveFrom),
    end: (a, b) => soonestEnd(a.relations) - soonestEnd(b.relations),
    ready: (a, b) => stage(a) - stage(b),
  };
  const compare = by[key] ?? (() => 0);
  return [...list].sort((a, b) => (key === 'name' ? byName(a.unit, b.unit) * dir : compare(a, b) * dir || byName(a.unit, b.unit)));
}
/** 这几位就是要找的：检索词落在联系人自己身上，而不只是落在单位上。没有这样的人时不分主次。 */
export function foundPeople(book: Book, u: Unit, phrase: string): ReadonlySet<string> {
  const tokens = tokensOf(phrase);
  if (!tokens.length) return new Set();
  const unit = book.words.get(u.id)!;
  return new Set(
    u.people.flatMap((p) => {
      const own = personWords(p);
      return tokens.every((t) => own.includes(t) || unit.includes(t)) && tokens.some((t) => own.includes(t)) ? [p.key] : [];
    }),
  );
}
/** 负责这一摊的人，主要的排前面；没标用途的算进日常联系。 */
export function peopleFor(u: Unit, purpose: string): Person[] {
  const own = u.people.filter(({ record: c }) => (c.purposes?.length ? c.purposes.includes(purpose as never) : purpose === 'GENERAL'));
  const lead = (p: Person) => Number(p.record.primaryFor?.includes(purpose as never) ?? false);
  return own.sort((a, b) => lead(b) - lead(a) || a.index - b.index);
}
export const leadOf = (u: Unit): Person | undefined => peopleFor(u, 'GENERAL')[0] ?? peopleFor(u, 'BUSINESS')[0] ?? u.people[0];

// ── 层级 ────────────────────────────────────────────────────

export const dimensions = ['company', 'role', 'stage', 'city'] as const;
export type Dimension = (typeof dimensions)[number];
export const dimensionLabels: Record<Dimension, string> = { company: '我方公司', role: '业务角色', stage: '准备情况', city: '注册城市' };
export const dimensionsOf = (text: string): Dimension[] => (text === 'flat' ? [] : text ? text.split(',').filter((d): d is Dimension => dimensions.includes(d as Dimension)) : ['company', 'role']);
export const dimensionsText = (list: readonly Dimension[]) => list.join(',') || 'flat';
export const placeDimension = (list: readonly Dimension[], dimension: Dimension, at: number): Dimension[] => {
  const was = list.indexOf(dimension);
  const rest = list.filter((d) => d !== dimension);
  rest.splice(was >= 0 && was < at ? at - 1 : at, 0, dimension);
  return rest;
};

/** 没有在用合作的单位分到这几组；代送授权与历史外部关系各成一组，排在最后。 */
const loose = ['none', 'over', 'delivers', 'off', 'ours'] as const;
type Loose = (typeof loose)[number];
const looseLabels: Record<Loose | Link['kind'], string> = { none: '还没建立合作', over: '合作已结束', delivers: '只替客户送货', off: '已停用', ours: '我方公司', delivery: '代送授权', legacy: '历史外部关系' };
export const looseHints: Partial<Record<Loose | Link['kind'], string>> = {
  over: '以前合作过，现在没有在用的合作',
  delivery: '谁可以替客户把货送到网点',
  legacy: '两家外部单位之间的旧关系，只能查看和终止',
};
interface RowPlace {
  key: string;
  level: number;
  guides: boolean[];
  last: boolean;
  position: number;
  siblings: number;
  companyId: string;
  role: string;
}
export type Row = RowPlace &
  (
    | { kind: 'group'; dimension: Dimension | 'loose'; id: string; open: boolean; units: Unit[]; links: Link[]; relations: Relation[] }
    | { kind: 'unit'; unit: Unit; relations: Relation[] }
    | { kind: 'link'; link: Link }
    | { kind: 'bare' }
  );
const stageDone = '都办齐了';
const stageOrder = ['合作还没确认', '还没建立合作', '合作已结束', '还没开客户账户', '还没签客户合同', '还没登接单依据', '供应商协议都结束了', '还没签供应商协议', '还没登账号使用授权', stageDone];
interface Item {
  unit: Unit;
  relation?: Relation;
}
export function groupLabel(book: Book, row: Extract<Row, { kind: 'group' }>): string {
  if (row.dimension === 'loose') return looseLabels[row.id as Loose];
  if (row.dimension === 'company') return companyOf(book, row.id)?.name ?? row.id;
  if (row.dimension === 'role') return roleName(row.id);
  return row.id || '没有登记';
}
function looseOf(book: Book, unit: Unit, type: string): Loose {
  if (unit.ours && type === 'OURS') return 'ours';
  if (unit.status === 'DEACTIVATED') return 'off';
  if (deliversOnly(book, unit)) return 'delivers';
  return relationsOf(book, unit.id).length ? 'over' : 'none';
}

export function treeRows(book: Book, shown: Shown, filter: Filter, order: readonly Dimension[], closed: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  const free = !narrowed({ ...filter, companyId: '' });
  const idOf = ({ unit, relation }: Item, d: Dimension) => (d === 'company' ? relation!.companyId : d === 'role' ? relation!.role : d === 'city' ? unit.city : (missingOf(stepsOf(book, unit))[0]?.gap ?? (unit.status === 'DEACTIVATED' ? '已停用' : stageDone)));
  const compare = (d: Dimension) => (a: string, b: string) => {
    if (d === 'city') return Number(!a) - Number(!b) || a.localeCompare(b, 'zh-CN');
    const list = d === 'company' ? book.companies.map((c) => c.id) : d === 'role' ? roleOrder : stageOrder;
    return rank(list, a) - rank(list, b);
  };
  const own = (list: readonly Item[]) => [...new Map(list.map((x) => [x.unit.id, x.unit])).values()];
  /** `after` 是同一层里后面还有几组：读屏器报「第几个、共几个」要数上它们。 */
  const leaves = (list: readonly Item[], path: string, level: number, guides: boolean[], companyId: string, role: string, after = 0) => {
    const units = [...byKey(list, (i) => i.unit.id).values()];
    units.forEach((same, i) =>
      rows.push({ kind: 'unit', key: path + '/' + same[0].unit.id, level, guides, last: i === units.length - 1 && !after, position: i + 1, siblings: units.length + after, companyId, role, unit: same[0].unit, relations: same.flatMap((x) => (x.relation ? [x.relation] : [])) }),
    );
  };
  const walk = (list: readonly Item[], left: readonly Dimension[], path: string, level: number, guides: boolean[], companyId: string, role: string, after = 0) => {
    const [dimension, ...rest] = left;
    if (dimension === undefined) return leaves(list, path, level, guides, companyId, role, after);
    const groups = byKey(list, (i) => idOf(i, dimension));
    // 还没有往来单位的公司也摆出来：它是拖放的落点。
    if (dimension === 'company' && level === 0 && free) for (const c of book.companies) if (!c.closed && !groups.has(c.id) && (!filter.companyId || c.id === filter.companyId)) groups.set(c.id, []);
    const ids = [...groups.keys()].sort(compare(dimension));
    ids.forEach((id, i) => {
      const inside = groups.get(id)!;
      const key = path + '/' + dimension + ':' + id;
      const last = i === ids.length - 1 && !after;
      const open = !closed.has(key);
      const place = { companyId: dimension === 'company' ? id : companyId, role: dimension === 'role' ? id : role };
      rows.push({ kind: 'group', key, level, guides, last, position: i + 1, siblings: ids.length + after, ...place, dimension, id, open, units: own(inside), links: [], relations: inside.flatMap((x) => (x.relation ? [x.relation] : [])) });
      if (!open) return;
      const inner = level === 0 ? [] : [...guides, !last];
      if (inside.length) walk(inside, rest, key, level + 1, inner, place.companyId, place.role);
      else rows.push({ kind: 'bare', key: key + '|none', level: level + 1, guides: inner, last: true, position: 1, siblings: 1, ...place });
    });
  };

  // 平铺，或只按准备情况、城市分时，没有合作的单位不必单列：那两层照样说得出它在哪一组，按同一个次序混排。
  const byPlace = order.includes('company') || order.includes('role');
  const items: Item[] = [];
  const apart = new Map<Loose, Item[]>();
  // 找待确认的代送授权时只列授权本身，两头的单位不跟着各占几行。
  for (const { unit, relations } of filter.task === 'delivery' ? [] : shown.units) {
    if (relations.length) items.push(...relations.map((relation) => ({ unit, relation })));
    else if (byPlace) put(apart, looseOf(book, unit, filter.type), { unit });
    else items.push({ unit });
  }
  const outside = [
    ...loose.flatMap((id) => (apart.has(id) ? [{ id, units: apart.get(id)!, links: [] as Link[] }] : [])),
    ...(['delivery', 'legacy'] as const).map((id) => ({ id, units: [] as Item[], links: shown.links.filter((l) => l.kind === id) })).filter((g) => g.links.length),
  ];
  walk(items, order, '', 0, [], '', '', outside.length);
  const before = rows.filter((r) => r.level === 0).length;
  outside.forEach(({ id, units, links }, i) => {
    const key = '/loose:' + id;
    const open = !closed.has(key);
    const last = i === outside.length - 1;
    rows.push({ kind: 'group', key, level: 0, guides: [], last, position: before + i + 1, siblings: before + outside.length, companyId: '', role: '', dimension: 'loose', id, open, units: own(units), links, relations: [] });
    if (!open) return;
    leaves(units, key, 1, [], '', '');
    links.forEach((link, n) => rows.push({ kind: 'link', key: key + '/' + link.id, level: 1, guides: [], last: n === links.length - 1, position: n + 1, siblings: links.length, companyId: '', role: '', link }));
  });
  return rows;
}
/** 只有一层时收起来的分组键，「全部收起」用。 */
export const groupKeys = (rows: readonly Row[]) => rows.flatMap((r) => (r.kind === 'group' ? [r.key] : []));

/** 分组那一行的结论：只差同一件事就说那件事，差好几样只报家数。 */
export function groupReady(book: Book, units: readonly Unit[]): string {
  const steps = units.map((u) => stepsOf(book, u));
  const gaps = steps.flatMap((s) => missingOf(s).slice(0, 1).map((m) => m.gap));
  if (!gaps.length) return units.some((u) => u.status !== 'DEACTIVATED') && !steps.flat().some((s) => s.state === 'unread') ? stageDone : '';
  return new Set(gaps).size === 1 ? `${gaps.length} 家${gaps[0]}` : `${gaps.length} 家还有事要办`;
}
/** 「客户 3 · 转售商 1」，一家有几个角色就在几个里各算一次。 */
export function roleCounts(relations: readonly Relation[]): string {
  const live = relations.filter((r) => r.stage !== 'ENDED');
  return roleOrder.flatMap((role) => {
    const n = new Set(live.filter((r) => r.role === role).map((r) => r.unitId)).size;
    return n ? [`${roleName(role)} ${n}`] : [];
  }).join(' · ');
}

/** 树上的一行；`open` 是下面还有东西的那几行才有的。 */
interface TreeLine {
  key: string;
  level: number;
  open?: boolean;
}
export type TreeStep<R> = { focus: string } | { toggle: R } | null;
export function treeStep<R extends TreeLine>(rows: readonly R[], current: string | null, key: string, page: number): TreeStep<R> {
  if (!rows.length) return null;
  const at = rows.findIndex((r) => r.key === current);
  const to = (i: number): TreeStep<R> => ({ focus: rows[Math.max(0, Math.min(rows.length - 1, i))].key });
  if (key === 'Home') return to(0);
  if (key === 'End') return to(rows.length - 1);
  if (at < 0) return key.startsWith('Arrow') || key.startsWith('Page') ? to(0) : null;
  const move = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page }[key];
  if (move) return to(at + move);
  const row = rows[at];
  if (key === 'ArrowRight') return row.open === false ? { toggle: row } : rows[at + 1]?.level > row.level ? to(at + 1) : null;
  if (key === 'ArrowLeft') {
    if (row.open) return { toggle: row };
    for (let i = at - 1; i >= 0; i--) if (rows[i].level < row.level) return to(i);
  }
  return null;
}

// ── 合作矩阵 ────────────────────────────────────────────────

export interface MatrixRow {
  unit: Unit;
  cells: { id: string; companyId: string; relations: Relation[] }[];
}
export interface Matrix {
  columns: Company[];
  groups: { role: string; label: string; rows: MatrixRow[] }[];
}
export function matrixOf(book: Book, filter: Filter): Matrix {
  const wanted = filter.companyId || filter.extra.companyPartyId;
  const columns = book.companies.filter((c) => (!c.closed || book.units.some((u) => relationsOf(book, u.id, c.id).length)) && (!wanted || c.id === wanted));
  // 选了一家公司时仍列出还没和它合作的单位：空着的格子正是这张图要给人看的。
  const { units } = shownOf(book, { ...filter, companyId: '', extra: { ...filter.extra, companyPartyId: '' } });
  const withEnded = filter.ended || filter.extra.relationship === 'ENDED';
  const groups = new Map<string, MatrixRow[]>();
  for (const { unit, relations } of units) {
    const loosely = liveOf(book, unit.id).length || (withEnded && relations.length) ? '' : looseOf(book, unit, filter.type);
    const role = loosely ? '!' + loosely : (rolesOf(book, unit.id)[0] ?? relations[0]?.role ?? '');
    const cells = columns.map((c) => ({ id: unit.id + '|' + c.id, companyId: c.id, relations: relations.filter((r) => r.companyId === c.id) }));
    put(groups, role, { unit, cells });
  }
  const place = (role: string) => (role.startsWith('!') ? 100 + loose.indexOf(role.slice(1) as Loose) : rank(roleOrder, role));
  return { columns, groups: [...groups.keys()].sort((a, b) => place(a) - place(b)).map((role) => ({ role: role.startsWith('!') ? '' : role, label: role.startsWith('!') ? looseLabels[role.slice(1) as Loose] : roleName(role), rows: groups.get(role)! })) };
}
export function gridStep(rows: readonly (readonly string[])[], current: string | null, key: string, page = 10): string | null {
  const step = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1], PageUp: [0, -page], PageDown: [0, page], Home: [0, -rows.length], End: [0, rows.length] } as Record<string, [number, number]>)[key];
  if (!rows.length || !step) return null;
  const y = rows.findIndex((r) => r.includes(current ?? ''));
  if (y < 0) return rows[0][0] ?? null;
  const x = rows[y].indexOf(current!);
  const [dx, dy] = step;
  const row = rows[Math.max(0, Math.min(rows.length - 1, y + dy))];
  return row[Math.max(0, Math.min(row.length - 1, x + dx))] ?? null;
}

// ── 拖放 ────────────────────────────────────────────────────

/** from 是从哪家公司名下拖起来的；从单位自己那一行（合作矩阵）拖起时为空。 */
export interface Source {
  id: string;
  from: string;
  role: string;
  scope?: string;
}
export interface Place {
  companyId: string;
  role?: string;
}
export interface Parties {
  unitId?: string;
  companyId?: string;
  role?: string;
}
export interface Verdict {
  tone: 'go' | 'no';
  text: string;
  parties?: Parties;
}
/** 这家单位能不能和这家公司再登记一段合作；能就是空串。 */
export function cooperateIssue(book: Book, { unitId, companyId, role }: Parties): string {
  const unit = unitId ? unitOf(book, unitId) : undefined;
  const company = companyId ? companyOf(book, companyId) : undefined;
  if (unit?.nameless) return '名录里查不到这家单位，先登记它';
  if (unit?.status === 'DEACTIVATED') return `${unit.short} 已停用，不能再登记合作`;
  if (company?.closed) return `${company.short} 已停用，不能再登记合作`;
  if (unit && company && unit.id === company.id) return '不能和自己合作';
  if (unit && company && role && !role.startsWith('~') && liveOf(book, unit.id, company.id).some((r) => r.role === role)) return `${unit.short} 已经是 ${company.short} 的${roleName(role)}`;
  return '';
}
const formRole = (role: string) => (role.startsWith('~') ? '' : role);
export function verdictOf(book: Book, source: Source, place: Place): Verdict | null {
  const company = companyOf(book, place.companyId);
  if (!company) return { tone: 'no', text: '要放到我们的一家公司上' };
  const unit = unitOf(book, source.id);
  if (!unit || unit.id === company.id) return null;
  const role = formRole(place.role || source.role || rolesOf(book, unit.id)[0] || '');
  if (source.from === company.id && role === formRole(source.role)) return null;
  const issue = cooperateIssue(book, { unitId: unit.id, companyId: company.id, role });
  if (issue) return { tone: 'no', text: issue };
  const parties = { unitId: unit.id, companyId: company.id, role };
  if (liveOf(book, unit.id, company.id).length) return { tone: 'go', text: `再登记一个角色：${company.short} 的${roleName(role)}`, parties };
  return { tone: 'go', text: `和 ${company.short} 建立${unit.ours ? '内部' : ''}合作` + (role ? `，作${roleName(role)}` : ''), parties };
}
