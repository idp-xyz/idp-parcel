// 「客户与合同」的模型：每家客户有哪几个账户，每个账户签了哪几份合同、接单依据登没登、照它去找依据找不找得齐。只算，不取数、
// 不写，node:test 直接跑。
//
// 依据齐不齐由服务端核（listAcceptanceChecks，与接单时同一套判法），这里只把答复译成人话，不另判一遍：前端自己判的口径迟早和接单时
// 的不一样。
import type { AcceptanceCheckRecord, AcceptanceCheckResultRecord, CustomerAccountRecord, CustomerContractRecord, PreAcceptanceControlRecord, ResolutionKeyRecord, ResolutionKeyVersionRecord } from './api';
import { contractVersionKey } from './contract-candidates';
import { productsApart } from './contract-products';
import { buysFromUs, byName, openAccountsOf, rolesOf, shorten, unitOf, untilText, type Book, type Unit } from './party-network';
import { labelOf } from './presentation';
import type { PublicationDraftRecord } from './publication-draft-api';
import { draftPill, readyToPublish } from './publication-draft-flow';
import { publicationKindLabels } from './publication-summary';
import { currentResolutionKey, latestResolutionKey, pendingResolutionKey } from './resolution-key-form';
import { companyShort } from './settlement-cover';
import { versionInUse } from './version-in-use';

type Tone = 'good' | 'warn' | 'info' | 'bad' | 'muted';
export interface Pill {
  label: string;
  tone: Tone;
}

// ── 合同 ────────────────────────────────────────────────────

/** 一份合同的审批稿；客户账户写在正文里，正文没读出来时是空串。 */
export interface ContractDraft {
  record: PublicationDraftRecord;
  accountId: string;
}
export function contractDraftIn(record: PublicationDraftRecord): ContractDraft {
  const body = record.readable ? (record.content as { customerContract?: { contractContent?: { customerAccount?: unknown } } } | null | undefined) : undefined;
  const account = body?.customerContract?.contractContent?.customerAccount;
  return { record, accountId: typeof account === 'string' ? account : '' };
}

/** twin：另一份合同和它同时在用；clash：同一份合同有两版同时在用；gone：都结束了，平时不列。 */
type ContractState = 'twin' | 'clash' | 'ending' | 'pending' | 'later' | 'using' | 'gone';
export interface ContractLine {
  /** 合同编号；同一编号的各版是一行。 */
  key: string;
  accountId: string;
  /** 说了算的那一版：在用的，没有就是还没开始的、最后结束的；一版都没发布过时空着。 */
  record?: CustomerContractRecord;
  versions: CustomerContractRecord[];
  draft?: PublicationDraftRecord;
  control?: PreAcceptanceControlRecord;
  state: ContractState;
  /** 约定的、被后一版截住的、停用的，取最早那个；没有就是无穷。 */
  endsAt: number;
  why: string;
}

// ── 接单依据 ────────────────────────────────────────────────

export interface Basis {
  record: ResolutionKeyRecord;
  /** 此刻用的那一版；都还没到起用时间时是最新的一版。 */
  version: ResolutionKeyVersionRecord;
  next: ResolutionKeyVersionRecord | null;
}

/** 接单要的一种依据找得怎么样。`waived`：合同写明不做。`unsure`：互相指的对不上，说不准是哪一样。 */
/** `unlisted`：合同有，只是写明的可用产品里没有这一个。 */
export type FoundState = 'found' | 'missing' | 'unlisted' | 'conflict' | 'waiting' | 'waived' | 'unsure' | 'unneeded';
export interface Found {
  state: FoundState;
  objectId?: string;
  version?: string;
}
/** 合同写明了可用产品，这一个不在里面：是合同没谈它，不是缺了依据要去补。 */
export const outsideContract = (result: AcceptanceCheckResultRecord) => result.reason === 'CONTRACT_EXCLUDES_SERVICE_PRODUCT';

export function foundOf(result: AcceptanceCheckResultRecord, required: readonly string[], kind: string): Found {
  if (!required.includes(kind)) return { state: 'unneeded' };
  if (kind === 'CUSTOMER_CONTRACT' && outsideContract(result)) return { state: 'unlisted' };
  if (result.missing.includes(kind)) return { state: 'missing' };
  if (result.conflicting.includes(kind)) return { state: 'conflict' };
  if (result.awaitingContract.includes(kind)) return { state: 'waiting' };
  const adopted = result.adopted.find((a) => a.kind === kind);
  if (adopted) return { state: 'found', objectId: adopted.objectId, version: adopted.version };
  if (result.resolution === 'UNIQUELY_RESOLVED') return { state: 'waived' };
  if (kind === 'SERVICE_PRODUCT' && result.serviceProduct) return { state: 'found', objectId: result.serviceProduct };
  return { state: result.missing.length || result.conflicting.length ? 'found' : 'unsure' };
}

/** 合同写明接单前不做财务控制：整份写不做，或写着要做、各项费用却都写明不做。 */
export function waivesControl({ control, record }: Pick<ContractLine, 'control' | 'record'>): boolean {
  const each = record?.bindings ?? [];
  return control?.requirement === 'NOT_APPLICABLE' || (each.length > 0 && each.every((b) => b.inapplicabilityBasis));
}

/** 核对时一样的几个产品并成一组：十个产品缺同一样，说一次。 */
export interface CheckGroup {
  key: string;
  products: string[];
  /** 组里随便哪一个，几样都一样；找到的是哪一份可能不同。 */
  results: AcceptanceCheckResultRecord[];
  ready: boolean;
}
export function checkGroups(check: AcceptanceCheckRecord): CheckGroup[] {
  const groups = new Map<string, CheckGroup>();
  for (const result of check.results) {
    const ready = result.resolution === 'UNIQUELY_RESOLVED';
    const key = ready ? 'ready' : JSON.stringify([result.resolution, result.reason ?? '', result.missing, result.conflicting, result.awaitingContract]);
    const group = groups.get(key) ?? { key, products: [], results: [], ready };
    if (result.serviceProduct) group.products.push(result.serviceProduct);
    group.results.push(result);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => Number(a.ready) - Number(b.ready));
}

export const basisName = (kind: string) => labelOf(publicationKindLabels, kind);
/** 一组产品差什么。 */
export function gapText(group: CheckGroup): string {
  const { missing, conflicting, reason } = group.results[0];
  if (outsideContract(group.results[0])) return '合同里没有';
  if (reason === 'SERVICE_PRODUCT_BASIS_REQUIRED') return '合同限了产品，接单依据还没要服务产品';
  const names = (kinds: readonly string[]) => kinds.map(basisName).join('、');
  const said = [missing.length ? '缺' + names(missing) : '', conflicting.length ? names(conflicting) + '同时有两份在用' : ''].filter(Boolean);
  if (said.length) return said.join('，');
  return reason === 'NAMED_REFERENCE_NOT_CONFIRMED' ? '几样依据互相指的对不上' : '没核出结果';
}

// ── 账户 ────────────────────────────────────────────────────

/** 一个账户走到哪了。`unknown`：接单依据或核对结果没读到，说不准。 */
type AccountState = 'stopped' | 'waiting' | 'contract' | 'basis' | 'gap' | 'ready' | 'unknown';
export interface AccountNode {
  key: string;
  account: CustomerAccountRecord;
  customerId: string;
  contracts: ContractLine[];
  /** null 是没登；undefined 是那一册没读到。 */
  basis: Basis | null | undefined;
  check?: AcceptanceCheckRecord;
  /** 合同列了的那些产品；一个都没核到合同里的，才把合同外的摆出来。 */
  groups: CheckGroup[];
  /** 合同没列、因此不算差什么的产品。 */
  unlisted: string[];
  state: AccountState;
  why: string;
}
export interface CustomerNode {
  id: string;
  name: string;
  short: string;
  unit?: Unit;
  accounts: AccountNode[];
  /** 认不出客户账户的合同。 */
  loose: ContractLine[];
  /** 还没开账户，或单位还没到生效时间。 */
  step: 'account' | 'wait' | '';
}
export interface CustomerCover {
  book: Book;
  customers: CustomerNode[];
  accounts: ReadonlyMap<string, AccountNode>;
  contracts: ReadonlyMap<string, ContractLine>;
  /** 正文没读出来的审批稿，说不出是哪个账户的。 */
  loose: PublicationDraftRecord[];
  /** 服务端核过没有；旧版服务端没有这个口。 */
  checked: boolean;
}

const soon = 30 * 86400000;
const time = (at: string | undefined) => (at ? Date.parse(at) : Infinity);
const natural = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true });
const endOf = (r: CustomerContractRecord) => Math.min(time(r.effectiveEndsAt), time(r.selectionEndsAt), time(r.retiredAt));
const until = (at: number) => untilText(Number.isFinite(at) ? new Date(at).toISOString() : undefined);
export const untilOf = (line: ContractLine) => until(line.endsAt);

function lineOf(key: string, versions: CustomerContractRecord[], drafts: readonly PublicationDraftRecord[], accountId: string, controls: ReadonlyMap<string, PreAcceptanceControlRecord>, now: number): ContractLine {
  const live = versions.filter((v) => versionInUse(v, new Date(now)));
  const begun = live.filter((v) => Date.parse(v.effectiveStartsAt) <= now).sort((a, b) => Date.parse(b.effectiveStartsAt) - Date.parse(a.effectiveStartsAt));
  const coming = live.filter((v) => Date.parse(v.effectiveStartsAt) > now).sort((a, b) => Date.parse(a.effectiveStartsAt) - Date.parse(b.effectiveStartsAt));
  const last = [...versions].sort((a, b) => endOf(b) - endOf(a) || Date.parse(b.effectiveStartsAt) - Date.parse(a.effectiveStartsAt))[0];
  const record = begun[0] ?? coming[0] ?? last;
  // 批过的那一份先办；都没批时取最近交的。
  const draft = [...drafts].sort((a, b) => Number(b.status === 'APPROVED') - Number(a.status === 'APPROVED') || Date.parse(b.submittedAt) - Date.parse(a.submittedAt))[0];
  const endsAt = record ? endOf(record) : Infinity;
  const line = { key, accountId, record, versions, draft, control: record && controls.get(contractVersionKey(record.objectId, record.version)), endsAt };
  const say = (state: ContractState, why = ''): ContractLine => ({ ...line, state, why });
  const next = coming.find((v) => v !== record);
  if (begun.length > 1) return say('clash', `${begun.map((v) => v.version).join('、')} 同时在用，旧的那版要让位`);
  if (!live.length) return draft ? say('pending', record ? `${record.version} 已经结束，新的一版还没发布` : '') : say('gone', record ? '已经结束' : '');
  if (!begun.length) return say('later');
  if (endsAt - now < soon && !next && !draft) return say('ending', '到期以后没有接着的一版');
  return say('using', next ? `${next.version} 到日子接上` : '');
}

export function customerCoverOf(
  book: Book,
  { drafts, controls, checks }: { drafts: readonly ContractDraft[]; controls: ReadonlyMap<string, PreAcceptanceControlRecord>; checks: readonly AcceptanceCheckRecord[] | null },
): CustomerCover {
  const { now, records } = book;
  const accountIds = new Set(records.accounts?.map((a) => a.accountId));

  // 一份合同一行。换过客户账户的照说了算的那一版归。
  const versionsOf = new Map<string, CustomerContractRecord[]>();
  for (const c of records.contracts ?? []) versionsOf.set(c.objectId, [...(versionsOf.get(c.objectId) ?? []), c]);
  const draftsOf = new Map<string, ContractDraft[]>();
  for (const d of drafts) if (d.accountId || versionsOf.has(d.record.objectId)) draftsOf.set(d.record.objectId, [...(draftsOf.get(d.record.objectId) ?? []), d]);
  const contracts = new Map<string, ContractLine>();
  for (const key of new Set([...versionsOf.keys(), ...draftsOf.keys()])) {
    const waiting = draftsOf.get(key) ?? [];
    const line = lineOf(key, versionsOf.get(key) ?? [], waiting.map((d) => d.record), '', controls, now);
    contracts.set(key, { ...line, accountId: line.record?.customerAccountId ?? waiting[0]?.accountId ?? '' });
  }
  // 同一账户、同一范围里两份合同同时在用，接单时选不出是哪一份；各管各的产品的不算。
  const begun = (l: ContractLine) => !!l.record && ['using', 'ending', 'clash', 'twin'].includes(l.state);
  for (const line of contracts.values()) {
    if (!begun(line)) continue;
    const others = [...contracts.values()].filter((o) => o !== line && begun(o) && line.accountId && o.accountId === line.accountId && o.record!.scope === line.record!.scope && !productsApart(o.record!.serviceProductIds, line.record!.serviceProductIds));
    if (others.length) contracts.set(line.key, { ...line, state: 'twin', why: `和 ${others.map((o) => o.key).join('、')} 同时在用，接单时选不出用哪份` });
  }

  const byAccount = new Map<string, ContractLine[]>();
  for (const line of contracts.values()) byAccount.set(line.accountId, [...(byAccount.get(line.accountId) ?? []), line]);
  const keys = new Map(records.keys?.map((k) => [k.customerAccountId, k]));
  const checked = new Map(checks?.map((c) => [c.customerAccountId, c]));
  const nodeOf = (account: CustomerAccountRecord): AccountNode => {
    const own = (byAccount.get(account.accountId) ?? []).sort((a, b) => Number(a.state === 'gone') - Number(b.state === 'gone') || natural(a.key, b.key));
    const key = keys.get(account.accountId);
    const version = key && (currentResolutionKey(key) ?? latestResolutionKey(key));
    const basis = !records.keys ? undefined : key && version ? { record: key, version, next: pendingResolutionKey(key) } : null;
    const check = checked.get(account.accountId);
    const every = check ? checkGroups(check) : [];
    const inside = every.filter((g) => !outsideContract(g.results[0]));
    const groups = inside.length ? inside : every;
    const unlisted = inside.length ? every.filter((g) => outsideContract(g.results[0])).flatMap((g) => g.products) : [];
    const node = { key: account.accountId, account, customerId: account.customerPartyId, contracts: own, basis, check, groups, unlisted };
    const say = (state: AccountState, why = ''): AccountNode => ({ ...node, state, why });
    if (account.status === 'DEACTIVATED') return say('stopped');
    if (Date.parse(account.effectiveFrom) > now) return say('waiting');
    if (records.contracts && !own.some(begun)) {
      const coming = own.find((l) => l.state === 'later') ?? own.find((l) => l.state === 'pending');
      return say('contract', coming ? (coming.state === 'later' ? '合同还没到开始那天' : '合同还没发布') : own.length ? '合同都结束了' : '还没签合同');
    }
    if (basis === null) return say('basis', '还没登接单依据');
    if (!check || !groups.length) return say('unknown');
    const lacking = groups.filter((g) => !g.ready);
    if (!inside.length) return say('gap', '合同列的产品都没在用');
    const total = check.results.length - unlisted.length;
    if (!lacking.length) return say('ready', check.results.some((r) => r.serviceProduct) ? `${total} 个产品` : '');
    const words = lacking.map((g) => (g.results.length < total ? `${g.results.length} 个产品` : '') + gapText(g));
    return say('gap', (lacking.length < groups.length || lacking.length > 1 ? `共 ${total} 个产品，` : '') + words.join('；'));
  };
  const accounts = new Map((records.accounts ?? []).map((a) => [a.accountId, nodeOf(a)]));

  const buyers = book.units.filter((u) => !u.ours && u.status !== 'DEACTIVATED' && buysFromUs(rolesOf(book, u.id))).map((u) => u.id);
  const loose = [...contracts.values()].filter((l) => !accountIds.has(l.accountId));
  const customers = [...new Set([...buyers, ...[...accounts.values()].map((a) => a.customerId), ...(loose.length ? [''] : [])])].map((id): CustomerNode => {
    const unit = unitOf(book, id);
    const own = [...accounts.values()].filter((a) => a.customerId === id).sort((a, b) => Number(a.state === 'stopped') - Number(b.state === 'stopped') || natural(a.key, b.key));
    const name = unit?.name ?? own.find((a) => a.account.customerPartyNameKnown)?.account.customerPartyName ?? (id || (records.accounts ? '认不出客户账户的合同' : '账户册没读到，合同先列在这里'));
    const step = !unit || !records.accounts || openAccountsOf(book, id).length ? '' : unit.status === 'REGISTERED' ? 'wait' : buyers.includes(id) ? 'account' : '';
    return { id, name, short: unit?.short ?? shorten(name), unit, accounts: own, loose: id ? [] : loose, step };
  });
  const quiet = (c: CustomerNode) => !c.accounts.some((a) => a.state !== 'stopped') && !c.loose.length;
  customers.sort((a, b) => Number(a.id === '') - Number(b.id === '') || Number(quiet(a)) - Number(quiet(b)) || (a.unit && b.unit ? byName(a.unit, b.unit) : natural(a.name, b.name)));
  return { book, customers, accounts, contracts, loose: drafts.filter((d) => !d.accountId && !versionsOf.has(d.record.objectId)).map((d) => d.record), checked: checks !== null };
}

// ── 说到哪了 ────────────────────────────────────────────────

const accountPills: Record<AccountState, Pill> = {
  stopped: { label: '已停用', tone: 'muted' },
  waiting: { label: '待生效', tone: 'info' },
  contract: { label: '没有在用的合同', tone: 'warn' },
  basis: { label: '还接不了单', tone: 'warn' },
  gap: { label: '依据没齐', tone: 'bad' },
  ready: { label: '依据齐了', tone: 'good' },
  unknown: { label: '没核到', tone: 'muted' },
};
export function accountPill(node: AccountNode): Pill {
  // 有的产品齐、有的不齐：不是整户接不了。
  if (node.state === 'gap' && node.groups.some((g) => g.ready)) return { label: '部分产品接不了', tone: 'warn' };
  return accountPills[node.state];
}
const contractPills: Record<Exclude<ContractState, 'pending'>, Pill> = {
  twin: { label: '两份同时在用', tone: 'bad' },
  clash: { label: '两版同时在用', tone: 'bad' },
  ending: { label: '快到期', tone: 'warn' },
  later: { label: '待生效', tone: 'info' },
  using: { label: '在用', tone: 'good' },
  gone: { label: '已结束', tone: 'muted' },
};
export const contractPill = (line: ContractLine): Pill => (line.state === 'pending' && line.draft ? draftPill(line.draft) : contractPills[line.state as Exclude<ContractState, 'pending'>]);
/** 已经有一版算数、另有审批稿时的那句话。 */
export const contractWaiting = (line: ContractLine) => (line.draft && line.state !== 'pending' ? `新的一版${draftPill(line.draft).label}` : '');

/** 一家客户走到哪了，写在客户那一行。 */
export function customerNote(c: CustomerNode): string {
  if (c.step === 'account') return '还没开客户账户';
  if (c.step === 'wait') return '单位还没到生效时间';
  if (c.loose.length) return `${c.loose.length} 份`;
  const open = c.accounts.filter((a) => a.state !== 'stopped');
  if (!open.length) return c.accounts.length ? '账户都停用了' : '';
  const lacking = open.filter((a) => a.state === 'contract' || a.state === 'basis' || a.state === 'gap').length;
  const signed = open.reduce((n, a) => n + a.contracts.filter((l) => l.state !== 'gone').length, 0);
  return [`${open.length} 个账户`, signed ? `${signed} 份合同` : '', lacking ? (open.length === 1 ? '还差一步' : `${lacking} 个还差一步`) : ''].filter(Boolean).join('，');
}

/** 我们哪家公司接这个账户的单：写在接单依据上。 */
export const signedBy = (book: Book, node: AccountNode) => (node.basis ? companyShort(book, node.basis.version.legalEntity) : '');

// ── 要办的 ──────────────────────────────────────────────────

export type CustomerTask = 'account' | 'contract' | 'basis' | 'gap' | 'clash' | 'ending' | 'ready' | 'pending';
const contractIs = (task: CustomerTask, l: ContractLine, now: number) =>
  task === 'clash'
    ? l.state === 'twin' || l.state === 'clash'
    : task === 'ending'
      ? l.state === 'ending'
      : task === 'ready'
        ? !!l.draft && readyToPublish({ status: l.draft.status, startsAt: l.draft.effectiveStartsAt }, now) === true
        : task === 'pending'
          ? !!l.draft && l.draft.status !== 'APPROVED'
          : false;
export function customerTasks(cover: CustomerCover): { task: CustomerTask; text: string; why: string }[] {
  const nodes = [...cover.accounts.values()];
  // 停用的账户平时不列，它的合同也不算要办的：点了一条也找不着。
  const lines = [...cover.contracts.values()].filter((l) => cover.accounts.get(l.accountId)?.state !== 'stopped');
  const count = (task: CustomerTask) =>
    task === 'account' ? cover.customers.filter((c) => c.step === 'account').length : task === 'contract' || task === 'basis' || task === 'gap' ? nodes.filter((n) => n.state === task).length : lines.filter((l) => contractIs(task, l, cover.book.now)).length;
  const words: Record<CustomerTask, [(n: number) => string, string]> = {
    account: [(n) => `${n} 家没开账户`, '开了客户账户，才能签合同、下单'],
    contract: [(n) => `${n} 个账户没有在用的合同`, '没有合同，委托接不下来'],
    basis: [(n) => `${n} 个账户没登接单依据`, '没登，系统不知道按哪家公司、哪个范围去找合同和规则'],
    gap: [(n) => `${n} 个账户依据没齐`, '合同签了、接单依据也登了，照着去找时还缺一样或撞了两份'],
    clash: [(n) => `${n} 份合同撞上了`, '同时在用两份，接单时选不出用哪份'],
    ending: [(n) => `${n} 份合同 30 天内到期`, '到期以后没有接着的一版，那天起接不了单'],
    ready: [(n) => `${n} 份合同待发布`, '同事批过了，发布以后才算数'],
    pending: [(n) => `${n} 份合同待审批`, '等同事批准'],
  };
  return (Object.keys(words) as CustomerTask[]).flatMap((task) => {
    const n = count(task);
    return n ? [{ task, text: words[task][0](n), why: words[task][1] }] : [];
  });
}

// ── 排成层级 ────────────────────────────────────────────────

interface CustomerFilter {
  phrase: string;
  task: CustomerTask | '';
  /** 连同停用的账户、结束了的合同一起列。 */
  ended: boolean;
}
interface ShownAccount {
  node: AccountNode;
  contracts: ContractLine[];
  basis: boolean;
}
export interface ShownCustomer {
  customer: CustomerNode;
  accounts: ShownAccount[];
  loose: ContractLine[];
}
type Place = {
  key: string;
  level: number;
  position: number;
  siblings: number;
  last: boolean;
  guides: boolean[];
  open?: boolean;
  customer: CustomerNode;
};
export type CustomerRow = Place & ({ kind: 'customer' } | { kind: 'account'; node: AccountNode } | { kind: 'contract'; line: ContractLine; node?: AccountNode } | { kind: 'basis'; node: AccountNode; basis: Basis });

export function shownCustomers(cover: CustomerCover, filter: CustomerFilter, scopes: ReadonlyMap<string, string> = new Map()): ShownCustomer[] {
  const words = filter.phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const holds = (texts: readonly string[]) => {
    const text = texts.join('\n').toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const scopeWords = (scope: string | undefined) => (scope ? [scope, scopes.get(scope) ?? ''] : []);
  const { task, ended } = filter;
  const { now } = cover.book;
  const linesOf = (lines: readonly ContractLine[], about: readonly string[]) =>
    lines.filter((l) => (l.state !== 'gone' || ended) && holds([...about, l.key, ...l.versions.map((v) => v.version), ...scopeWords(l.record?.scope ?? l.draft?.scope), l.record?.rulePackageId ?? '']) && (!task || contractIs(task, l, now)));
  return cover.customers.flatMap((customer) => {
    const own = [customer.name, customer.short, customer.id];
    const accounts = customer.accounts.flatMap((node): ShownAccount[] => {
      if (node.state === 'stopped' && (!ended || task)) return [];
      const { version } = node.basis ?? {};
      const about = [...own, node.key];
      const byBasis = version ? [version.legalEntity, companyShort(cover.book, version.legalEntity), ...scopeWords(version.scope)] : [];
      const whole = holds([...about, ...byBasis]);
      const mine = !task || node.state === task;
      // 找到的是账户本身、或筛的是账户那几步，底下的合同都列：办这一步要看着它们。
      const contracts = whole && mine ? node.contracts.filter((l) => l.state !== 'gone' || ended) : linesOf(node.contracts, [...about, ...byBasis]);
      return (whole && mine) || contracts.length ? [{ node, contracts, basis: !!node.basis && whole && mine }] : [];
    });
    const loose = linesOf(customer.loose, own);
    const bare = holds(own) && !customer.accounts.some((a) => a.state !== 'stopped' || ended) && !customer.loose.length && (!task || (task === 'account' && customer.step === 'account'));
    return accounts.length || loose.length || bare ? [{ customer, accounts, loose }] : [];
  });
}

export function customerRows(shown: readonly ShownCustomer[], closed: ReadonlySet<string>): CustomerRow[] {
  const rows: CustomerRow[] = [];
  shown.forEach(({ customer, accounts, loose }, i) => {
    const key = 'customer:' + customer.id;
    const under = accounts.length + loose.length;
    const open = under ? !closed.has(key) : undefined;
    rows.push({ kind: 'customer', key, level: 0, position: i + 1, siblings: shown.length, last: i === shown.length - 1, guides: [], open, customer });
    if (!open) return;
    accounts.forEach(({ node, contracts, basis }, j) => {
      const at = 'account:' + node.key;
      const last = j === under - 1;
      const count = contracts.length + Number(basis);
      const unfolded = count ? !closed.has(at) : undefined;
      rows.push({ kind: 'account', key: at, level: 1, position: j + 1, siblings: under, last, guides: [], open: unfolded, customer, node });
      if (!unfolded) return;
      const place = (k: number) => ({ level: 2, position: k + 1, siblings: count, last: k === count - 1, guides: [!last], customer, node });
      contracts.forEach((line, k) => rows.push({ kind: 'contract', key: 'contract:' + line.key, ...place(k), line }));
      if (basis) rows.push({ kind: 'basis', key: 'basis:' + node.key, ...place(count - 1), basis: node.basis! });
    });
    loose.forEach((line, j) => rows.push({ kind: 'contract', key: 'contract:' + line.key, level: 1, position: accounts.length + j + 1, siblings: under, last: j === loose.length - 1, guides: [], customer, line }));
  });
  return rows;
}
export const customerFolds = (shown: readonly ShownCustomer[]) => ({
  customers: shown.filter((s) => s.accounts.length + s.loose.length).map((s) => 'customer:' + s.customer.id),
  accounts: shown.flatMap((s) => s.accounts.filter((a) => a.contracts.length || a.basis).map((a) => 'account:' + a.node.key)),
});

// ── 接单核对 ────────────────────────────────────────────────

/** 接单要的几种依据，按接单时去找的先后。 */
export const basisKinds = ['SERVICE_PRODUCT', 'CUSTOMER_CONTRACT', 'ACCEPTANCE_RULE_PACKAGE', 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY', 'SETTLEMENT_POLICY', 'CREDIT_POLICY', 'CUSTOMER_SERVICE_RULE', 'AUTHORIZATION_RULE', 'SUPPLIER_AGREEMENT'] as const;
/** 有账户要的那几列才摆。 */
export const kindsNeeded = (nodes: readonly AccountNode[]) => basisKinds.filter((kind) => nodes.some((n) => n.basis?.version.requiredBases.includes(kind)));

// ── 照着签、照着登 ──────────────────────────────────────────

/** 拖起来的是哪一样：一份合同，或一个账户的接单依据。 */
export type Lifted = { contract: string } | { basis: string };
export interface LiftVerdict {
  tone: 'go' | 'no';
  text: string;
  accountId: string;
}
/** 照着签的合同要有正文可抄；只剩审批稿的还没定下来，不拿来当样子。 */
export const liftable = (line: ContractLine) => !!line.record;
/** 放到这个账户上会怎样；放回自己身上是 null。 */
export function liftVerdict(cover: CustomerCover, lifted: Lifted, accountId: string): LiftVerdict | null {
  const target = cover.accounts.get(accountId);
  if (!target) return null;
  const say = (tone: LiftVerdict['tone'], text: string): LiftVerdict => ({ tone, text, accountId });
  if ('contract' in lifted) {
    const line = cover.contracts.get(lifted.contract);
    if (!line || line.accountId === accountId) return null;
    if (target.state === 'stopped') return say('no', '这个账户已经停用');
    return liftable(line) ? say('go', `照 ${line.key} 给它签一份`) : say('no', '这份还没发布，照不了');
  }
  if (lifted.basis === accountId) return null;
  if (target.state === 'stopped') return say('no', '这个账户已经停用');
  return say('go', target.basis ? `改成和 ${lifted.basis} 一样，登第 ${Math.max(...target.basis.record.versions.map((v) => v.version)) + 1} 版` : `照 ${lifted.basis} 登接单依据`);
}
