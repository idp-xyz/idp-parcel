// 费用代码页的取数与说法（纯逻辑，node:test 直接跑）：一个代码归在哪项、收付各记哪个科目、用在几处，还差什么。
//
// 代码目录由计价保管，归类与科目登在结算的册上：两边各读各的，哪一边没读到，那一边的几格就说不知道，不当成没有。

import type { ChargeCodeRecord } from '../../vocabulary/charge-code-catalogue';
import { chargeCodeLibrary, chargeCodeLibraryEntry, type ChargeCodeLibraryEntry } from '../../vocabulary/charge-code-library';
import { ledgerAccountChoices, ledgerAccountRows, ledgerSideLabels, type LedgerAccountRow, type LedgerSide } from '../settlement/ledger-accounts';
import { rowsOfRegister, type SettlementParameterRow } from '../settlement/parameters';
import { unsorted, type CodePlace, type CodeTask } from './charge-codes-address';

export const sides = ['INCOME', 'COST'] as const;

/** 一头选着的科目。`bad` 是凭证记不到它上面的缘故。 */
export interface AccountOn {
  account: string;
  name: string;
  revision: number;
  bad?: string;
}
export interface Code {
  code: string;
  /** 缺席：迁移收进来、还没起名的。 */
  name?: string;
  /** 名称最新是第几版：改名时一并报上去，别人在这以后又改过的不盖掉。 */
  revision: number;
  registeredAt?: string;
  /** 总价设了下限、上限时系统自己补的那一行。 */
  builtIn: boolean;
  item?: string;
  basis?: string;
  accounts: Partial<Record<LedgerSide, AccountOn>>;
  /** 此刻用着它的客户价格表、供应商价格表与仓储计费方案各几份。 */
  sells: number;
  buys: number;
  plans: number;
  kind: string;
  gaps: CodeTask[];
}
export const usedCount = ({ sells, buys, plans }: Pick<Code, 'sells' | 'buys' | 'plans'>): number => sells + buys + plans;
/** 用在这一头的才要选这一头的科目：收客户的记收入，付供应商的记成本。 */
export const sideInUse = ({ sells, buys, plans }: Pick<Code, 'sells' | 'buys' | 'plans'>, side: LedgerSide): boolean => (side === 'INCOME' ? sells + plans : buys) > 0;
export const missingSides = (row: Code): LedgerSide[] => sides.filter((side) => sideInUse(row, side) && !row.accounts[side]);

// ── 参考库的分类 ──

export const builtInKind = 'built-in';
export const ownKind = 'own';
const kindOf = (code: string, builtIn: boolean): string => (builtIn ? builtInKind : (chargeCodeLibrary.find(({ entries }) => entries.some((entry) => entry.code === code))?.id ?? ownKind));
const kinds: readonly { value: string; label: string }[] = [...chargeCodeLibrary.map(({ id, name }) => ({ value: id, label: name })), { value: ownKind, label: '自己定的' }, { value: builtInKind, label: '系统补的' }];
export const kindLabel = (kind: string): string => kinds.find(({ value }) => value === kind)?.label ?? kind;
/** 册上有代码的几类，照参考库的次序。 */
export const kindChoices = (rows: readonly Code[]): { value: string; label: string }[] => kinds.filter(({ value }) => rows.some(({ kind }) => kind === value));

// ── 册 ──

const orderInLibrary = new Map(chargeCodeLibrary.flatMap(({ entries }) => entries).map(({ code }, index) => [code, index]));
const kindOrder = new Map(kinds.map(({ value }, index) => [value, index]));

/**
 * 每个代码一行。`parameters` 没读到的给 null：归类与科目不知道，一样也不算缺。没登过会计科目的公司还不用这一套，没选科目的不催。
 */
export function codesOf(catalogue: readonly ChargeCodeRecord[], parameters: readonly SettlementParameterRow[] | null): Code[] {
  const all = [...(parameters ?? [])];
  const mapped = new Map(rowsOfRegister(all, 'fee-item-mapping').map(({ fields }) => [fields.pricing_charge_code ?? '', fields]));
  const ledger = new Map(ledgerAccountRows(all).map((row) => [row.code, row]));
  const picked = new Map<string, Partial<Record<LedgerSide, AccountOn>>>();
  for (const { fields } of rowsOfRegister(all, 'charge-code-ledger-account')) {
    const { pricing_charge_code: code = '', ledger_account: account, revision } = fields;
    if (!account) continue;
    const on = ledger.get(account);
    const bad = !on ? undefined : !on.active ? '停用了' : on.childCount ? '下面有了明细' : undefined;
    picked.set(code, { ...picked.get(code), [fields.side as LedgerSide]: { account, name: on?.fullName ?? '', revision: Number(revision ?? 0), bad } });
  }
  return catalogue
    .map((entry): Code => {
      const cards = entry.priceCardsInUse ?? 0;
      // 旧后台不分销售与采购，在用的价卡都当会收客户的钱。
      const sells = entry.sellPriceCardsInUse ?? cards;
      const mapping = mapped.get(entry.chargeCode);
      const row: Code = {
        code: entry.chargeCode,
        name: entry.name || undefined,
        revision: entry.revision ?? 0,
        registeredAt: entry.registeredAt,
        builtIn: !!entry.builtIn,
        item: mapping?.fee_item || undefined,
        basis: mapping?.basis_ref || undefined,
        accounts: picked.get(entry.chargeCode) ?? {},
        sells,
        buys: Math.max(0, cards - sells),
        plans: entry.warehousePlansInUse ?? 0,
        kind: kindOf(entry.chargeCode, !!entry.builtIn),
        gaps: [],
      };
      if (parameters) {
        if (usedCount(row) && !row.item) row.gaps.push('sort');
        if (sides.some((side) => row.accounts[side]?.bad)) row.gaps.push('repick');
        if (ledger.size && missingSides(row).length) row.gaps.push('accounts');
      }
      return row;
    })
    .sort((left, right) => rank(left) - rank(right) || (kindOrder.get(left.kind) ?? 0) - (kindOrder.get(right.kind) ?? 0) || (orderInLibrary.get(left.code) ?? 0) - (orderInLibrary.get(right.code) ?? 0) || left.code.localeCompare(right.code));
}
/** 会让费用停住的排最前，出不了凭证的其次。 */
const rank = ({ gaps }: Code) => (gaps.includes('sort') ? 0 : gaps.length ? 1 : 2);

/** 名称、代码、行业叫法、归在哪项、记在哪个科目里有这几个字的。 */
export function shownCodes(rows: readonly Code[], { task, item, kind, lacks }: CodePlace, search: string, itemName: (item: string) => string = (each) => each): Code[] {
  const typed = search.trim().toLowerCase();
  return rows.filter((row) => {
    if (task && !row.gaps.includes(task)) return false;
    if (item && (item === unsorted ? !!row.item : row.item !== item)) return false;
    if (kind && row.kind !== kind) return false;
    if (lacks && row.accounts[lacks]) return false;
    if (!typed) return true;
    const known = chargeCodeLibraryEntry(row.code);
    return [row.code, row.name ?? '', known?.name ?? '', known?.term ?? '', row.item ?? '', row.item ? itemName(row.item) : '', ...sides.flatMap((side) => [row.accounts[side]?.account ?? '', row.accounts[side]?.name ?? ''])].some((each) => each.toLowerCase().includes(typed));
  });
}

export const nameOf = ({ code, name }: Pick<Code, 'code' | 'name'>): string => name || code;
/** 代码写在名称后头，几个一起办时分得清是哪一个。 */
export const fullNameOf = ({ code, name }: Pick<Code, 'code' | 'name'>): string => (name ? `${name}（${code}）` : code);
export const usedText = ({ sells, buys, plans }: Pick<Code, 'sells' | 'buys' | 'plans'>): string => [sells ? `客户价格表 ${sells} 张` : '', buys ? `供应商价格表 ${buys} 张` : '', plans ? `仓储方案 ${plans} 个` : ''].filter(Boolean).join('、');
export const accountText = ({ account, name }: AccountOn): string => (name ? `${account} ${name}` : account);
/** 这一行差着的那几样，连同会怎样。 */
export function gapText(row: Code): string {
  const bad = sides.flatMap((side) => (row.accounts[side]?.bad ? [`${ledgerSideLabels[side]} ${row.accounts[side]?.account} ${row.accounts[side]?.bad}`] : []));
  const missing = missingSides(row).map((side) => ledgerSideLabels[side]);
  return [
    row.gaps.includes('sort') ? '在用着却没归进费用项目，它的费用一算出来就停住。' : '',
    bad.length ? `${bad.join('，')}，用到它的业务出不了凭证。` : '',
    row.gaps.includes('accounts') ? `没选${missing.join('、')}，用到它的业务出不了凭证。` : '',
  ].join('');
}

// ── 登一个 ──

const shape = /^[A-Z][A-Z0-9_]*$/;
/** 输入时就规整成代码的写法：小写转大写，空格与横线换成下划线。 */
export const normalizeCode = (text: string): string => text.toUpperCase().replace(/[\s-]+/g, '_');
type Known = readonly Pick<Code, 'code' | 'name'>[];
export function codeIssue(code: string, rows: Known): string | undefined {
  const same = rows.find((each) => each.code === code);
  if (!code) return '写上代码';
  if (!shape.test(code)) return '只用大写字母、数字和下划线，以字母开头';
  return same ? `${code} 已经登过了${same.name ? `，是「${same.name}」` : ''}` : undefined;
}
/** `mine` 是正在改名的那一个。 */
export function nameIssue(name: string, rows: Known, mine = ''): string | undefined {
  const typed = name.trim();
  if (!typed) return '写上名称';
  if ([...typed].length > 40) return '最多 40 个字';
  const same = rows.find((each) => each.name === typed && each.code !== mine);
  return same ? `「${typed}」已经是 ${same.code} 的名称了，换一个分得开的` : undefined;
}
/** 写的是参考库里的代码就带出它的名称；人改过的名称不动。 */
export function nameFor(code: string, before: { code: string; name: string }): string {
  const last = chargeCodeLibraryEntry(before.code)?.name;
  if (before.name.trim() && before.name !== last) return before.name;
  return chargeCodeLibraryEntry(code)?.name ?? '';
}

// ── 归类 ──

/** 归类时可选的费用项目，照名称摆。 */
export const itemChoices = (parameters: readonly SettlementParameterRow[], itemName: (item: string) => string): { value: string; label: string }[] =>
  rowsOfRegister([...parameters], 'fee-item')
    .flatMap(({ fields }) => (fields.fee_item ? [{ value: fields.fee_item, label: itemName(fields.fee_item) }] : []))
    .sort((left, right) => left.value.localeCompare(right.value));
/** 归类用过的依据，后登的在前。 */
export const basesUsed = (parameters: readonly SettlementParameterRow[]): string[] => [
  ...new Set(
    rowsOfRegister([...parameters], 'fee-item-mapping')
      .map(({ fields }) => fields)
      .filter(({ basis_ref }) => basis_ref)
      .sort((left, right) => (right.registered_at ?? '').localeCompare(left.registered_at ?? ''))
      .map(({ basis_ref }) => basis_ref as string),
  ),
];
/** 总价超出上限时系统自己补的那一行：只会是减的。 */
export const capCode = 'MAXIMUM_CHARGE';
/** 归进这一项的全是减钱的、没有被减的那笔费用：这一项合起来是负数，算费会停住。 */
export function discountAlone(chosen: readonly string[], item: string, rows: readonly Code[]): boolean {
  const deducts = (code: string) => code === capCode || kindOf(code, false) === 'discount';
  return chosen.some(deducts) && [...chosen, ...rows.filter((row) => row.item === item).map(({ code }) => code)].every(deducts);
}

// ── 选科目 ──

export const accountChoices = (accounts: readonly LedgerAccountRow[], side: LedgerSide) => ledgerAccountChoices(accounts, side);
export interface AccountChange {
  code: string;
  name: string;
  side: LedgerSide;
  account: string;
  seen: number;
}
/** 几个代码一起改成这两个科目，真要改的是哪几处；本来就是的不送。 */
export const accountChanges = (rows: readonly Code[], to: Readonly<Record<LedgerSide, string>>): AccountChange[] =>
  rows.flatMap((row) => sides.flatMap((side) => (to[side] && row.accounts[side]?.account !== to[side] ? [{ code: row.code, name: fullNameOf(row), side, account: to[side], seen: row.accounts[side]?.revision ?? 0 }] : [])));

// ── 从参考库加 ──

export interface LibraryLine extends ChargeCodeLibraryEntry {
  /** 登过的，现在叫什么。 */
  registered?: string;
}
export interface LibraryKind {
  id: string;
  name: string;
  about: string;
  lines: LibraryLine[];
  held: number;
  total: number;
}
/** 参考库照册标出登过的，再照搜的字筛；搜不到东西的类不列，数照整类数。 */
export function libraryOf(rows: Known, search = ''): LibraryKind[] {
  const typed = search.trim().toLowerCase();
  const names = new Map(rows.map((row) => [row.code, nameOf(row)]));
  return chargeCodeLibrary.flatMap(({ id, name, description, entries }) => {
    const lines = entries.map((entry): LibraryLine => ({ ...entry, registered: names.get(entry.code) }));
    const found = lines.filter((line) => !typed || [line.code, line.name, line.term, line.note].some((text) => text.toLowerCase().includes(typed)));
    return found.length ? [{ id, name, about: description, lines: found, held: lines.filter(({ registered }) => registered !== undefined).length, total: lines.length }] : [];
  });
}
