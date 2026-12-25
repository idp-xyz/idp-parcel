// 「对客显示与通知」页的算法：每家客户查件看得到什么、出了哪种异常要不要告诉他、多久之内告诉到。两本册都是整版登的，页上改一格，登的
// 时候照最近一版拼整版。纯函数，node:test 直接跑。
import type { CustomerAccountRecord, CustomerContractRecord } from '../party/api';
import type { TreePlace } from '../party/WorkspaceTree';
import { versionInUse } from '../party/version-in-use';
import type { DisclosurePolicyCatalogueRecord, ExceptionDisclosureRuleCatalogueRecord, NotificationPolicyRecord } from './catalogue-api';
import type { Change, Held, Merge } from './rule-draft';
import { confidences, signals } from './tracking-rules';

// ── 客户 ──
export interface CustomerEntry {
  account: string;
  name: string;
  /** 单独拿出来说的时候怎么叫：一家公司开了几个账户的，光写名称分不出是哪一户。 */
  title: string;
  /** 此刻有合同在用：他的货正在走，没定就看不到东西。 */
  live: boolean;
  /** 不再往来的：为什么，空的是还在往来。 */
  gone: '' | '账户停用了' | '客户账户里没有这一户';
}
export function customersOf(accounts: readonly CustomerAccountRecord[] | null, contracts: readonly CustomerContractRecord[] | null, written: Iterable<string>, now: number): CustomerEntry[] {
  const at = new Date(now);
  const busy = new Set((contracts ?? []).filter((c) => versionInUse(c, at) && Date.parse(c.effectiveStartsAt) <= now).map((c) => c.customerAccountId));
  const found = new Map<string, Omit<CustomerEntry, 'title'>>();
  // 改过的账户一笔一行，最后那一笔说了算。
  for (const row of [...(accounts ?? [])].sort((a, b) => a.revision - b.revision))
    found.set(row.accountId, { account: row.accountId, name: row.customerPartyName || row.accountId, live: busy.has(row.accountId) && row.status !== 'DEACTIVATED', gone: row.status === 'DEACTIVATED' ? '账户停用了' : '' });
  for (const account of written) if (!found.has(account)) found.set(account, { account, name: account, live: false, gone: accounts === null ? '' : '客户账户里没有这一户' });
  const times = new Map<string, number>();
  for (const { name } of found.values()) times.set(name, (times.get(name) ?? 0) + 1);
  return [...found.values()].map((entry): CustomerEntry => ({ ...entry, title: times.get(entry.name)! > 1 ? `${entry.name}（${entry.account}）` : entry.name })).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }) || a.account.localeCompare(b.account));
}

// ── 查件看得到什么 ──
export const dimensions = ['milestones', 'eta', 'final', 'note'] as const;
export type Dimension = (typeof dimensions)[number];
export const dimensionWords: Readonly<Record<Dimension, string>> = { milestones: '物流状态', eta: '预计送达', final: '最终结果', note: '备注' };
export const cellStates = ['SHOWN', 'PENDING_CONFIRMATION', 'NOT_DISCLOSED'] as const;
export const cellWords: Readonly<Record<string, string>> = { SHOWN: '显示', PENDING_CONFIRMATION: '写待确认', NOT_DISCLOSED: '不显示' };
export interface Cell {
  state: string;
  content?: string;
}
export type Shown = Readonly<Record<Dimension, Cell>>;
/** 没定的客户，服务端四样都答待确认。 */
export const unset: Shown = { milestones: { state: 'PENDING_CONFIRMATION' }, eta: { state: 'PENDING_CONFIRMATION' }, final: { state: 'PENDING_CONFIRMATION' }, note: { state: 'PENDING_CONFIRMATION' } };
const sameCell = (one: Cell, other: Cell) => one.state === other.state && (one.content ?? '') === (other.content ?? '');
export const sameShown = (one: Shown, other: Shown) => dimensions.every((d) => sameCell(one[d], other[d]));
/** 四样各合各的。 */
export const mergeShown: Merge<Shown> = (base, mine, theirs) => {
  const pick = (d: Dimension) => (sameCell(mine[d], base[d]) ? theirs[d] : mine[d]);
  return { to: { milestones: pick('milestones'), eta: pick('eta'), final: pick('final'), note: pick('note') }, clash: dimensions.some((d) => !sameCell(mine[d], base[d]) && !sameCell(theirs[d], base[d]) && !sameCell(mine[d], theirs[d])) };
};
export const shownOf = (record: DisclosurePolicyCatalogueRecord | null): Map<string, Shown> =>
  new Map((record?.entries ?? []).map((entry) => [entry.customer, { milestones: entry.milestones, eta: entry.eta, final: entry.final, note: entry.note }]));
const cellPayload = ({ state, content }: Cell) => (state === 'SHOWN' ? { state, content } : { state });
export const shownEntries = (shown: Held<Shown>) => [...shown].map(([customer, cells]) => ({ customer, milestones: cellPayload(cells.milestones), eta: cellPayload(cells.eta), final: cellPayload(cells.final), note: cellPayload(cells.note) }));
export const cellText = ({ state, content }: Cell) => `${cellWords[state] ?? state}${state === 'SHOWN' ? `（${content || '还没写文案'}）` : ''}`;
/** 四样各写什么，只写和另一份不同的那几样。 */
export const shownText = (cells: Shown | undefined, other?: Shown) =>
  !cells ? '没定' : dimensions.filter((d) => !other || !sameCell(cells[d], other[d])).map((d) => `${dimensionWords[d]}${cellText(cells[d])}`).join('，');

const byUse = (values: readonly (string | undefined)[]) => {
  const times = new Map<string, number>();
  for (const value of values) if (value) times.set(value, (times.get(value) ?? 0) + 1);
  return [...times].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value]) => value);
};
/** 这一样用过的文案，用得多的在前。 */
export const contentsOf = (shown: Held<Shown>, dimension: Dimension) => byUse([...shown.values()].map((cells) => (cells[dimension].state === 'SHOWN' ? cells[dimension].content : undefined)));
/** 换一格：选了显示就沿用别的客户这一样的文案，没有可沿用的先空着。 */
export function withCell(shown: Held<Shown>, customer: string, dimension: Dimension, state: string, content?: string): Shown {
  const cells = shown.get(customer) ?? unset;
  const own = cells[dimension].content;
  const text = content ?? own ?? contentsOf(shown, dimension)[0];
  return { ...cells, [dimension]: state === 'SHOWN' ? { state, ...(text ? { content: text } : {}) } : { state } };
}
/** 选了显示而没写文案的那几家。 */
export const wordless = (shown: Held<Shown>, dimension: Dimension) => [...shown].filter(([, cells]) => cells[dimension].state === 'SHOWN' && !cells[dimension].content).map(([customer]) => customer);

// ── 出了异常要不要告诉 ──
export interface Told {
  disclosable: boolean;
  autoRelease: boolean;
  content?: string;
}
export const modes = ['AUTO', 'ASK', 'NO'] as const;
export type Mode = (typeof modes)[number];
/** 都是人在「异常」页里判断、通知；差别只在判断以后要不要再有人确认一次。 */
export const modeWords: Readonly<Record<Mode, string>> = { AUTO: '可以告诉', ASK: '确认后告诉', NO: '不告诉' };
export const modeOf = (told: Told): Mode => (told.disclosable ? (told.autoRelease ? 'AUTO' : 'ASK') : 'NO');
const mark = '\n';
export const toldKey = (customer: string, signal: string, confidence: string) => [customer, signal, confidence].join(mark);
export const toldParts = (key: string) => key.split(mark) as [customer: string, signal: string, confidence: string];
export const sameTold = (one: Told, other: Told) => modeOf(one) === modeOf(other) && (one.content ?? '') === (other.content ?? '');
export const toldOf = (record: ExceptionDisclosureRuleCatalogueRecord | null): Map<string, Told> =>
  new Map((record?.entries ?? []).map((entry) => [toldKey(entry.customer, entry.signalKind, entry.confidence), { disclosable: entry.disclosable, autoRelease: entry.autoRelease, ...(entry.content ? { content: entry.content } : {}) }]));
export const toldEntries = (told: Held<Told>) =>
  [...told].map(([key, { disclosable, autoRelease, content }]) => {
    const [customer, signalKind, confidence] = toldParts(key);
    return { customer, signalKind, confidence, disclosable, autoRelease: disclosable && autoRelease, ...(disclosable ? { content } : {}) };
  });
export const toldText = (told: Told | undefined) => (!told ? '没定' : `${modeWords[modeOf(told)]}${told.disclosable ? `（${told.content || '还没写文案'}）` : ''}`);
/** 这种异常告诉客户用过的文案，用得多的在前。别的异常用的不拿来：话不对题。 */
export const messagesOf = (told: Held<Told>, signal: string) => {
  return byUse([...told].filter(([key, t]) => t.disclosable && toldParts(key)[1] === signal).map(([, t]) => t.content));
};
export function toldAs(told: Held<Told>, key: string, mode: Mode): Told {
  if (mode === 'NO') return { disclosable: false, autoRelease: false };
  const content = told.get(key)?.content ?? messagesOf(told, toldParts(key)[1])[0];
  return { disclosable: true, autoRelease: mode === 'AUTO', ...(content ? { content } : {}) };
}
export const messageless = (told: Held<Told>, signal: string) => [...told].filter(([key, t]) => t.disclosable && !t.content && toldParts(key)[1] === signal).map(([key]) => key);
/** 一格写什么：四种把握一样就写那一样，不一样写「看把握」。 */
export function toldCell(told: Held<Told>, customer: string, signal: string): { text: string; mode: Mode | '' | 'mixed'; lines: string[] } {
  const each = confidences.map((confidence) => told.get(toldKey(customer, signal, confidence)));
  const kinds = new Set(each.map((t) => (t ? modeOf(t) : '')));
  if (kinds.size > 1) return { text: '看把握', mode: 'mixed', lines: each.map(toldText) };
  const [only] = kinds;
  return { text: only ? modeWords[only] : '没定', mode: only, lines: each.map(toldText) };
}
/** 登记前逐处核对的几行：同一家、同一种异常四种把握改得一样的并成一行。 */
export function toldLines(changes: readonly Change<Told>[]): { keys: string[]; customer: string; signal: string; confidence: string; before: string; after: string }[] {
  const groups = new Map<string, Change<Told>[]>();
  for (const change of changes) {
    const [customer, signal] = toldParts(change.key);
    const group = customer + mark + signal;
    groups.set(group, [...(groups.get(group) ?? []), change]);
  }
  return [...groups.values()].flatMap((group) => {
    const lines = group.map((change) => {
      const [customer, signal, confidence] = toldParts(change.key);
      return { keys: [change.key], customer, signal, confidence, before: toldText(change.before), after: toldText(change.after) };
    });
    const alike = lines.length === confidences.length && lines.every((line) => line.before === lines[0].before && line.after === lines[0].after);
    return alike ? [{ ...lines[0], confidence: '', keys: lines.flatMap((line) => line.keys) }] : lines;
  });
}
/** 照另一家客户的来：那一家定过的都照搬，自己多出来的去掉。 */
export function toldLike(told: Held<Told>, from: string, to: string): [string, Told | null][] {
  const own = new Map<string, Told>();
  for (const [key, value] of told) {
    const [customer, signal, confidence] = toldParts(key);
    if (customer === from) own.set(toldKey(to, signal, confidence), value);
  }
  const extra = [...told.keys()].filter((key) => toldParts(key)[0] === to && !own.has(key));
  return [...own, ...extra.map((key): [string, null] => [key, null])];
}

// ── 怎么通知 ──
export interface Notice {
  channel: string;
  minutes: number;
}
/** 读口给的是 PostgreSQL 的写法（72:00:00、3 days 04:00:00），登的时候写的是 72h。认不出是 null。 */
export function deadlineMinutes(raw: string): number | null {
  const text = raw.trim();
  const clock = /^(?:(\d+) days? ?)?(?:(\d+):(\d{2}):(\d{2}))?$/.exec(text);
  const go = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(text);
  const found = text && (clock ? [clock[1], clock[2], clock[3]] : go ? [undefined, go[1], go[2]] : null);
  if (!found) return null;
  const [days, hours, minutes] = found.map((n) => Number(n ?? 0));
  return days * 1440 + hours * 60 + minutes || null;
}
/** 填进「多少小时」那一格：不是整小时的留两位小数，读回来还是同一个分钟数。 */
export const hoursText = (minutes: number) => String(Number((minutes / 60).toFixed(2)));
export const minutesText = (minutes: number) => (minutes % 60 ? `${minutes} 分钟内` : `${minutes / 60} 小时内`);
/** 通知跟着「出了异常要不要告诉」的那一版走：换一版，就要跟着再登一条。 */
export function noticeOf(notices: readonly NotificationPolicyRecord[], version: string | undefined): Notice | null {
  const row = notices.find((notice) => notice.policy === version);
  if (!row) return null;
  return { channel: row.channel, minutes: deadlineMinutes(row.deadlineAfter) ?? 0 };
}
/** 随产品只有这一种算法。 */
export const noticePayload = (policy: string, { channel, minutes }: Notice, approvedBy: string) => ({ policy, channel, deadlineAfter: `${minutes}m`, obligation: 'CUSTOMER_NOTIFIED', approvedBy });
export const sameNotice = (one: Notice | null, other: Notice | null) => one?.channel === other?.channel && one?.minutes === other?.minutes;

// ── 行 ──
export type CustomerRow = TreePlace & { customer: CustomerEntry; wanting: boolean };
export const customerKey = (account: string) => `customer ${account}`;
export const customerOfKey = (key: string) => key.slice(customerKey('').length);
/** 有货在走、却一样都没定的。 */
export const undecided = (customers: readonly CustomerEntry[], decided: ReadonlySet<string>) => customers.filter((c) => c.live && !decided.has(c.account));
export const toldCustomers = (told: Held<Told>) => new Set([...told.keys()].map((key) => toldParts(key)[0]));

export function customerRows(
  customers: readonly CustomerEntry[],
  /** 照登好的算；`edited` 是改过还没登的，刚办好的那一家还留在眼前。 */
  decided: ReadonlySet<string>,
  edited: ReadonlySet<string>,
  textOf: (customer: CustomerEntry) => string,
  { phrase, task, ended }: { phrase: string; task: boolean; ended: boolean },
): CustomerRow[] {
  const words = phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const want = new Set(undecided(customers, decided).map((c) => c.account));
  const shown = customers
    .filter((c) => (task ? want.has(c.account) : words.length || ended || !c.gone || edited.has(c.account)) && words.every((w) => `${c.name}\n${c.account}\n${textOf(c)}`.toLowerCase().includes(w)))
    .sort((a, b) => Number(want.has(b.account)) - Number(want.has(a.account)) || Number(!!a.gone) - Number(!!b.gone));
  return shown.map((customer, i) => ({ customer, wanting: want.has(customer.account) && !edited.has(customer.account), key: customerKey(customer.account), level: 0, position: i + 1, siblings: shown.length, last: i === shown.length - 1, guides: [] }));
}
export const allSignals = (told: Held<Told>) => [...new Set([...signals, ...[...told.keys()].map((key) => toldParts(key)[1])])];
