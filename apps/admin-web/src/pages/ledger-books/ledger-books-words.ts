// 账套设置页的取数与说法（纯逻辑，node:test 直接跑）。账套是一家公司主体在租户财务系统里的那一套账：用哪种币记账、哪几种业务由本产品
// 出凭证、往来与银行各记哪个科目、外币用哪条汇率、导入文件排成什么样。各格都是租户取值，没设的照实说没设，不替人选。

import type { LedgerAccountCategory } from '../../vocabulary/ledger-account-templates';
import type { LayoutFile } from '../../vocabulary/voucher-layouts';
import type { LedgerAccountRow } from '../settlement/ledger-accounts';
import type { LedgerBookDocument, LedgerBookRecord, PostingAccount, PostingRole, VoucherKind } from '../settlement/voucher-api';
import type { BookPlace } from './ledger-books-address';

export const voucherKinds: readonly { kind: VoucherKind; label: string; note: string }[] = [
  { kind: 'RECEIVABLE', label: '应收', note: '已确认的客户费用与费用调整：借应收账款，贷各费用代码的收入科目' },
  { kind: 'COMPENSATION', label: '赔付', note: '核定给客户的赔款：借赔付支出，抵扣对账单的贷应收账款，另行付款的贷应付客户赔款' },
  { kind: 'PAYABLE', label: '应付', note: '审核通过的供应商应付与贷项：借各费用代码的成本科目，贷应付账款' },
  { kind: 'RECOVERY', label: '追偿', note: '责任方认可的追偿款：借应收追偿款，贷追偿冲减' },
  { kind: 'FUNDS', label: '收付款', note: '已采用的到账与付出：银行记全额，核销过的冲应收应付，没核销的记预收预付' },
];
export function voucherKindLabel(kind: string): string {
  return voucherKinds.find((item) => item.kind === kind)?.label ?? kind;
}

export interface PostingRoleSpec {
  role: PostingRole;
  label: string;
  hint: string;
  /** 没选时记到哪里。没有这一格的不选就出不了凭证。 */
  unset?: string;
  categories: readonly LedgerAccountCategory[];
  /** 出哪几种凭证会用到它。 */
  usedBy: readonly VoucherKind[];
  /** 这种凭证里碰上这一样才用到它；没碰上，不选也出得来。 */
  onlyFor?: { kind: VoucherKind; what: string };
}
export const postingRoles: readonly PostingRoleSpec[] = [
  { role: 'RECEIVABLE', label: '应收账款', hint: '客户欠本公司的款', categories: ['ASSET', 'COMMON'], usedBy: ['RECEIVABLE', 'COMPENSATION', 'FUNDS'] },
  { role: 'PAYABLE', label: '应付账款', hint: '本公司欠供应商的款', categories: ['LIABILITY', 'COMMON'], usedBy: ['PAYABLE', 'FUNDS'] },
  { role: 'ADVANCE_RECEIPT', label: '预收账款', hint: '收到了、还没核销的款', unset: '不单设，记在应收账款', categories: ['ASSET', 'LIABILITY', 'COMMON'], usedBy: ['FUNDS'] },
  { role: 'ADVANCE_PAYMENT', label: '预付账款', hint: '付出了、还没核销的款', unset: '不单设，记在应付账款', categories: ['ASSET', 'LIABILITY', 'COMMON'], usedBy: ['FUNDS'] },
  { role: 'BANK', label: '银行存款', hint: '几个银行户各记一个明细的，下面按账户加', categories: ['ASSET', 'COMMON'], usedBy: ['FUNDS'] },
  { role: 'COMPENSATION_EXPENSE', label: '赔付支出', hint: '赔给客户的款记哪个损益或成本科目', categories: ['PROFIT_LOSS', 'COST'], usedBy: ['COMPENSATION'] },
  { role: 'COMPENSATION_PAYABLE', label: '应付客户赔款', hint: '另行付款的赔款，付出之前记在这里', categories: ['LIABILITY', 'COMMON'], usedBy: ['COMPENSATION'], onlyFor: { kind: 'FUNDS', what: '付给客户的赔款' } },
  { role: 'RECOVERY_RECEIVABLE', label: '应收追偿款', hint: '责任方认了、还没收到的款', categories: ['ASSET', 'COMMON'], usedBy: ['RECOVERY'], onlyFor: { kind: 'FUNDS', what: '收回来的追偿款' } },
  { role: 'RECOVERY_INCOME', label: '追偿冲减', hint: '追回的款冲减哪个损益或成本科目', categories: ['PROFIT_LOSS', 'COST'], usedBy: ['RECOVERY'] },
];
const specOf = (role: string) => postingRoles.find((item) => item.role === role);
export const postingRoleLabel = (role: string): string => specOf(role)?.label ?? role;
/** 选了这几种凭证，用得到哪几个用途；碰上那一样才用到的也在里面。 */
export const rolesFor = (kinds: readonly VoucherKind[]): PostingRoleSpec[] => postingRoles.filter(({ usedBy, onlyFor }) => usedBy.some((kind) => kinds.includes(kind)) || (!!onlyFor && kinds.includes(onlyFor.kind)));
/** 一定用得到的：不选，那种凭证就出不来。 */
const mustPick = ({ usedBy, unset }: PostingRoleSpec, kinds: readonly VoucherKind[]): boolean => !unset && usedBy.some((kind) => kinds.includes(kind));

// ── 科目 ──

type AccountOption = { value: string; label: string };
const accountChoices = (rows: readonly LedgerAccountRow[], accepts: (row: LedgerAccountRow) => boolean): AccountOption[] =>
  rows.filter((row) => row.active && row.childCount === 0 && accepts(row)).map((row) => ({ value: row.code, label: `${row.code} ${row.fullName}` }));
/** 一个用途可选的科目：在用、末级、类别合用途。 */
export const postingAccountChoices = (rows: readonly LedgerAccountRow[], role: PostingRole): AccountOption[] => accountChoices(rows, ({ category }) => specOf(role)?.categories.includes(category) ?? false);
/** 按费用项目记的成本科目：与费用代码的成本一头同一个口径。 */
export const feeItemCostChoices = (rows: readonly LedgerAccountRow[]): AccountOption[] => accountChoices(rows, (row) => row.category !== 'EQUITY' && !(row.category === 'PROFIT_LOSS' && row.direction === 'CREDIT'));
/** 选着的科目怎么用不了了；还能用的没有。 */
export function accountTrouble(rows: readonly LedgerAccountRow[], code: string): string | undefined {
  const row = rows.find((each) => each.code === code);
  if (!row) return '册上没有';
  return !row.active ? '停用了' : row.childCount ? '下面有了明细' : undefined;
}
export function accountText(rows: readonly LedgerAccountRow[], code: string): string {
  const row = rows.find((each) => each.code === code);
  return row ? `${code} ${row.fullName}` : code;
}

// ── 一家公司 ──

export interface BadAccount {
  what: string;
  account: string;
  why: string;
}
/** 一个用途没有科目可记本位币；`only` 在场时，别的币选过了，只缺本位币的。 */
export interface Lack {
  role: PostingRole;
  only?: string;
}
export interface Company {
  id: string;
  name: string;
  /** 缺席即还没设。 */
  book?: LedgerBookRecord;
  /** 要出的凭证用得到、却没选科目的用途。 */
  missing: Lack[];
  /** 选着却用不了的科目。会计科目没读到时是空的。 */
  bad: BadAccount[];
}
const scopeText = ({ currency, fundsSource }: Pick<PostingAccount, 'currency' | 'fundsSource'>) => [fundsSource, currency].filter(Boolean).join('、');
export const postingWhat = (posting: PostingAccount): string => [postingRoleLabel(posting.role), scopeText(posting)].filter(Boolean).join('，');

type Picked = Pick<LedgerBookDocument, 'kinds' | 'postings' | 'bookCurrency'>;
const kindsOf = ({ kinds }: Pick<LedgerBookDocument, 'kinds'>) => kinds.map(({ kind }) => kind);
const rowsFor = ({ postings }: Picked, role: PostingRole) => postings.filter((posting) => posting.role === role && posting.account);
/** 一定用得到、本位币的业务来了却没有科目可记的用途。 */
export const missingRoles = (book: Picked): Lack[] =>
  postingRoles.flatMap((spec) => {
    const rows = rowsFor(book, spec.role);
    if (!mustPick(spec, kindsOf(book)) || rows.some(({ currency }) => !currency || currency === book.bookCurrency)) return [];
    return [rows.length ? { role: spec.role, only: book.bookCurrency } : { role: spec.role }];
  });
export const lackText = (lacks: readonly Lack[]): string => {
  const whole = lacks.filter(({ only }) => !only).map(({ role }) => postingRoleLabel(role));
  const partly = lacks.filter(({ only }) => only).map(({ role, only }) => `${postingRoleLabel(role)}没选 ${only} 的科目`);
  return [whole.length ? `没选${whole.join('、')}的科目` : '', ...partly].filter(Boolean).join('；');
};
/** 不算缺、但碰上了会没处记的几样：只给点名的账户或币种选了的，和碰上那一样才用到、还没选的。 */
export function gapNotes(book: Picked): string[] {
  const lacks = missingRoles(book).map(({ role }) => role);
  const specs = rolesFor(kindsOf(book)).filter(({ role, unset }) => !unset && !lacks.includes(role));
  const narrow = specs.filter(({ role }) => { const rows = rowsFor(book, role); return rows.length > 0 && rows.every(({ currency, fundsSource }) => currency || fundsSource); });
  const idle = specs.filter(({ role }) => !rowsFor(book, role).length);
  return [
    ...(narrow.length ? [`${narrow.map(({ label }) => label).join('、')}只给点名的账户或币种选了，别的来了没处记`] : []),
    ...(idle.length ? [`没选${idle.map(({ label }) => label).join('、')}，收付款里有${idle.map(({ onlyFor }) => onlyFor?.what).join('、')}时才用得到`] : []),
  ];
}

export function companiesOf(companies: readonly { id: string; name: string }[], books: readonly LedgerBookRecord[], accounts: readonly LedgerAccountRow[] | null, feeItemName: (item: string) => string = (item) => item): Company[] {
  return companies.map(({ id, name }) => {
    const book = books.find(({ legalEntity }) => legalEntity === id);
    if (!book) return { id, name, missing: [], bad: [] };
    const held = [...book.postings.map((posting) => ({ what: postingWhat(posting), account: posting.account })), ...book.feeItemCosts.map(({ feeItem, account }) => ({ what: `${feeItemName(feeItem)}的成本`, account }))];
    const bad = accounts ? held.flatMap((each) => { const why = accountTrouble(accounts, each.account); return why ? [{ ...each, why }] : []; }) : [];
    return { id, name, book, missing: missingRoles(book), bad };
  });
}
export const toFix = ({ missing, bad }: Pick<Company, 'missing' | 'bad'>): boolean => missing.length + bad.length > 0;
export function fixText({ missing, bad }: Pick<Company, 'missing' | 'bad'>): string {
  const codes = [...new Map(bad.map(({ account, why }) => [account, `科目 ${account} ${why}`])).values()];
  return [lackText(missing), ...codes].filter(Boolean).join('；');
}
export function shownCompanies(rows: readonly Company[], { task, set }: BookPlace, search: string): Company[] {
  const words = search.trim().toLowerCase();
  return rows.filter((row) => (!task || toFix(row)) && (!set || !!row.book === (set === 'yes')) && (!words || [row.id, row.name].some((text) => text.toLowerCase().includes(words))));
}

// ── 怎么说 ──

export const monthName = (period: string): string => `${period.slice(0, 4)} 年 ${Number(period.slice(5, 7))} 月`;
/** 出哪几种凭证：同一个月起的写在一起。 */
export function kindsText(kinds: LedgerBookDocument['kinds']): string {
  const months = new Map<string, string[]>();
  for (const { kind } of voucherKinds) {
    const from = kinds.find((each) => each.kind === kind)?.from;
    if (from) months.set(from, [...(months.get(from) ?? []), voucherKindLabel(kind)]);
  }
  return [...months].map(([from, labels]) => `${labels.join('、')}从 ${monthName(from)}起`).join('；');
}
export const fileLabels: Readonly<Record<LayoutFile, string>> = { XLSX: 'Excel', CSV: 'CSV', TXT: 'TXT' };
