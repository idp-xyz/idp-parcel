// 会计科目页的取数与说法（纯逻辑，node:test 直接跑）：一个科目被谁记着、能不能停、下一个明细编什么号。

import type { BalanceDirection, LedgerAccountCategory } from '../../vocabulary/ledger-account-templates';
import { ledgerAccountChoices, ledgerAccountRows, ledgerSideLabels, type LedgerAccountDraft, type LedgerAccountRow, type LedgerSide } from '../settlement/ledger-accounts';
import { postingRoleLabel } from '../ledger-books/ledger-books-words';
import type { SettlementParameterRow } from '../settlement/parameters';
import type { LedgerBookRecord } from '../settlement/voucher-api';
import type { AccountPlace } from './accounts-address';

/** 哪家公司的账套把它选作什么。 */
export interface BookUse {
  entity: string;
  what: string;
}
export interface Account extends LedgerAccountRow {
  books: BookUse[];
}
/** 各家公司的账套读回来没有：没读到的，不能说没有账套选着。 */
export type BooksRead = 'read' | 'reading' | 'missed';
/** 科目按树排，连同选着它的费用代码与账套。 */
export function accountsOf(parameters: readonly SettlementParameterRow[], books: readonly LedgerBookRecord[], feeItemName: (item: string) => string = (item) => item): Account[] {
  const uses = new Map<string, BookUse[]>();
  const put = (account: string, use: BookUse) => uses.set(account, [...(uses.get(account) ?? []), use]);
  for (const { legalEntity: entity, postings, feeItemCosts } of books) {
    for (const { role, currency, fundsSource, account } of postings) put(account, { entity, what: [postingRoleLabel(role), currency, fundsSource].filter(Boolean).join('，') });
    for (const { feeItem, account } of feeItemCosts) put(account, { entity, what: `${feeItemName(feeItem)}的成本` });
  }
  return ledgerAccountRows(parameters).map((row) => ({ ...row, books: uses.get(row.code) ?? [] }));
}

// ── 谁记在这里 ──

export const usesOf = ({ chargeCodes, books }: Pick<Account, 'chargeCodes' | 'books'>): number => chargeCodes.length + books.length;
/** 有费用代码或账套记着，却已经记不了：下面有了明细，或者停用了。凭证编到它就停下。 */
export const toRepick = (row: Pick<Account, 'chargeCodes' | 'books' | 'childCount' | 'active'>): boolean => usesOf(row) > 0 && (row.childCount > 0 || !row.active);
export function usesText({ chargeCodes, books }: Pick<Account, 'chargeCodes' | 'books'>): string {
  const income = chargeCodes.filter(({ side }) => side === 'INCOME').length;
  const cost = chargeCodes.length - income;
  const entities = new Set(books.map(({ entity }) => entity)).size;
  return [income ? `${income} 个费用代码的收入` : '', cost ? `${cost} 个费用代码的成本` : '', entities ? `${entities} 家公司的账套` : ''].filter(Boolean).join('、');
}
export const usesTitle = ({ chargeCodes, books }: Pick<Account, 'chargeCodes' | 'books'>, nameOf: (entity: string) => string): string =>
  [...chargeCodes.map(({ chargeCode, side }) => `${chargeCode}（${ledgerSideLabels[side]}）`), ...books.map(({ entity, what }) => `${nameOf(entity)}：${what}`)].join('、');

/** 停用以前要先办的一样，以及去哪办。 */
export interface StopBlock {
  text: string;
  fix: 'details' | 'repick' | 'books';
}
/** 停用以前要先办的几样；空着就能停。 */
export function stopBlocks(row: Pick<Account, 'activeChildCount' | 'chargeCodes' | 'books'>): StopBlock[] {
  const codes = new Set(row.chargeCodes.map(({ chargeCode }) => chargeCode)).size;
  const entities = new Set(row.books.map(({ entity }) => entity)).size;
  return [
    ...(row.activeChildCount ? [{ text: `下面还有 ${row.activeChildCount} 个明细在用，先把它们停了`, fix: 'details' as const }] : []),
    ...(codes ? [{ text: `还有 ${codes} 个费用代码记在它上面，先给它们改选`, fix: 'repick' as const }] : []),
    ...(entities ? [{ text: `还有 ${entities} 家公司的账套选着它，先在账套设置里改选`, fix: 'books' as const }] : []),
  ];
}
/** 改选时能挑的：它自己的明细排在前面，多半就是要细分到它们上。 */
export function repickChoices(rows: readonly Account[], from: string, side: LedgerSide): { value: string; label: string }[] {
  const mine = ({ value }: { value: string }) => value.startsWith(from) && value !== from;
  const all = ledgerAccountChoices(rows, side).filter(({ value }) => value !== from);
  return [...all.filter(mine), ...all.filter((each) => !mine(each))];
}

// ── 树 ──

export interface Shown extends Account {
  /** 自己不合条件，因为下面有合条件的才留着。 */
  beside: boolean;
}
/** 合条件的连同它们的各级上级；没在找东西时，收起来的不列下级。 */
export function shownAccounts(rows: readonly Account[], { repick, kind, stopped }: AccountPlace, search: string, folded: ReadonlySet<string>): Shown[] {
  const words = search.trim().toLowerCase();
  const fits = (row: Account) =>
    (stopped || row.active || repick) && (!repick || toRepick(row)) && (!kind || row.category === kind) && (!words || row.code.toLowerCase().includes(words) || row.fullName.toLowerCase().includes(words));
  const byCode = new Map(rows.map((row) => [row.code, row]));
  const kept = new Map<string, boolean>();
  for (const row of rows) {
    if (!fits(row)) continue;
    kept.set(row.code, false);
    for (let up = row.parent ? byCode.get(row.parent) : undefined; up && !kept.has(up.code); up = up.parent ? byCode.get(up.parent) : undefined) kept.set(up.code, true);
  }
  const looking = !!words || repick;
  const hidden = (row: Account): boolean => {
    for (let up = row.parent; up; up = byCode.get(up)?.parent) if (folded.has(up)) return true;
    return false;
  };
  return rows.flatMap((row) => (kept.has(row.code) && (looking || !hidden(row)) ? [{ ...row, beside: kept.get(row.code) ?? false }] : []));
}

// ── 登一个 ──

/** 下一个明细编什么号：照已有明细的写法往后接，头一个从 01 起；位数照旧，排满了就不猜。最后一号（99）多半留给「其他」，排的时候跳过它。 */
export function nextCode(parent: string, rows: readonly Pick<Account, 'code' | 'parent'>[]): string {
  const kids = rows.filter((row) => row.parent === parent).map(({ code }) => code.slice(parent.length));
  const last = [...kids].sort((left, right) => Number(left.replace('.', '')) - Number(right.replace('.', ''))).pop();
  if (!last) return `${parent}01`;
  const width = last.replace('.', '').length;
  const taken = kids.map((kid) => Number(kid.replace('.', '')));
  const top = 10 ** width - 1;
  const next = Math.max(0, ...taken.filter((each) => each < top)) + 1;
  return next >= top ? '' : `${parent}${last.startsWith('.') ? '.' : ''}${String(next).padStart(width, '0')}`;
}
/** 这一类科目平时在哪一方；损益类两方都有，要人选。 */
export const usualDirection = (category: LedgerAccountCategory): BalanceDirection | '' => (category === 'ASSET' || category === 'COST' ? 'DEBIT' : category === 'LIABILITY' || category === 'EQUITY' ? 'CREDIT' : '');

export type NewAccount = Omit<LedgerAccountDraft, 'category' | 'direction'> & { category: LedgerAccountCategory | ''; direction: BalanceDirection | '' };
/** 各格不对在哪，与服务端同一套规则。 */
export function newAccountIssues(draft: NewAccount, rows: readonly Pick<Account, 'code' | 'fullName'>[]): Partial<Record<'code' | 'name' | 'category' | 'direction', string>> {
  const code = draft.code.trim();
  const same = rows.find((row) => row.code === code);
  const shaped = draft.parent ? code.startsWith(draft.parent) && /^\.?[0-9]{1,4}$/.test(code.slice(draft.parent.length)) : /^[0-9]{4}$/.test(code);
  return {
    code: !code ? '写上编码' : !shaped ? (draft.parent ? `上级编码 ${draft.parent} 后面接 1 到 4 位数字，如 ${draft.parent}01 或 ${draft.parent}.01` : '一级科目是 4 位数字，如 6001') : same ? `${code} 已经登过了，是「${same.fullName}」` : undefined,
    name: nameIssue(draft.name),
    category: draft.category ? undefined : '选一类',
    direction: draft.direction ? undefined : '选借方还是贷方',
  };
}
export const nameIssue = (name: string): string | undefined => (!name.trim() ? '写上名称' : [...name.trim()].length > 40 ? '最多 40 个字' : undefined);
