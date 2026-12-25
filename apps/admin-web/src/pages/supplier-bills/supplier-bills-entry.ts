// 登一张供应商账单时逐行怎么对（纯函数，node:test 直接跑）：贴进来的一行行号与金额对上哪几笔成本、对得上对不上、送出去的那一份。
//
// 人只管账单上写了多少。金额一样就是对上了；不一样的问一句是数量还是价格的事；我们没有那笔成本的、已经在别的账单上收过的，照实登成
// 那一类，审核的时候只能争议或拒绝。

import { currencyMinorScale } from '../refdata-names';
import type { SupplierBillLineRecord, SupplierBillReceptionPayload, SupplierCostRecord } from '../settlement/api';
import { formatMoney, majorOfMinor, minorOfMajor } from '../settlement/money';
import { wallTimeOf } from '../moment';

export type OffReason = '' | 'QUANTITY_VARIANCE' | 'PRICE_VARIANCE' | 'DUPLICATE_BILLING';
export interface EntryRow {
  key: string;
  /** 对的是哪一笔成本；我们没有的是空。 */
  version?: string;
  /** 账单上写的号；从成本里勾的没有。 */
  number?: string;
  /** 照账单填的主单位金额。 */
  amount: string;
  why: OffReason;
  basis: string;
  /** 没有对应成本的才要自己选；有的照那笔成本。 */
  feeItem: string;
  /** 更正版上沿用的行号：审过的结果跟着行号走，不能换。 */
  ref?: string;
}
export const costRow = ({ version, amount }: Pick<SupplierCostRecord, 'version' | 'amount'>, currency: string, minor: bigint = BigInt(amount)): EntryRow => ({ key: version, version, amount: majorIn(minor, currency), why: '', basis: '', feeItem: '' });
export const looseRow = (key: string, row: Partial<EntryRow> = {}): EntryRow => ({ key, amount: '', why: '', basis: '', feeItem: '', ...row });

const majorIn = (minor: bigint, currency: string): string => {
  const scale = currencyMinorScale(currency);
  return scale === undefined ? '' : majorOfMinor(minor, scale);
};
export const minorIn = (text: string, currency: string): bigint | null => {
  const scale = currencyMinorScale(currency);
  return scale === undefined || !text.trim() ? null : minorOfMajor(text, scale);
};

// ── 贴进来的 ──

export interface PastedLine {
  /** 贴进来的原样：没对上的留在框里，照它写回去。 */
  raw: string;
  number: string;
  /** 没写金额的是空：照我们算的。写了读不成的也是空，`unreadable` 说明。 */
  minor: bigint | null;
  unreadable?: true;
}
const signs: Readonly<Record<string, string>> = { 'US$': 'USD', 'HK$': 'HKD', 'S$': 'SGD', 'SG$': 'SGD', 'NT$': 'TWD', 'A$': 'AUD', 'AU$': 'AUD', 'C$': 'CAD', 'CA$': 'CAD', 'CN¥': 'CNY', RMB: 'CNY', 人民币: 'CNY', 元: 'CNY', 圆: 'CNY' };
/** 紧挨着数字写的是哪个币种；光一个符号说不准的是空，不是币种的没有。三个大写字母的一律当作币种或单位：不是这张账单的，就不是它的钱。 */
function codeOf(mark: string, currency: string): string | undefined {
  if (/^[¥￥$€£]$/.test(mark)) return '';
  const word = mark.toUpperCase().replace('￥', '¥');
  return word === currency ? currency : (signs[word] ?? (/^[A-Z]{3}$/.test(mark) ? mark : undefined));
}
interface Priced {
  digits: string;
  /** 写着币种的才有；只有符号的是空。 */
  code?: string;
}
/** 像金额的一格：数字前后只跟着币种。十位以上又没有小数点的是号。 */
function pricedIn(cell: string, currency: string): Priced | null {
  const [, before = '', digits = '', after = ''] = /^(\D*?)(-?\d[\d,]*(?:\.\d+)?)(\D*)$/.exec(cell) ?? [];
  const codes = [before, after].filter(Boolean).map((mark) => codeOf(mark, currency));
  if (!digits || codes.includes(undefined) || /^\d{10,}$/.test(digits)) return null;
  return { digits, ...(codes.length ? { code: codes.find(Boolean) ?? '' } : {}) };
}
const looksSum = (cell: string) => /^(合计|总计|小计|共计|(sub|grand)?\s*total|sum)([:：].*)?$/i.test(cell);
const looksTime = (cell: string) => /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$|^\d{1,2}:\d{2}(:\d{2})?$/.test(cell);
/** 短短一格数字、前后带几个别的字：读不成金额，又可能就是金额。 */
const looksHalf = (cell: string) => /^\D{0,3}\d[\d,]*(\.\d+)?\D{0,3}$/.test(cell) && cell.replace(/\D/g, '').length < 10;
/**
 * 一行一票，照表格贴：号在前、金额在后，中间夹着日期、重量，金额后面再跟着币种、备注、日期都行。写着这张账单的币种的那一格是金额；没写币种的，
 * 最后一格是；最后一格不是的，只有一格像才认。认不准、写的是别的币种的都算没读成，不当作没写——没写的会照我们算的填。余下带数字的里面最长的
 * 那一格是号，只有一格的就是号。一格数字都没有的是表头，不算一行；合计那一行也不算。没有号、只写着是什么钱的（操作费这类），照写的那几个
 * 字当一行，不悄悄漏掉。
 */
export function pastedLines(text: string, scale: number, currency: string): PastedLine[] {
  return text.split(/\r?\n/).flatMap((raw) => {
    const cells = (/\s/.test(raw.trim()) ? raw.trim().split(/\s+/) : raw.trim().split(/[,，;；]/)).map((cell) => cell.replace(/^[,，;；]+|[,，;；]+$/g, '')).filter(Boolean);
    if (!cells.some((cell) => /\d/.test(cell))) return [];
    const reads = cells.map((cell) => pricedIn(cell, currency));
    const marks = new Set<number>();
    cells.forEach((cell, at) => {
      // 单独一格的三个字母还可能是国家、口岸，目录里有的才算币种。
      const code = /\d/.test(cell) ? undefined : codeOf(cell, currency);
      if (code === undefined || (code && code !== currency && currencyMinorScale(code) === undefined)) return;
      marks.add(at);
      const beside = [at - 1, at + 1].filter((each) => reads[each] && reads[each]?.code === undefined);
      // 夹在两个数中间的，说不清是跟着哪一个；是别的币种的，两个都不敢当这张账单的钱。
      if (beside.length === 1 || code !== currency) for (const each of beside) reads[each] = { ...reads[each]!, code };
    });
    const words = cells.map((_, at) => at).filter((at) => !marks.has(at));
    const mine = words.filter((at) => reads[at] && (reads[at]!.code === undefined || reads[at]!.code === '' || reads[at]!.code === currency));
    const marked = mine.filter((at) => reads[at]!.code !== undefined);
    const last = words[words.length - 1];
    const digits = words.filter((at) => /\d/.test(cells[at]) && !looksTime(cells[at]));
    const numbers = digits.filter((at) => !mine.includes(at));
    const loose = numbers.length ? mine : mine.slice(1);
    const price = marked.length === 1 && words.length > 1 ? marked[0] : words.length > 1 && mine.includes(last) ? last : loose.length === 1 ? loose[0] : undefined;
    const named = words.filter((at) => at !== price);
    if (looksSum(cells[named[0]] ?? '')) return [];
    const longest = named.filter((at) => digits.includes(at)).sort((a, b) => cells[b].length - cells[a].length)[0];
    const number = longest === undefined ? named.map((at) => cells[at]).filter((cell) => !looksTime(cell)).join(' ') : cells[longest];
    if (!number) return [];
    const minor = price === undefined ? null : minorOfMajor(reads[price]!.digits, scale);
    const unreadable = price === undefined ? digits.some((at) => at !== longest && (reads[at] || looksHalf(cells[at]))) : minor === null || minor <= 0n;
    return [{ raw: raw.trim(), number, minor: unreadable ? null : minor, ...(unreadable ? { unreadable: true as const } : {}) }];
  });
}

export interface Numbered {
  cost: SupplierCostRecord;
  /** 供应商账单上叫得出这一笔的几个号：运单号、包裹号、渠道单号、报关批次。 */
  numbers: readonly string[];
}
export interface PasteMatch {
  /** 成本 → 账单上收多少、写的是哪个号。 */
  taken: ReadonlyMap<string, { minor: bigint; number: string }>;
  /** 一笔都没对上的。 */
  left: PastedLine[];
  /** 同一个号下有几笔成本，金额哪笔也对不上：要人看着勾。 */
  several: PastedLine[];
}
interface MatchTerms {
  /** 早先贴过、已经有了着落的，不拿来再对一次。 */
  settled?: ReadonlySet<string>;
  /** 在别的账单上收过没有。 */
  billed?: (cost: SupplierCostRecord) => boolean;
  /** 这几个号的成本找全了没有。没找全的只认金额一样、又没收过的，剩下的都不猜。 */
  sure?: boolean;
}
/**
 * 先认金额一样、还没收过的；再认金额一样、别的账单上收过的——同一个号下另有一笔没收过的，也不能把重复收的算到它头上。金额都对不上的才往下猜：
 * 一个号下只剩一笔成本的，就是它，差多少留给人说；几笔合起来正好的，几笔都算上。没写金额的，这个号下没收过的几笔都算上。
 */
export function matchPasted(lines: readonly PastedLine[], costs: readonly Numbered[], { settled = new Set(), billed = () => false, sure = true }: MatchTerms = {}): PasteMatch {
  const by = new Map<string, SupplierCostRecord[]>();
  for (const { cost, numbers } of costs) for (const number of new Set(numbers.map((each) => each.toUpperCase()))) by.set(number, [...(by.get(number) ?? []), cost]);
  const taken = new Map<string, { minor: bigint; number: string }>();
  const open = ({ number }: PastedLine, twice: boolean) => (by.get(number.toUpperCase()) ?? []).filter((cost) => !settled.has(cost.version) && !taken.has(cost.version) && billed(cost) === twice);
  let rest = [...lines];
  for (const twice of sure ? [false, true] : [false])
    rest = rest.filter((line) => {
      const same = line.minor === null ? undefined : open(line, twice).find(({ amount }) => BigInt(amount) === line.minor);
      if (same) taken.set(same.version, { minor: BigInt(same.amount), number: line.number });
      return !same;
    });
  if (!sure) return { taken, left: rest, several: [] };
  const left: PastedLine[] = [];
  const several: PastedLine[] = [];
  for (const line of rest) {
    const waiting = open(line, false);
    const costsOn = waiting.length ? waiting : open(line, true);
    const sum = costsOn.reduce((total, { amount }) => total + BigInt(amount), 0n);
    if (!costsOn.length || line.unreadable) left.push(line);
    else if (line.minor === null || sum === line.minor) for (const { version, amount } of costsOn) taken.set(version, { minor: BigInt(amount), number: line.number });
    else if (costsOn.length === 1) taken.set(costsOn[0].version, { minor: line.minor, number: line.number });
    else several.push(line);
  }
  return { taken, left, several };
}

// ── 更正版的底子 ──

/** 同一份主张以前各版上的行。审过的结果按主张与行号认、不分版本，行号因此不能换，也不能给别的钱用。 */
export interface PastLines {
  /** 行号 → 用着它的最后那一行。 */
  lines: ReadonlyMap<string, SupplierBillLineRecord>;
  /** 成本 → 它记在哪几个行号上；后来让给了别的成本的不算。 */
  refsOf: ReadonlyMap<string, readonly string[]>;
  /** 上一版上就有的那几笔成本。 */
  kept: ReadonlySet<string>;
}
const costNow = ({ cost, expectedVersion }: SupplierBillLineRecord): string | undefined => cost?.replacedBy ?? expectedVersion;
/** 各版照先后给，后一版的盖过前一版的。 */
export function pastLinesOf(versions: readonly (readonly SupplierBillLineRecord[])[]): PastLines {
  const lines = new Map(versions.flat().map((line) => [line.line, line]));
  const refsOf = new Map<string, string[]>();
  for (const [ref, line] of lines) {
    const version = costNow(line);
    if (version) refsOf.set(version, [...(refsOf.get(version) ?? []), ref]);
  }
  return { lines, refsOf, kept: new Set((versions[versions.length - 1] ?? []).flatMap((line) => costNow(line) ?? [])) };
}
/** 新的一行从哪里来：上一版就有的那几行，和历版的行号。新账单两样都是空的。 */
export interface Ground {
  before: readonly EntryRow[];
  past: PastLines;
}
/** 这笔成本别处收过没有：在别的账单上、没有整行拒掉，或者形成过应付而不是这份账单自己的。上一版上就有的照那时的判法，不重新判。 */
export const billedBefore = ({ version, bills, progress }: Pick<SupplierCostRecord, 'version' | 'bills' | 'progress'>, { kept, refsOf }: PastLines): boolean =>
  !kept.has(version) && (billsOn(bills).length > 0 || (!refsOf.has(version) && (progress === 'ON_BILL' || progress === 'PAYABLE')));
const billsOn = (bills: SupplierCostRecord['bills']) => bills.filter(({ claimedAmount, rejectedAmount }) => BigInt(claimedAmount) > BigInt(rejectedAmount));
/** 改成账单上这个数。数没变的什么都不动；变了的，差在哪要重说，判成重复收费的还是重复收费。 */
const repriced = (row: EntryRow, minor: bigint, currency: string): EntryRow =>
  minorIn(row.amount, currency) === minor ? row : { ...row, amount: majorIn(minor, currency), why: row.why === 'DUPLICATE_BILLING' ? row.why : '', basis: '' };
/**
 * 勾上一笔成本时的那一行，不论是点的还是贴的。上一版就有的照上一版那一行，行号与原来的判法都在；只在更早几版上有的沿用那时的行号；别的账单上收过
 * 的判重复收费。
 */
export function rowFor(cost: SupplierCostRecord, currency: string, { before, past }: Ground, rows: readonly EntryRow[], minor?: bigint): EntryRow {
  const was = before.find((row) => row.version === cost.version && !rows.some(({ key }) => key === row.key));
  if (was) return minor === undefined ? was : repriced(was, minor, currency);
  const ref = past.refsOf.get(cost.version)?.find((each) => !rows.some((row) => row.ref === each));
  return { ...costRow(cost, currency, minor), ...(ref ? { ref } : {}), why: billedBefore(cost, past) ? 'DUPLICATE_BILLING' : '' };
}

// ── 贴进来的并进各行 ──

export interface Merged {
  rows: EntryRow[];
  /** 留在框里的。 */
  stay: PastedLine[];
  said: string;
  /** 要人看一眼的那几笔成本，摆在最前头。 */
  eyed: string[];
}
interface MergeTerms {
  currency: string;
  ground: Ground;
  /** 号与成本都找全了；没有的话，金额一样的先认下，别的留着再按一次。 */
  sure: boolean;
  /** 没有对应成本的那几行先填哪一项费用。 */
  feeItem: string;
  /** 给没有成本可挂的行起一个键。 */
  keyOf: () => string;
}
/** 哪一笔成本挂在哪一行上；同一笔成本的第二行不算。 */
export function holdersOf(rows: readonly EntryRow[]): Map<string, EntryRow> {
  const holders = new Map<string, EntryRow>();
  for (const row of rows) if (row.version && !holders.has(row.version)) holders.set(row.version, row);
  return holders;
}
export const settledBy = (rows: readonly EntryRow[]): ReadonlySet<string> => new Set(rows.flatMap(({ version, number }) => (version && number ? [version] : [])));
/** 哪几行说的是这个号。上一版带过来的没有另记号，没有对应成本的那几行把号写在说明里。 */
function sayingOf(rows: readonly EntryRow[]): (line: PastedLine) => EntryRow[] {
  const named = new Map<string, EntryRow[]>();
  for (const row of rows) if (row.number) named.set(row.number.toUpperCase(), [...(named.get(row.number.toUpperCase()) ?? []), row]);
  const noted = rows.filter(({ version, number, basis }) => !version && !number && basis);
  return ({ number }) => [...(named.get(number.toUpperCase()) ?? []), ...(number.length > 3 ? noted.filter(({ basis }) => basis.toUpperCase().includes(number.toUpperCase())) : [])];
}
export function mergePasted(pasted: readonly PastedLine[], rows: readonly EntryRow[], costs: readonly Numbered[], { currency, ground, sure, feeItem, keyOf }: MergeTerms): Merged {
  const costOf = new Map(costs.map(({ cost }) => [cost.version, cost]));
  const holders = holdersOf(rows);
  const amountOf = (row: EntryRow) => minorIn(row.amount, currency);
  const saying = sayingOf(rows);
  const once = sayingOf(ground.before.filter(({ version }) => !version));
  const lines = pasted.filter((line) => line.minor === null || !saying(line).some((row) => amountOf(row) === line.minor));
  const twice = (cost: SupplierCostRecord) => !holders.has(cost.version) && billedBefore(cost, ground.past);
  // 已经勾着的先认：几笔金额一样时，贴的是它。
  const byHeld = [...costs].sort((a, b) => Number(holders.has(b.cost.version)) - Number(holders.has(a.cost.version)));
  const { taken, left, several } = matchPasted(lines, byHeld, { settled: settledBy(rows), billed: twice, sure });
  const next = rows.map((row): EntryRow => {
    const now = row.version && holders.get(row.version) === row ? taken.get(row.version) : undefined;
    return now ? { ...repriced(row, now.minor, currency), number: now.number } : row;
  });
  for (const [version, { minor, number }] of taken) if (!holders.has(version)) next.push({ ...rowFor(costOf.get(version)!, currency, ground, next, minor), number });

  const unread = left.filter(({ unreadable }) => unreadable);
  const stay: Record<'unsure' | 'clash' | 'alike' | 'unread', PastedLine[]> = { unsure: [], clash: [], alike: [], unread };
  let [there, again, loose] = [pasted.length - lines.length, 0, 0];
  for (const line of left) {
    if (line.unreadable) continue;
    const twin = [...taken].find(([, each]) => each.number.toUpperCase() === line.number.toUpperCase() && each.minor === line.minor)?.[0];
    const was = once(line).find((row) => !next.some(({ key }) => key === row.key));
    const { minor } = line;
    if (!sure) stay.unsure.push(line);
    else if (saying(line).length) {
      if (minor === null) there += 1;
      else stay.clash.push(line);
    } else if (minor === null) unread.push(line);
    else if (twin) {
      // 一张账单上同一笔钱写了两行：上一版已经分成两行的认回那一行，没有的另起一行，算重复收费。
      const at = next.findIndex((row) => row.version === twin && !row.number);
      if (at >= 0) next[at] = { ...repriced(next[at], minor, currency), number: line.number };
      else next.push({ ...costRow(costOf.get(twin)!, currency, minor), key: keyOf(), number: line.number, why: 'DUPLICATE_BILLING' });
      again += 1;
    } else if (was) {
      next.push({ ...repriced(was, minor, currency), number: line.number });
      loose += 1;
    } else if (rows.some((row) => !row.version && !row.number && amountOf(row) === minor)) stay.alike.push(line);
    else {
      next.push(looseRow(keyOf(), { number: line.number, amount: majorIn(minor, currency), feeItem }));
      loose += 1;
    }
  }
  const matched = [...taken].filter(([version]) => !twice(costOf.get(version)!));
  const off = matched.filter(([version, { minor }]) => costOf.get(version)!.amount !== minor.toString()).length;
  const blank = lines.filter(({ minor, unreadable, number }) => minor === null && !unreadable && [...taken.values()].some((each) => each.number === number)).length;
  return {
    rows: next,
    stay: [...stay.unsure, ...several, ...stay.clash, ...stay.alike, ...unread],
    eyed: next.flatMap((row) => (row.version && wantsEye(row, costOf.get(row.version), currency) ? [row.version] : [])),
    said: [
      `贴了 ${pasted.length} 行，对上 ${matched.length} 笔成本${off ? `，其中 ${off} 笔金额不一样` : ''}`,
      blank && `${blank} 行没写金额，照我们算的填了，核一下账单`,
      taken.size > matched.length && `${taken.size - matched.length} 笔在别的账单上收过`,
      again && `${again} 行和这张账单上另一行收的是同一笔钱`,
      loose && `${loose} 行我们没有对应的成本，列在最前头`,
      there && `${there} 行上面已经有了`,
      several.length && `${several.length} 行留在框里：同一个号有几笔成本，金额哪笔也对不上，要你看着勾`,
      stay.clash.length && `${stay.clash.length} 行留在框里：这个号上面已经有一行，金额不一样，要改就改那一行`,
      stay.alike.length && `${stay.alike.length} 行留在框里：和上一版没有对应成本的一行金额一样，是同一行就从框里删掉，不是的点「加一行没有对应成本的」`,
      unread.length && `${unread.length} 行留在框里：没认出号，或者金额读不准`,
      stay.unsure.length && `${stay.unsure.length} 行留在框里：这次没查成，再按一次「对一下」`,
    ]
      .filter(Boolean)
      .join('；'),
  };
}

// ── 逐行 ──

export type RowKind = 'MATCHED' | 'QUANTITY_VARIANCE' | 'PRICE_VARIANCE' | 'NO_MATCHING_OCCURRENCE' | 'DUPLICATE_BILLING';
/** 这一行算哪一类；金额不一样、还没说差在哪的是空。 */
export function kindOf(row: EntryRow, cost: Pick<SupplierCostRecord, 'amount'> | undefined, currency: string): RowKind | '' {
  if (!cost) return 'NO_MATCHING_OCCURRENCE';
  if (row.why === 'DUPLICATE_BILLING') return row.why;
  return minorIn(row.amount, currency)?.toString() === cost.amount ? 'MATCHED' : row.why;
}
/** 金额与我们算的差多少；填不成数、一样的是空。 */
export function offBy(row: EntryRow, cost: Pick<SupplierCostRecord, 'amount'> | undefined, currency: string): bigint | null {
  const minor = minorIn(row.amount, currency);
  if (!cost || minor === null || minor <= 0n) return null;
  return minor === BigInt(cost.amount) ? null : minor - BigInt(cost.amount);
}
export const offText = (off: bigint, currency: string): string => `${off > 0n ? '多' : '少'}收 ${formatMoney((off < 0n ? -off : off).toString(), currency)}`;

export type RowIssues = Partial<Record<'amount' | 'why' | 'feeItem' | 'basis', string>>;
export function rowIssues(row: EntryRow, cost: Pick<SupplierCostRecord, 'amount'> | undefined, currency: string): RowIssues {
  const minor = minorIn(row.amount, currency);
  const amount = minor === null || minor <= 0n ? '照账单写金额，例如 12.34' : undefined;
  return {
    ...(amount ? { amount } : {}),
    ...(!amount && kindOf(row, cost, currency) === '' ? { why: '选差在哪' } : {}),
    ...(!cost && !row.feeItem ? { feeItem: '选算哪一项费用' } : {}),
    ...(!cost && !row.basis.trim() && !row.number ? { basis: '写账单上这一行写的是什么' } : {}),
  };
}
/** 这一行要不要人看一眼：对不上的、没填好的。 */
export const wantsEye = (row: EntryRow, cost: SupplierCostRecord | undefined, currency: string): boolean => kindOf(row, cost, currency) !== 'MATCHED';

/** 对账依据。人写了照写；没写的照几个数说清楚：差了多少、在哪张上收过、账单上写的是哪个号。 */
export function basisOf(row: EntryRow, cost: Pick<SupplierCostRecord, 'amount' | 'bills'> | undefined, currency: string): string {
  const said = row.basis.trim();
  if (said) return said;
  if (!cost) return `账单上写的是 ${row.number ?? ''}，我们没有对应的成本`;
  if (row.why === 'DUPLICATE_BILLING') return billsOn(cost.bills).length ? `已经在账单 ${[...new Set(billsOn(cost.bills).map(({ supplierBillNumber, claim }) => supplierBillNumber ?? claim))].join('、')} 上收过` : '同一笔钱收了两次';
  const off = offBy(row, cost, currency) ?? 0n;
  return `账单收 ${formatMoney((minorIn(row.amount, currency) ?? 0n).toString(), currency)}，按我们算的是 ${formatMoney(cost.amount, currency)}，${offText(off, currency)}`;
}

/** 更正版上，上一版的各行原样带过来：对的那笔成本后来换了版的，照换过的那一版重新比。 */
export function rowsFromBill(lines: readonly SupplierBillLineRecord[], costs: ReadonlyMap<string, Pick<SupplierCostRecord, 'amount' | 'withdrawnAt'>>, currency: string): EntryRow[] {
  return lines.map((line): EntryRow => {
    const now = costNow(line);
    const cost = now ? costs.get(now) : undefined;
    const same = !!cost && cost.amount === line.claimedAmount;
    const kept = !!cost && line.expectedVersion === now;
    const why: OffReason = line.classification === 'DUPLICATE_BILLING' ? 'DUPLICATE_BILLING' : same || !(line.classification === 'QUANTITY_VARIANCE' || line.classification === 'PRICE_VARIANCE') ? '' : line.classification;
    return {
      key: `line/${line.line}`,
      ...(cost ? { version: now } : {}),
      ref: line.line,
      amount: majorIn(BigInt(line.claimedAmount), currency),
      why,
      basis: cost ? (kept && (!same || why) ? (line.basis ?? '') : '') : (line.basis ?? (line.expectedVersion ? '原来对的那笔成本已经撤下' : '')),
      feeItem: cost ? '' : line.feeItem,
    };
  });
}

// ── 整张 ──

/** 勾着的成本都记在同一个公司主体名下的，账单就是开给它的。 */
export function entityOf(costs: readonly Pick<SupplierCostRecord, 'legalEntity'>[]): string {
  const entities = new Set(costs.map(({ legalEntity }) => legalEntity).filter(Boolean));
  return entities.size === 1 ? ([...entities][0] ?? '') : '';
}
/** 账期照勾着的成本最晚发生在哪个月。 */
export function periodOf(costs: readonly Pick<SupplierCostRecord, 'occurredAt'>[], timeZone: string): string {
  const latest = costs.reduce((last, { occurredAt }) => (Date.parse(occurredAt) > last ? Date.parse(occurredAt) : last), 0);
  return latest ? wallTimeOf(new Date(latest), timeZone).slice(0, 7) : '';
}

export interface EntryBill {
  supplier: string;
  number: string;
  legalEntity: string;
  period: string;
  currency: string;
  receivedAt: string;
  /** 补的是哪一张；不是追加的是空。 */
  supplements: string;
}
export type EntryContent = Omit<SupplierBillReceptionPayload, 'claim' | 'version'>;
/** 送出去的内容，主张与版本除外。行号：更正版沿用原来的，新添的往后排；`usedRefs` 是这份主张历版用过的，一个都不占。 */
export function contentOf(bill: EntryBill, rows: readonly EntryRow[], costs: ReadonlyMap<string, SupplierCostRecord>, usedRefs: readonly string[] = []): EntryContent {
  const taken = new Set([...usedRefs, ...rows.flatMap(({ ref }) => (ref ? [ref] : []))]);
  let next = 0;
  const free = () => {
    do next += 1;
    while (taken.has(String(next)));
    return String(next);
  };
  const lines = rows.map((row) => ({ row, cost: row.version ? costs.get(row.version) : undefined, line: row.ref ?? free() }));
  return {
    supplier: bill.supplier,
    supplierBillNumber: bill.number.trim(),
    legalEntity: bill.legalEntity,
    period: bill.period.trim(),
    currency: bill.currency,
    lines: lines.map(({ row, cost, line }) => ({ line, feeItem: cost?.feeItem ?? row.feeItem, claimed: (minorIn(row.amount, bill.currency) ?? 0n).toString() })),
    receivedAt: bill.receivedAt,
    ...(bill.supplements ? { supplementsClaim: bill.supplements } : {}),
    directives: lines.map(({ row, cost, line }) => {
      const classification = kindOf(row, cost, bill.currency);
      return { line, classification, ...(cost ? { expectedVersion: cost.version } : {}), ...(classification === 'MATCHED' ? {} : { basis: basisOf(row, cost, bill.currency) }) };
    }),
  };
}
