// 「收付款核销」几张表单填的东西：勾了哪几张单、各核多少、还差哪格，和交上去的那几步。纯 TypeScript，node:test 直接测。
import type { ApiResult } from '../catalogue-api';
import { currencyMinorScale, type RefdataNames } from '../refdata-names';
import type { ExternalFundsFactRecord } from './api';
import { abs, docWords, moneyText, reaches, targetTitle, type AccountEntry, type DocEntry, type FundsBook, type MoneyEntry } from './funds-book';
import { fundsApplicationEndpoint, fundsMappingEndpoint } from './funds-decisions';
import { majorAmountProblem, majorOfMinor, minorOfMajor } from './money';

/** 这笔钱去哪儿：核到单上、先记到客户账上、整笔替客户保管。 */
export type Aim = 'docs' | 'account' | 'principal';
/** 分配由人一条条写：勾哪张、核多少都不按到期先后或金额替人拟，没填的留空。 */
export interface Picked {
  key: string;
  typed: string;
}
export interface ApplyDraft {
  aim: Aim;
  picks: readonly Picked[];
  account: string;
  basis: string;
}

/** 这笔钱还能往哪儿去。已经记在客户账上的，不再问记不记；认过、核过的，不能再整笔当代收货款。 */
export function aimsOf({ fact, settled }: MoneyEntry): Aim[] {
  if (settled || fact.kind === 'PAYMENT_FAILED' || fact.voidedStatements?.length) return [];
  const placed = fact.mappings.some((mapping) => mapping.targetKind === 'ACCOUNT');
  if (fact.kind === 'PAYMENT_CONFIRMED') return ['docs'];
  // 退给客户的认到账户上就从那里扣了；认到了几个账户的在这张表单上分不清，不拿应付来凑。
  if (fact.kind === 'FUNDS_RETURNED') return placed ? [] : fact.mappings.length ? ['docs'] : ['account', 'docs'];
  return ['docs', ...(placed || fact.customerScopes > 0 ? [] : (['account'] as const)), ...(fact.mappings.length || fact.applications.length ? [] : (['principal'] as const))];
}

/** 一张单核上去是冲减还是加回：退给客户的单、从付款里扣下的追偿款是加回，钱反而多出来。 */
export const backs = (fact: Pick<ExternalFundsFactRecord, 'kind'>, doc: DocEntry) => doc.left < 0n || (fact.kind === 'PAYMENT_CONFIRMED' && doc.kind === 'RECOVERY_ACKNOWLEDGEMENT');
/** 这张单最多核多少：供应商退回来的，最多退掉付过的那么多。 */
export const roomOf = (fact: Pick<ExternalFundsFactRecord, 'kind'>, doc: DocEntry) => (fact.kind === 'FUNDS_RETURNED' ? doc.done : abs(doc.left));

/** 这笔钱核得到的单：同一个账户的在前，再是同一家的，别家的在后；各按先后排。 */
export function docsFor(money: MoneyEntry, docs: Iterable<DocEntry>): { near: DocEntry[]; far: DocEntry[] } {
  const { fact, party, account } = money;
  const fits = [...docs].filter((doc) => doc.currency === fact.currency && !!reaches[fact.kind]?.includes(doc.kind) && roomOf(fact, doc) > 0n);
  const rank = (doc: DocEntry) => (account && doc.account === account ? 0 : 1);
  const order = (a: DocEntry, b: DocEntry) => rank(a) - rank(b) || Date.parse(a.at) - Date.parse(b.at) || a.key.localeCompare(b.key);
  const near = party ? fits.filter((doc) => doc.party === party) : [];
  return { near: near.sort(order), far: fits.filter((doc) => !near.includes(doc)).sort((a, b) => a.party.localeCompare(b.party) || order(a, b)) };
}
/** 核得到这张单的钱。 */
export const moneyFor = (doc: DocEntry, book: Pick<FundsBook, 'money'>): MoneyEntry[] =>
  [...book.money.values()].filter((money) => !money.settled && money.left > 0n && money.fact.kind !== 'FUNDS_RETURNED' && money.fact.currency === doc.currency && (!money.party || money.party === doc.party) && !!reaches[money.fact.kind]?.includes(doc.kind));

export interface Share {
  doc: DocEntry;
  /** 读不出来的是 null。 */
  minor: bigint | null;
  text: string;
  back: boolean;
  issue: string;
}
export interface Split {
  shares: Share[];
  /** 这笔钱里用掉的净额。 */
  used: bigint;
  left: bigint;
  issue: string;
}
/** 勾上的几张各核多少，和合起来用掉多少。 */
export function splitOf({ fact, left }: MoneyEntry, picks: readonly Picked[], docs: ReadonlyMap<string, DocEntry>, names: RefdataNames, /** 勾上以后别人核清了的那几张。 */ gone: ReadonlySet<string> = new Set()): Split {
  const scale = currencyMinorScale(fact.currency, names);
  const shares = picks.flatMap(({ key, typed }): Share[] => {
    const doc = docs.get(key);
    if (!doc) return [];
    const room = roomOf(fact, doc);
    const text = typed.trim();
    const minor = scale === undefined ? null : minorOfMajor(text, scale);
    const issue = gone.has(key) ? '这一张刚结清或者作废了，去掉它的勾' : !text ? '填核多少，或点「全额」' : (majorAmountProblem(text, scale, '金额') ?? (minor !== null && minor > room ? `最多 ${moneyText(room, doc.currency)}` : ''));
    return [{ doc, minor, back: backs(fact, doc), text: typed, issue }];
  });
  const used = shares.reduce((sum, share) => sum + (share.back ? -1n : 1n) * (share.minor ?? 0n), 0n);
  return { shares, used, left: left - used, issue: wholeIssue(fact, left, shares, used) };
}
/** 一张单的全额，照填金额的写法。 */
export function wholeText(fact: ExternalFundsFactRecord, doc: DocEntry, names: RefdataNames): string {
  const scale = currencyMinorScale(fact.currency, names);
  return scale === undefined ? '' : majorOfMinor(roomOf(fact, doc), scale);
}
function wholeIssue(fact: ExternalFundsFactRecord, left: bigint, shares: readonly Share[], used: bigint): string {
  if (!shares.length) return '勾上要核的单';
  if (shares.some((share) => share.issue)) return '';
  const orphan = shares.find((share) => share.back && share.doc.kind === 'RECOVERY_ACKNOWLEDGEMENT' && !shares.some((each) => each.doc.kind === 'PAYABLE' && each.doc.party === share.doc.party && each.doc.entity === share.doc.entity));
  if (orphan) return `追偿 ${orphan.doc.title} 是从付款里扣下的，要连同付给同一家、同一公司主体的那笔应付一起核`;
  if (used <= 0n) return fact.kind === 'RECEIPT_CONFIRMED' ? '光是退给客户的单核不了，再勾一张客户该付的一起抵' : '扣下的比付的还多，核不了';
  return used > left ? `超出这笔钱还没核的 ${moneyText(left, fact.currency)}` : '';
}
/** 凭什么这么核，点一下就填上。金额对得上不算凭据，不列。 */
export const reasons = (fact: ExternalFundsFactRecord): string[] => ['回单附言写了单号', fact.kind === 'PAYMENT_CONFIRMED' ? '照付款申请付的' : '对方来函确认'];

export const accountsFor = ({ fact, party }: MoneyEntry, accounts: readonly AccountEntry[]): AccountEntry[] => accounts.filter((each) => each.currency === fact.currency).sort((a, b) => Number(b.party === party) - Number(a.party === party) || a.party.localeCompare(b.party) || a.account.localeCompare(b.account));

// ── 交上去 ──
/** 一步。`content` 是内容，时刻另给：再按一次「现在」还是上一次那个「现在」。 */
export interface FundsJob {
  slot: string;
  path: string;
  /** 时刻写在哪一格。 */
  timed: string;
  content: Record<string, unknown>;
  done: readonly string[];
  /** 这一步交过没等到答复，再交照旧那一份：编号一样内容不一样会被当成冲突。 */
  frozen?: boolean;
  /** 办成了就撤不回来的那一步，说它做了什么。 */
  fixed?: string;
}
export interface SentFunds {
  content: string;
  payload: Record<string, unknown>;
  done: boolean;
  /** 整张表单要办的就是它；前面那几步不算。 */
  last: boolean;
  fixed?: string;
}
export type SentBook = Map<string, SentFunds>;

/** 一步认的是哪笔钱、去哪儿：换一笔钱就是另一步，编号也另起。 */
const mapSlot = (fact: string, targetKind: string, targetRef: string) => `map ${fact} ${targetKind} ${targetRef}`;
const applySlot = (fact: string) => `apply ${fact}`;
export function applyJobs(money: MoneyEntry, draft: ApplyDraft, split: Split, idOf: (slot: string) => string): FundsJob[] {
  const { fact } = money;
  const basis = draft.basis.trim();
  const mapJob = (targetKind: string, targetRef: string): FundsJob => {
    const slot = mapSlot(fact.fact, targetKind, targetRef);
    return { slot, fixed: `${fact.fact} 已经认到${targetTitle(fact, targetKind, targetRef)}`, path: fundsMappingEndpoint, timed: 'mappedAt', frozen: true, content: { factRef: fact.fact, mappingRef: idOf(slot), targetKind, targetRef, basis }, done: ['FUNDS_MAPPED', 'EXISTING_MAPPING'] };
  };
  if (draft.aim === 'account') return [mapJob('ACCOUNT', draft.account)];
  if (draft.aim === 'principal') return [mapJob('COLLECTED_PRINCIPAL', fact.fact)];
  const mapped = (doc: DocEntry) => fact.mappings.find((mapping) => mapping.targetKind === doc.kind && mapping.target === doc.ref)?.mapping;
  const maps = split.shares.filter((share) => !mapped(share.doc)).map((share) => mapJob(share.doc.kind, share.doc.ref));
  const allocations = split.shares.map(({ doc, minor, back }) => ({ mappingRef: mapped(doc) ?? idOf(mapSlot(fact.fact, doc.kind, doc.ref)), targetKind: doc.kind, targetRef: doc.ref, direction: back ? 'CREDIT' : 'DEBIT', amountMinor: Number(minor) }));
  return [
    ...maps,
    {
      slot: applySlot(fact.fact),
      path: fundsApplicationEndpoint,
      timed: 'appliedAt',
      content: { factRef: fact.fact, applicationRef: idOf(applySlot(fact.fact)), targetCurrency: fact.currency, mappingRefs: allocations.map((each) => each.mappingRef), allocations, basis },
      done: ['SETTLEMENT_APPLIED', 'EXISTING_APPLICATION'],
    },
  ];
}

interface FundsAnswer {
  outcome: string;
  cause?: string;
}
export interface RunResult<Body> {
  issue: string;
  /** 这次改的没办，办成的是上一次没等到答复的那一份。 */
  earlier?: boolean;
  /** 上一次那份办没办成还不知道，这次改的一步都没交。 */
  held?: boolean;
  last?: Body;
}
const conflicts = ['MAPPING_CONFLICT', 'APPLICATION_CONFLICT', 'FUNDS_FACT_CONFLICT'];
const refusals: Record<string, string> = {
  MAPPING_CONFLICT: '没有核：这笔钱已经整笔当代收货款保管了，或者已经认到别处、不能再整笔当代收货款。',
  APPLICATION_CONFLICT: '没有核：这个核销编号别处用过了，关掉表单再开一次。',
  APPLICATION_IMBALANCE: '没有核：这笔钱、或者单上剩的不够这么多，多半是别人刚核掉一截。左边已经重读，看着新的数再分一次。',
  CROSS_CURRENCY: '没有核：单和钱不是同一个币种。',
  UNFUNDABLE_FACT: '没有核：这笔付款没成，没有钱可核。',
  FUNDS_FACT_CONFLICT: '没有登：这个流水号已经登过了，内容不一样。检索这个号看看；金额登错的用「更正」。',
};
/**
 * 按先后办；全办成答空串，没办成的说停在哪、为什么。办成的不重复办，内容没变的照上一次的时刻重交。`going` 答不接着办了，后面的几步就不再交。
 * 上一次有一步没等到答复、这次又改了的，先到册上看那一步办成没有（`look`，读不到答 null）：换了流水号、换了去处，编号也跟着换，
 * 直接交就两份都登上，而登记和映射都撤不回来。
 */
export async function runFunds<Body extends FundsAnswer>(
  jobs: readonly FundsJob[],
  at: { now: string; chosen?: string },
  sent: SentBook,
  send: (path: string, payload: Record<string, unknown>) => Promise<ApiResult<Body>>,
  refusalOf: (code: string) => string,
  going: () => boolean = () => true,
  look: (payload: Record<string, unknown>) => Promise<boolean | null> = async () => false,
): Promise<RunResult<Body>> {
  let last: Body | undefined;
  const contentOf = (job: FundsJob) => JSON.stringify({ ...job.content, at: at.chosen ?? 'now' });
  const fixed: string[] = [];
  for (const [slot, entry] of [...sent]) {
    const now = jobs.find((job) => job.slot === slot);
    if (entry.done || (now && (now.frozen || contentOf(now) === entry.content))) continue;
    const there = await look(entry.payload);
    if (there === null) return { issue: '上一次交的那份办成没有还不知道，册子又没读到，这次改的先没交。过一会儿再按一次。', held: true };
    if (there && entry.last) return { issue: '', earlier: true };
    if (there) {
      sent.set(slot, { ...entry, done: true });
      // 这次还要它的不用说，只是依据或时间照的是上一次的。
      if (entry.fixed && !now) fixed.push(entry.fixed);
    } else if (!now) sent.delete(slot);
  }
  if (fixed.length) return { issue: `上一次没等到答复的那一步其实办成了：${fixed.join('、')}，撤不回来。确实要照现在填的办，再按一次。`, held: true };
  for (const job of jobs) {
    if (!going()) return { issue: '停下了' };
    const content = contentOf(job);
    const before = sent.get(job.slot);
    if (before?.done && (job.frozen || before.content === content)) continue;
    const same = before && (job.frozen || before.content === content);
    const entry: SentFunds = same ? before : { content, payload: { ...job.content, [job.timed]: at.chosen ?? at.now }, done: false, last: job === jobs[jobs.length - 1], fixed: job.fixed };
    sent.set(job.slot, entry);
    const refused = (issue: string) => {
      if (before) sent.set(job.slot, before);
      else sent.delete(job.slot);
      return { issue };
    };
    const answer = await send(job.path, entry.payload);
    switch (answer.kind) {
      case 'outcome':
        last = answer.body;
        if (job.done.includes(answer.body.outcome)) {
          sent.set(job.slot, { ...entry, done: true });
          continue;
        }
        if (before && !same && conflicts.includes(answer.body.outcome)) return { issue: '', earlier: true, last };
        return refused(answer.body.cause ? `没有办成：${answer.body.cause}。` : (refusals[answer.body.outcome] ?? '没有办成，刷新以后再试。'));
      case 'transport':
      case 'noAnswer':
        return { issue: '没有等到答复，不确定办没办成。再按一次接着办，办过的不会重复。' };
      case 'loginRequired':
        return refused('登录过期了，重新登录后再试。');
      case 'notGranted':
        return refused('你没有办这件事的权限，请管理员在「操作者与授予」里加。');
      case 'callerProblem':
        return refused(`没有办成：${refusalOf(answer.code)}`);
      default:
        return refused('没有办成，刷新以后再试。');
    }
  }
  return { issue: '', last };
}

/** 选的那一刻能不能用：`floor` 是最早能到哪一刻。 */
export function momentIssue(mode: 'now' | 'at', instant: string | null, floor: string, now: number, words: { early: string }): string {
  if (mode === 'now') return '';
  if (!instant || Number.isNaN(Date.parse(instant))) return '选一个时间';
  if (Date.parse(instant) > now) return '还没到这个时间';
  return Math.floor(Date.parse(instant) / 60000) < Math.floor(Date.parse(floor) / 60000) ? words.early : '';
}

/** 核完说一句：核到了哪、还剩多少、剩下的算谁的。 */
export function appliedWords(money: MoneyEntry, draft: ApplyDraft, split: Split): string {
  const { fact } = money;
  if (draft.aim === 'principal') return '整笔当代收货款替客户保管';
  if (draft.aim === 'account') return fact.kind === 'FUNDS_RETURNED' ? `退款记到 ${draft.account} 账上，客户的余额跟着减` : `记到 ${draft.account} 账上，以后出的对账单能拿它抵`;
  const [first] = split.shares;
  const where = split.shares.length === 1 ? `${docWords[first.doc.kind]} ${first.doc.title}` : `${split.shares.length} 张单`;
  return `${moneyText(split.used, fact.currency)} 核到 ${where}${split.left > 0n ? `，还剩 ${moneyText(split.left, fact.currency)}` : ''}`;
}
/** 剩下的那一截算谁的，核之前先说清。 */
export function restWords(money: MoneyEntry, split: Split): { text: string; warn: boolean } | null {
  if (split.left <= 0n || split.issue || split.shares.some((share) => share.issue)) return null;
  const { fact } = money;
  const rest = moneyText(split.left, fact.currency);
  if (fact.kind !== 'RECEIPT_CONFIRMED') return { text: `还剩 ${rest} 没核，留着接着核`, warn: false };
  // 早就分在几个账户上的，再核也还是没着落；记在一户上而说不出是哪一户的，不去猜。
  if (fact.customerScopes === 1 && !money.account) return { text: `还剩 ${rest}，留着接着核`, warn: false };
  const accounts = new Set([...(money.account ? [money.account] : []), ...split.shares.filter((share) => share.doc.kind === 'STATEMENT').map((share) => share.doc.account)]);
  if (!accounts.size && fact.customerScopes < 2) return { text: `还剩 ${rest} 没核，留着接着核`, warn: false };
  if (accounts.size === 1 && fact.customerScopes < 2) return { text: `还剩 ${rest}，记在 ${[...accounts][0]} 账上，以后的对账单能抵`, warn: false };
  return { text: `核到了几个账户的单：剩下的 ${rest} 哪个账户都不算，要接着分完`, warn: true };
}
