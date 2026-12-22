// 结算政策「按客户」的模型：每家客户有哪几份合同，每份合同的每项费用怎么结、还差哪几项。只算，不取数、不写，node:test 直接跑。
//
// 接单时按六样去找结算政策：合同的哪一版、我们哪家公司、和谁结、哪项费用、什么币种、什么时候；找不到或找到两条都停下来。这里按
// 同样的六样归，缺的、撞的、快断的才说得准。
import type { CustomerAccountRecord, CustomerContractRecord, ResolutionKeyVersionRecord, SettlementPolicyRecord } from './api';
import { buysFromUs, byName, dayText, liveOf, openAccountsOf, rolesOf, shorten, unitOf, untilText, type Book, type Unit } from './party-network';
import { labelOf, settlementMethodLabels } from './presentation';
import type { PublicationDraftRecord } from './publication-draft-api';
import { versionInUse } from './version-in-use';

/** 一份审批稿。列表只给版本信息，怎么结要逐份读正文；正文读不出来时没有 `body`。 */
export interface SettlementDraft {
  objectId: string;
  version: string;
  status: string;
  startsAt: string;
  endsAt?: string;
  returnReason?: string;
  /** 发布时要报的就是批过的这一份，对不上服务端不发。 */
  digests: { content: string; shell: string };
  body?: { method: string; legalEntity: string; counterparty: string; contract: string; chargeScope: string; currency: string };
}
/** 审批稿的正文是一份不定形的文档，要的几格都在才算读得出来。 */
export function settlementDraftOf(record: Pick<PublicationDraftRecord, 'objectId' | 'version' | 'status' | 'effectiveStartsAt' | 'effectiveEndsAt' | 'returnReason' | 'contentDigest' | 'shellDigest'>, content: unknown): SettlementDraft {
  const body = (content as { settlementPolicy?: Record<string, unknown> } | null | undefined)?.settlementPolicy;
  const whole = !!body && ['method', 'legalEntity', 'counterparty', 'contract', 'chargeScope', 'currency'].every((key) => typeof body[key] === 'string');
  const { objectId, version, status, returnReason } = record;
  return { objectId, version, status, startsAt: record.effectiveStartsAt, endsAt: record.effectiveEndsAt, returnReason, digests: { content: record.contentDigest, shell: record.shellDigest }, body: whole ? (body as unknown as SettlementDraft['body']) : undefined };
}
/** 结算政策的一版。 */
export interface Term {
  key: string;
  record: SettlementPolicyRecord;
  stage: 'now' | 'later' | 'past';
  startsAt: number;
  /** 约定的、被后一版截住的、停用的，取最早那个；没有就是无穷。 */
  endsAt: number;
}
/** gone：以前定过、如今不用再定的一项，平时不列。 */
type FeeState = 'clash' | 'missing' | 'over' | 'ending' | 'pending' | 'later' | 'using' | 'gone';
export interface Fee {
  key: string;
  contractKey: string;
  chargeScope: string;
  /** 主体编号；只知道合同上有这项费用、还说不出由谁收时是空串，后两格同。 */
  legalEntity: string;
  counterparty: string;
  currency: string;
  /** 接单时会用上的那一条。 */
  term?: Term;
  terms: Term[];
  draft?: SettlementDraft;
  /** 同一项另外的审批稿：两个人各定了一份，只能发布一份。 */
  rivals: SettlementDraft[];
  state: FeeState;
  /** 接单依据写明要找这一项。 */
  needed: boolean;
  /** 合同上一版定过的那一条，新版还没定。 */
  carry?: Term;
  why: string;
}
export interface CoverContract {
  key: string;
  objectId: string;
  version: string;
  record?: CustomerContractRecord;
  customerId: string;
  accountId: string;
  stage: 'now' | 'later' | 'past' | 'unlisted';
  startsAt: number;
  endsAt: number;
  fees: Fee[];
  /** 这个客户账户的接单依据，此刻用的那一版在前；没登是空的，没读到是 null。 */
  basis: ResolutionKeyVersionRecord[] | null;
}
interface CoverCustomer {
  id: string;
  name: string;
  short: string;
  unit?: Unit;
  accounts: CustomerAccountRecord[];
  contracts: CoverContract[];
  /** 还不能定怎么结时先要办的那一步。 */
  step: 'account' | 'contract' | 'wait' | '';
}
export interface Cover {
  book: Book;
  customers: CoverCustomer[];
  contracts: ReadonlyMap<string, CoverContract>;
  fees: ReadonlyMap<string, Fee>;
  /** 读面带不带状态：不带时看不出旧版收没收尾。 */
  standing: boolean;
  /** 正文读不出来的审批稿，摆不进任何一份合同。 */
  loose: SettlementDraft[];
}

const soon = 30 * 86400000;
const time = (at: string | undefined) => (at ? Date.parse(at) : Infinity);
const contractKeyOf = (c: { objectId: string; version: string }) => JSON.stringify([c.objectId, c.version]);
export const termKeyOf = (r: { objectId: string; version: string }) => r.objectId + '@' + r.version;
export const methodName = (method: string) => labelOf(settlementMethodLabels, method);
export const companyOfEntity = (book: Book, legalEntity: string) => book.companies.find((c) => c.entityIds.includes(legalEntity));
const until = (at: number) => untilText(new Date(at).toISOString());
export const companyShort = (book: Book, legalEntity: string) => companyOfEntity(book, legalEntity)?.short ?? legalEntity;
export const partyShort = (book: Book, id: string) => unitOf(book, id)?.short ?? id;

function termOf(record: SettlementPolicyRecord, now: number): Term {
  const startsAt = Date.parse(record.effectiveStartsAt);
  const endsAt = Math.min(time(record.effectiveEndsAt), time(record.selectionEndsAt), time(record.retiredAt));
  const over = endsAt <= now || (record.status !== undefined && !versionInUse({ ...record, status: record.status }, new Date(now)));
  return { key: termKeyOf(record), record, stage: over ? 'past' : startsAt > now ? 'later' : 'now', startsAt, endsAt };
}

/**
 * 读面上合同只有「编号加版本」合成的一个标签。拼法归领域一处，这里不去认分隔符：在每个位置断开试一次，两头对得上册上某份合同的
 * 就是它。
 */
export function contractOfLabel<T>(known: ReadonlyMap<string, T>, label: string): T | undefined {
  for (let at = 1; at < label.length - 1; at++) {
    const found = known.get(contractKeyOf({ objectId: label.slice(0, at), version: label.slice(at + 1) }));
    if (found) return found;
  }
  return undefined;
}

/** 批过的稿这会儿发布得了没有；还没批的不谈，是 null。起点还没到的，服务端要等到那天才收。 */
export const readyToPublish = (d: SettlementDraft, now: number) => (d.status === 'APPROVED' ? Date.parse(d.startsAt) <= now : null);

/** 同一项还有别的审批稿时提醒一句：都发布出去就撞上了。 */
export const rivalWords = (rivals: readonly SettlementDraft[]) => (rivals.length ? `${rivals.map((d) => `${d.objectId} ${d.version}`).join('、')} 也在审批，只能发布一份` : '');

type Seed = Omit<Fee, 'key' | 'contractKey' | 'state' | 'why' | 'term'>;
const cellOf = (f: Pick<Seed, 'chargeScope' | 'legalEntity' | 'counterparty' | 'currency'>) => JSON.stringify([f.chargeScope, f.legalEntity, f.counterparty, f.currency]);
const natural = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true });

/** 接单依据里还算数的各版要找的结算政策：此刻用的和登好了还没到日子的；范围不是这份合同的，它找的就不是这一份。 */
function needsOf(basis: readonly ResolutionKeyVersionRecord[] | null, scope: string | undefined) {
  return (basis ?? []).flatMap((v) => (v.settlement && v.requiredBases.includes('SETTLEMENT_POLICY') && v.scope === scope ? [{ legalEntity: v.legalEntity, ...v.settlement }] : []));
}

function feesOf(contract: Omit<CoverContract, 'fees'>, terms: readonly Term[], drafts: readonly SettlementDraft[], previous: readonly Term[], book: Book): Fee[] {
  const seeds = new Map<string, Seed>();
  const seedOf = (cell: Pick<Seed, 'chargeScope' | 'legalEntity' | 'counterparty' | 'currency'>): Seed => {
    const found = seeds.get(cellOf(cell));
    if (found) return found;
    const { chargeScope, legalEntity, counterparty, currency } = cell;
    const seed: Seed = { chargeScope, legalEntity, counterparty, currency, terms: [], rivals: [], needed: false };
    seeds.set(cellOf(cell), seed);
    return seed;
  };
  for (const t of terms) seedOf(t.record).terms.push(t);
  // 合同结束了，就不再问它还缺什么。
  const past = contract.stage === 'past';
  if (!past) for (const need of needsOf(contract.basis, contract.record?.scope)) seedOf(need).needed = true;
  // 同一项有几份审批稿时，离发布最近的那份排前面，其余的记在旁边，一份都不丢。
  const ahead = (d: SettlementDraft) => Number(d.status !== 'APPROVED');
  for (const d of [...drafts].sort((a, b) => ahead(a) - ahead(b) || natural(a.objectId, b.objectId) || natural(a.version, b.version))) {
    if (!d.body) continue;
    const seed = seedOf(d.body);
    if (seed.draft) seed.rivals.push(d);
    else seed.draft = d;
  }
  const settled = (seed: Seed) => seed.terms.some((t) => t.stage !== 'past') || !!seed.draft;
  const about = (scope: string) => [...seeds.values()].filter((s) => s.chargeScope === scope);
  for (const { chargeScope } of (!past && contract.record?.bindings) || []) if (!about(chargeScope).length) seedOf({ chargeScope, legalEntity: '', counterparty: '', currency: '' });
  // 合同出了新版，上一版定的不会跟过来。这项费用新版上已经定过（哪怕换了币种）就不再催。
  for (const t of past ? [] : previous) {
    const { chargeScope, legalEntity, currency } = t.record;
    const here = about(chargeScope);
    if (here.some(settled)) continue;
    const open = here.find((s) => (!s.legalEntity || s.legalEntity === legalEntity) && (!s.currency || s.currency === currency));
    // 接单依据写明了这项费用要什么币种，和上一版对不上的照它来，不再提上一版那个。
    if (!open && here.some((s) => s.needed)) continue;
    if (open?.legalEntity === '') seeds.delete(cellOf(open));
    seedOf(open?.legalEntity ? open : t.record).carry = t;
  }
  const at = Math.max(book.now, Number.isFinite(contract.startsAt) ? contract.startsAt : book.now);
  const fees = [...seeds.values()].map((seed): Fee => {
    const live = seed.terms.filter((t) => t.stage !== 'past').sort((a, b) => b.startsAt - a.startsAt || natural(b.record.version, a.record.version));
    const cover = live.filter((t) => t.startsAt <= at && t.endsAt > at);
    const last = [...seed.terms].sort((a, b) => b.endsAt - a.endsAt || b.startsAt - a.startsAt)[0];
    const base = { ...seed, terms: seed.terms.sort((a, b) => b.startsAt - a.startsAt), key: JSON.stringify([contract.key, cellOf(seed)]), contractKey: contract.key };
    const say = (state: FeeState, why: string, term?: Term): Fee => ({ ...base, state, why, term });
    if (past) return say(last ? 'gone' : 'pending', '', last);
    // 读面没有状态时看不出旧版收没收尾，只当最后开始的那一条在用。
    if (cover.length > 1 && cover.every((t) => t.record.status !== undefined)) {
      const own = cover.every((t) => t.record.objectId === cover[0].record.objectId);
      const others = [...new Set(cover.slice(1).map((t) => t.record.objectId))].filter((id) => id !== cover[0].record.objectId);
      return say('clash', own ? `${cover.map((t) => t.record.version).reverse().join(' 和 ')} 同时有效，接单会停下来` : `和 ${others.join('、')} 重了，接单会停下来`, cover[0]);
    }
    if (cover.length) {
      const [term] = cover;
      const followed = live.some((t) => t !== term && t.startsAt <= term.endsAt && t.endsAt > term.endsAt);
      // 合同自己也到那天为止的，不用单独续。
      if (term.endsAt - book.now <= soon && term.endsAt < contract.endsAt && !followed && !seed.draft) return say('ending', `只定${until(term.endsAt)}，合同还没到期`, term);
      return say('using', '', term);
    }
    if (live.length) return say('later', `${dayText(live[live.length - 1].record.effectiveStartsAt)} 起`, live[live.length - 1]);
    if (seed.draft) return say('pending', rivalWords(seed.rivals) || (readyToPublish(seed.draft, book.now) === false ? `${dayText(seed.draft.startsAt)} 才能发布` : ''));
    const others = about(seed.chargeScope).filter((s) => s !== seed && settled(s));
    if (!seed.needed && others.length) return say('gone', '', last);
    if (last) return say('over', `只定${until(last.endsAt)}，之后没有再定`, last);
    if (seed.needed && others.length) {
      const [other] = others;
      const odd = other.currency !== seed.currency ? [other.currency, seed.currency] : (other.legalEntity !== seed.legalEntity ? [other.legalEntity, seed.legalEntity].map((id) => companyShort(book, id)) : [other.counterparty, seed.counterparty].map((id) => partyShort(book, id)));
      return say('missing', `现在定的是 ${odd[0]}，接单依据要 ${odd[1]}`);
    }
    if (seed.carry) return say('missing', `合同上一版是${methodName(seed.carry.record.method)}`);
    return say('missing', seed.needed ? '接单依据要找它，还没定' : '合同上有这项费用，还没定');
  });
  return fees.sort((a, b) => natural(a.chargeScope, b.chargeScope) || natural(a.currency, b.currency) || natural(a.legalEntity, b.legalEntity));
}

export function coverOf(book: Book, policies: readonly SettlementPolicyRecord[], drafts: readonly SettlementDraft[]): Cover {
  const { now, records } = book;
  const terms = policies.map((record) => termOf(record, now));
  const accounts = new Map(records.accounts?.map((a) => [a.accountId, a]));
  const bases = new Map(records.keys?.map((k) => [k.customerAccountId, k.versions.filter((v) => v.version >= k.currentVersion).sort((a, b) => a.version - b.version)]));
  const known = new Map((records.contracts ?? []).map((c) => [contractKeyOf(c), c]));

  // 每条政策、每份审批稿认到合同的一版；册上没有的按标签自成一份，不丢下。
  const placed = new Map<string, { terms: Term[]; drafts: SettlementDraft[]; payer: string }>();
  const place = (label: string, payer: string) => {
    const record = contractOfLabel(known, label);
    const key = record ? contractKeyOf(record) : 'label:' + label;
    const at = placed.get(key) ?? { terms: [], drafts: [], payer };
    placed.set(key, at);
    return at;
  };
  for (const t of terms) place(t.record.contractLabel, t.record.counterparty).terms.push(t);
  for (const d of drafts) if (d.body) place(d.body.contract, d.body.counterparty).drafts.push(d);

  const contracts = new Map<string, CoverContract>();
  for (const [key, record] of known) {
    const own = placed.get(key);
    const startsAt = Date.parse(record.effectiveStartsAt);
    const stage = !versionInUse(record, new Date(now)) ? 'past' : startsAt > now ? 'later' : 'now';
    if (stage === 'past' && !own) continue;
    const accountId = record.customerAccountId ?? '';
    const shell = {
      key,
      objectId: record.objectId,
      version: record.version,
      record,
      accountId,
      customerId: accounts.get(accountId)?.customerPartyId ?? own?.payer ?? '',
      stage,
      startsAt,
      endsAt: Math.min(time(record.effectiveEndsAt), time(record.selectionEndsAt), time(record.retiredAt)),
      basis: records.keys ? (bases.get(accountId) ?? []) : null,
    } as const;
    const before = (records.contracts ?? []).filter((c) => c.objectId === record.objectId && Date.parse(c.effectiveStartsAt) < startsAt).sort((a, b) => Date.parse(b.effectiveStartsAt) - Date.parse(a.effectiveStartsAt))[0];
    const carried = new Map<string, Term>();
    for (const t of before ? (placed.get(contractKeyOf(before))?.terms ?? []) : []) {
      const was = carried.get(cellOf(t.record));
      if (!was || t.startsAt > was.startsAt) carried.set(cellOf(t.record), t);
    }
    contracts.set(key, { ...shell, fees: feesOf(shell, own?.terms ?? [], own?.drafts ?? [], [...carried.values()], book) });
  }
  for (const [key, own] of placed) {
    if (contracts.has(key)) continue;
    const label = key.slice('label:'.length);
    const shell = { key, objectId: label, version: '', accountId: '', customerId: own.payer, stage: 'unlisted', startsAt: NaN, endsAt: Infinity, basis: [] } as const;
    contracts.set(key, { ...shell, basis: [], fees: feesOf({ ...shell, basis: [] }, own.terms, own.drafts, [], book) });
  }

  const byCustomer = new Map<string, CoverContract[]>();
  for (const c of contracts.values()) byCustomer.set(c.customerId, [...(byCustomer.get(c.customerId) ?? []), c]);
  const buyers = book.units.filter((u) => !u.ours && u.status !== 'DEACTIVATED' && buysFromUs(rolesOf(book, u.id))).map((u) => u.id);
  const customers = [...new Set([...buyers, ...byCustomer.keys()])].map((id): CoverCustomer => {
    const unit = unitOf(book, id);
    const own = (byCustomer.get(id) ?? []).sort((a, b) => natural(a.objectId, b.objectId) || (b.startsAt || 0) - (a.startsAt || 0));
    const open = openAccountsOf(book, id);
    const live = own.some((c) => c.stage !== 'past');
    const step = live || !unit ? '' : unit.status === 'REGISTERED' ? 'wait' : !records.accounts ? '' : !open.length ? 'account' : records.contracts ? 'contract' : '';
    const unnamed = id || '没写客户账户的合同';
    return { id, name: unit?.name ?? unnamed, short: unit?.short ?? shorten(unnamed), unit, accounts: open, contracts: own, step: buyers.includes(id) ? step : '' };
  });
  customers.sort((a, b) => Number(!a.contracts.some((c) => c.stage !== 'past')) - Number(!b.contracts.some((c) => c.stage !== 'past')) || (a.unit && b.unit ? byName(a.unit, b.unit) : natural(a.name, b.name)));
  return {
    book,
    customers,
    contracts,
    fees: new Map([...contracts.values()].flatMap((c) => c.fees.map((f) => [f.key, f]))),
    standing: policies.every((p) => p.status !== undefined),
    loose: drafts.filter((d) => !d.body),
  };
}

// ── 要办的 ──────────────────────────────────────────────────

export type CoverTask = 'clash' | 'missing' | 'ending' | 'ready' | 'pending';
const lacks = (f: Fee) => f.state === 'missing' || f.state === 'over';
/** 一项都没有的合同也算没定。 */
export const lacksTerms = (c: CoverContract) => c.stage !== 'past' && (c.fees.some(lacks) || !c.fees.length);
const isTaskOf = (task: CoverTask, f: Fee, now: number) => (task === 'missing' ? lacks(f) : task === 'ready' ? !!f.draft && readyToPublish(f.draft, now) === true : task === 'pending' ? !!f.draft && f.draft.status !== 'APPROVED' : f.state === task);
export function coverTasks(cover: Cover): { task: CoverTask; text: string; why: string }[] {
  const live = [...cover.contracts.values()].filter((c) => c.stage !== 'past');
  const fees = live.flatMap((c) => c.fees);
  const count = (task: CoverTask) => (task === 'missing' ? live.filter(lacksTerms).length : fees.filter((f) => isTaskOf(task, f, cover.book.now)).length);
  const words: Record<CoverTask, [(n: number) => string, string]> = {
    clash: [(n) => `${n} 项有两条同时有效`, '接单时找到两条，会停下来等人处理'],
    missing: [(n) => `${n} 份合同没定全`, '没定的那几项，接单时找不到怎么结'],
    ending: [(n) => `${n} 项 30 天内到期`, '合同还没到期，结法先到了'],
    ready: [(n) => `${n} 项待发布`, '同事批过了，发布以后才算数'],
    pending: [(n) => `${n} 项待审批`, '等同事批准'],
  };
  return (Object.keys(words) as CoverTask[]).flatMap((task) => {
    const n = count(task);
    return n ? [{ task, text: words[task][0](n), why: words[task][1] }] : [];
  });
}

const feePills: Record<Exclude<FeeState, 'pending'>, { label: string; tone: 'good' | 'warn' | 'info' | 'bad' | 'muted' }> = {
  clash: { label: '两条同时有效', tone: 'bad' },
  missing: { label: '还没定', tone: 'warn' },
  over: { label: '已到期', tone: 'bad' },
  ending: { label: '快到期', tone: 'warn' },
  later: { label: '待生效', tone: 'info' },
  using: { label: '在用', tone: 'good' },
  gone: { label: '不再用', tone: 'muted' },
};
export const draftPill = (d: SettlementDraft) =>
  d.status === 'APPROVED' ? { label: '待发布', tone: 'info' as const } : d.returnReason ? { label: '已退回', tone: 'warn' as const } : { label: '待审批', tone: 'info' as const };
export const feePill = (f: Fee) => (f.state === 'pending' ? draftPill(f.draft!) : feePills[f.state]);

/** 已经有一条算数、另有审批稿时的那句话：同一个编号是在出新版，换了编号的发布出去会和现在这条撞上。 */
export function waitingWords({ term, draft, rivals, state }: Fee): string {
  if (!draft || state === 'pending') return '';
  const label = draftPill(draft).label;
  const said = !term || term.record.objectId === draft.objectId ? '新的一版' + label : `${draft.objectId} ${draft.version} ${label}，发布了会和这条撞上`;
  return [said, rivalWords(rivals)].filter(Boolean).join('；');
}

/** 只有审批稿、还没有一条算数的几项。 */
export const unpublished = (c: CoverContract) => c.fees.filter((f) => f.state === 'pending').length;

/** 一家客户走到哪了，写在客户那一行。 */
export function customerNote(c: CoverCustomer): string {
  if (c.step === 'account') return '还没开客户账户，开了才能签合同';
  if (c.step === 'contract') return '有客户账户，没有在用的合同';
  if (c.step === 'wait') return '单位还没到生效时间';
  const live = c.contracts.filter((k) => k.stage !== 'past');
  if (!live.length) return c.contracts.length ? '合同都结束了' : '';
  const lacking = live.filter(lacksTerms).length;
  const waiting = live.reduce((n, k) => n + unpublished(k), 0);
  return `${live.length} 份合同，` + (lacking ? `${lacking} 份没定全` : waiting ? `${waiting} 项还没发布` : '怎么结都定了');
}
/** 一份合同定到哪了，写在合同那一行。 */
export function contractWords(c: CoverContract): string {
  const fees = c.fees.filter((f) => f.state !== 'gone');
  if (!fees.length) return '还没定怎么结';
  const lacking = fees.filter(lacks).length;
  const waiting = unpublished(c);
  return lacking ? `${fees.length} 项费用，${lacking} 项没定` : waiting ? `${fees.length} 项费用，${waiting} 项还没发布` : `${fees.length} 项费用都定了`;
}

// ── 排成层级 ────────────────────────────────────────────────

interface CoverFilter {
  phrase: string;
  task: CoverTask | '';
  /** 连同已经结束的合同、不再用的结法一起列。 */
  ended: boolean;
}
export type CoverRow = {
  key: string;
  level: number;
  position: number;
  siblings: number;
  last: boolean;
  /** 上面各层在这一行还要不要接着往下画竖线。 */
  guides: boolean[];
  /** 下面还有东西的才有。 */
  open?: boolean;
  customer: CoverCustomer;
} & ({ kind: 'customer' } | { kind: 'contract'; contract: CoverContract } | { kind: 'fee'; contract: CoverContract; fee: Fee });

const customerWords = (c: CoverCustomer) => [c.name, c.short, c.id, ...c.accounts.map((a) => a.accountId)];
const contractSearch = (c: CoverContract, scopes: ReadonlyMap<string, string>) => [c.objectId, c.version, c.accountId, c.record?.scope ?? '', scopes.get(c.record?.scope ?? '') ?? ''];
/** 这一项眼下写着的结法：定好的那一条，没有就是审批稿上的。 */
export const methodOf = (f: Fee) => f.term?.record.method ?? f.draft?.body?.method;
const feeSearch = (book: Book, f: Fee) => [f.chargeScope, f.currency, f.legalEntity, companyShort(book, f.legalEntity), f.counterparty, partyShort(book, f.counterparty), methodName(methodOf(f) ?? ''), f.draft?.objectId ?? '', ...f.terms.map((t) => t.record.objectId)];

/** 收着的客户与合同也算在内：数、全选都按筛出来的，不按眼下展开的。 */
export function shownCustomers(cover: Cover, filter: CoverFilter, scopes: ReadonlyMap<string, string> = new Map()): { customer: CoverCustomer; contracts: { contract: CoverContract; fees: Fee[] }[] }[] {
  const words = filter.phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const holds = (texts: readonly string[]) => {
    const text = texts.join('\n').toLowerCase();
    return words.every((w) => text.includes(w));
  };
  return cover.customers.flatMap((customer) => {
    const own = customerWords(customer);
    const contracts = customer.contracts.flatMap((contract) => {
      if (contract.stage === 'past' && !filter.ended) return [];
      const about = [...own, ...contractSearch(contract, scopes)];
      const whole = holds(about);
      const listed = contract.fees.filter((f) => f.state !== 'gone' || filter.ended);
      const fees = listed.filter((f) => (whole || holds([...about, ...feeSearch(cover.book, f)])) && (!filter.task || isTaskOf(filter.task, f, cover.book.now)));
      const bare = !listed.length && whole && (!filter.task || (filter.task === 'missing' && lacksTerms(contract)));
      return fees.length || bare ? [{ contract, fees }] : [];
    });
    // 没有合同可列的客户，只在没按「要办的」筛、名字又对得上时列。
    return contracts.length || (!filter.task && holds(own) && !customer.contracts.some((c) => c.stage !== 'past' || filter.ended)) ? [{ customer, contracts }] : [];
  });
}

export function coverRows(shown: ReturnType<typeof shownCustomers>, closed: ReadonlySet<string>): CoverRow[] {
  const rows: CoverRow[] = [];
  shown.forEach(({ customer, contracts }, i) => {
    const key = 'customer:' + customer.id;
    const open = contracts.length ? !closed.has(key) : undefined;
    rows.push({ kind: 'customer', key, level: 0, position: i + 1, siblings: shown.length, last: i === shown.length - 1, guides: [], open, customer });
    if (!open) return;
    contracts.forEach(({ contract, fees }, j) => {
      const at = 'contract:' + contract.key;
      const last = j === contracts.length - 1;
      const unfolded = fees.length ? !closed.has(at) : undefined;
      rows.push({ kind: 'contract', key: at, level: 1, position: j + 1, siblings: contracts.length, last, guides: [], open: unfolded, customer, contract });
      if (!unfolded) return;
      fees.forEach((fee, k) => rows.push({ kind: 'fee', key: 'fee:' + fee.key, level: 2, position: k + 1, siblings: fees.length, last: k === fees.length - 1, guides: [!last], customer, contract, fee }));
    });
  });
  return rows;
}
export const foldKeys = (shown: ReturnType<typeof shownCustomers>) => ({
  customers: shown.filter((s) => s.contracts.length).map((s) => 'customer:' + s.customer.id),
  contracts: shown.flatMap((s) => s.contracts.filter((c) => c.fees.length).map((c) => 'contract:' + c.contract.key)),
});

// ── 照着定 ──────────────────────────────────────────────────

/** 从哪儿拖起来的：整份合同，或其中一项。 */
export interface CopySource {
  contractKey: string;
  feeKey?: string;
}
export interface CopyVerdict {
  tone: 'go' | 'no';
  text: string;
  terms?: Term[];
}
export const feeWords = (f: Pick<Fee, 'chargeScope' | 'currency'>, method: string) => [f.chargeScope, methodName(method), f.currency].join(' ');
/** 合同结束了，它最后定的那几条照样拿得来：客户换一份新合同时照旧的定。 */
export const sourceTerms = (cover: Cover, source: CopySource): Term[] => {
  const from = cover.contracts.get(source.contractKey);
  return (from?.fees ?? []).flatMap((f) => (f.term && (!source.feeKey || f.key === source.feeKey) && (f.state !== 'gone' || from!.stage === 'past') ? [f.term] : []));
};

/** 把定好的结法照到另一份合同上会怎样；放回自己身上是 null。已经定过、在审批的那几项不动。 */
export function copyVerdict(cover: Cover, source: CopySource, targetKey: string): CopyVerdict | null {
  const target = cover.contracts.get(targetKey);
  const terms = sourceTerms(cover, source);
  if (!target || targetKey === source.contractKey || !terms.length) return null;
  if (target.stage === 'past') return { tone: 'no', text: '这份合同已经结束' };
  if (target.stage === 'unlisted') return { tone: 'no', text: '册上查不到这份合同' };
  const taken = (t: Term) => target.fees.find((f) => f.chargeScope === t.record.chargeScope && f.currency === t.record.currency && (f.draft || (f.terms.length > 0 && f.state !== 'gone')));
  const left = terms.filter((t) => !taken(t));
  if (!left.length) {
    // 到期的那条要接着原来的编号续，另起一份就成了两条。
    const over = terms.some((t) => taken(t)?.state === 'over');
    return { tone: 'no', text: terms.length > 1 ? '这几项都已经定过' + (over ? '，到期的用「续期」' : '') : `这份合同的${terms[0].record.chargeScope}${over ? '定过，到期了，用「续期」' : '已经定过'}` };
  }
  return { tone: 'go', terms: left, text: left.length === 1 ? '照着定：' + feeWords(left[0].record, left[0].record.method) : `照着定 ${left.length} 项` };
}

// ── 我们哪家公司来收 ────────────────────────────────────────

/** 由哪家公司结（主体编号），按把握从大到小：接单依据写明的、这份合同别的费用用的、这家客户别的合同用的、和它有合作的。 */
export function companiesFor(cover: Cover, contract: CoverContract): { choices: string[]; picked: string } {
  const { book } = cover;
  const customer = cover.customers.find((c) => c.id === contract.customerId);
  const sources = [
    (contract.basis ?? []).filter((v) => v.scope === contract.record?.scope).map((v) => v.legalEntity),
    contract.fees.flatMap((f) => (f.legalEntity && f.state !== 'gone' ? [f.legalEntity] : [])),
    (customer?.contracts ?? []).flatMap((c) => c.fees.flatMap((f) => (f.term ? [f.legalEntity] : []))),
    liveOf(book, contract.customerId).filter((r) => buysFromUs([r.role])).flatMap((r) => book.companies.find((c) => c.id === r.companyId)?.entityIds ?? []),
    book.companies.filter((c) => !c.closed).flatMap((c) => c.entityIds),
  ].map((ids) => [...new Set(ids)].filter((id) => !companyOfEntity(book, id)?.closed));
  const first = sources.find((ids) => ids.length);
  return { choices: [...new Set(sources.flat())], picked: first?.length === 1 ? first[0] : '' };
}
