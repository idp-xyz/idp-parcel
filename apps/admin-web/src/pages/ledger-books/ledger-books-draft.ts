// 账套设置页各张表单的草稿、逐格的问题与交出去的那一份（纯逻辑，node:test 直接跑）。规则与服务端登记同一套
// （settlementaccounting/domain 的 voucher_book.go、voucher_layout.go），页面先判，省得交上去才被拒；服务端照样再判。
//
// 账套整份登：一张表单只改其中几格，其余照打开那一刻的那一版原样带上。

import { layoutFieldLabels, requiredLayoutFields, type LayoutColumn, type LayoutField, type VoucherLayout } from '../../vocabulary/voucher-layouts';
import type { LedgerAccountRow } from '../settlement/ledger-accounts';
import { rowsOfRegister, type SettlementParameterRow } from '../settlement/parameters';
import type { LedgerBookDocument, LedgerBookRecord, PostingAccount, PostingRole, VoucherKind } from '../settlement/voucher-api';
import { accountTrouble, postingRoles, voucherKinds } from './ledger-books-words';

/** 册上那一版里交得回去的各格。 */
export const documentOf = ({ legalEntity: _entity, revision: _revision, registeredAt: _at, ...document }: LedgerBookRecord): LedgerBookDocument => document;

// ── 记账口径 ──

export interface BasicsDraft {
  bookCurrency: string;
  timezone: string;
  voucherWord: string;
  externalSystem: string;
}
export const basicsDraft = (book?: LedgerBookDocument): BasicsDraft => ({ bookCurrency: book?.bookCurrency ?? '', timezone: book?.timezone ?? '', voucherWord: book?.voucherWord ?? '', externalSystem: book?.externalSystem ?? '' });
export function basicsIssues({ bookCurrency, timezone, voucherWord, externalSystem }: BasicsDraft, rates: LedgerBookDocument['rates'] = []): Partial<Record<keyof BasicsDraft, string>> {
  const word = voucherWord.trim();
  const system = externalSystem.trim();
  return {
    ...(!bookCurrency ? { bookCurrency: '选一种币' } : rates.some(({ currency }) => currency === bookCurrency) ? { bookCurrency: `外币汇率里还有 ${bookCurrency}，先去掉它` } : {}),
    ...(timezone ? {} : { timezone: '选一个时区' }),
    ...(!word ? { voucherWord: '写上凭证字' } : [...word].length > 4 ? { voucherWord: '最多四个字' } : /[,\t\r\n"]/.test(word) ? { voucherWord: '不能带逗号、引号' } : {}),
    ...(system && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(system) ? { externalSystem: '只能用字母、数字、点、横线和下划线，照往来单位外部编码上写的' } : {}),
  };
}
export const basicsChange = ({ bookCurrency, timezone, voucherWord, externalSystem }: BasicsDraft) => ({ bookCurrency, timezone, voucherWord: voucherWord.trim(), externalSystem: externalSystem.trim() || undefined });

// ── 出哪几种凭证 ──

/** 选了的各从哪个月起；没选的不在里面。 */
export type KindsDraft = Partial<Record<VoucherKind, string>>;
export const kindsDraft = (book?: LedgerBookDocument): KindsDraft => Object.fromEntries((book?.kinds ?? []).map(({ kind, from }) => [kind, from]));
export const chosenKinds = (draft: KindsDraft): VoucherKind[] => voucherKinds.flatMap(({ kind }) => (draft[kind] === undefined ? [] : [kind]));
/** 勾上一种：起始月先照别的几种填，多半是同一个月一起接过来的。 */
export function toggledKind(draft: KindsDraft, kind: VoucherKind): KindsDraft {
  if (draft[kind] === undefined) return { ...draft, [kind]: chosenKinds(draft).map((each) => draft[each]).find(Boolean) ?? '' };
  const { [kind]: _dropped, ...rest } = draft;
  return rest;
}
export const monthIssue = (month: string): string | undefined => (/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(month) ? undefined : '选从哪个月起');
export const kindsWrong = (draft: KindsDraft): boolean => !chosenKinds(draft).length || chosenKinds(draft).some((kind) => monthIssue(draft[kind] ?? ''));
export const kindsChange = (draft: KindsDraft): Pick<LedgerBookDocument, 'kinds'> => ({ kinds: chosenKinds(draft).map((kind) => ({ kind, from: draft[kind] ?? '' })) });

// ── 科目 ──

/** 某种币、某个账户另记一个科目。 */
export interface ExtraDraft {
  currency: string;
  fundsSource: string;
  account: string;
}
export interface CostDraft {
  feeItem: string;
  account: string;
}
export interface AccountsDraft {
  /** 各用途平时记的那一个；没选的空着。 */
  base: Partial<Record<PostingRole, string>>;
  extras: Partial<Record<PostingRole, ExtraDraft[]>>;
  costs: CostDraft[];
  /** 原来单设着、那个科目用不了了的预收预付：空着的意思是记进应收应付，要人自己说了才算。 */
  asks: PostingRole[];
}
/** 选着却用不了了的先空出来，等人改选；没点名账户与币种的那一行就是平时记的。 */
export function accountsDraft(book: LedgerBookDocument | undefined, accounts: readonly LedgerAccountRow[]): AccountsDraft {
  const usable = (account: string) => (accountTrouble(accounts, account) ? '' : account);
  const draft: AccountsDraft = { base: {}, extras: {}, costs: (book?.feeItemCosts ?? []).map(({ feeItem, account }) => ({ feeItem, account: usable(account) })), asks: [] };
  for (const { role, currency = '', fundsSource = '', account } of book?.postings ?? []) {
    if (currency || fundsSource) (draft.extras[role] ??= []).push({ currency, fundsSource, account: usable(account) });
    else {
      draft.base[role] = usable(account);
      if (!usable(account) && postingRoles.some((spec) => spec.role === role && spec.unset)) draft.asks.push(role);
    }
  }
  return draft;
}
const extraKey = ({ currency, fundsSource }: ExtraDraft) => `${currency}|${fundsSource.trim()}`;
export function extraIssue(row: ExtraDraft, all: readonly ExtraDraft[]): string | undefined {
  if (!row.currency && !row.fundsSource.trim()) return '写清是哪种币、哪个账户的';
  if (!row.account) return '选一个科目';
  return all.filter((each) => extraKey(each) === extraKey(row)).length > 1 ? '这一种写了两行' : undefined;
}
export function costIssue(row: CostDraft, all: readonly CostDraft[]): string | undefined {
  if (!row.feeItem) return '选一项费用';
  if (!row.account) return '选一个科目';
  return all.filter(({ feeItem }) => feeItem === row.feeItem).length > 1 ? '这一项写了两行' : undefined;
}
export const accountsWrong = ({ extras, costs, asks }: AccountsDraft): boolean => asks.length > 0 || Object.values(extras).some((rows) => rows.some((row) => extraIssue(row, rows))) || costs.some((row) => costIssue(row, costs));
export const accountsChange = ({ base, extras, costs }: Omit<AccountsDraft, 'asks'>): Pick<LedgerBookDocument, 'postings' | 'feeItemCosts'> => ({
  postings: postingRoles.flatMap(({ role }): PostingAccount[] => [
    ...(base[role] ? [{ role, account: base[role] }] : []),
    ...(extras[role] ?? []).map(({ currency, fundsSource, account }) => ({ role, ...(currency ? { currency } : {}), ...(fundsSource.trim() ? { fundsSource: fundsSource.trim() } : {}), account })),
  ]),
  feeItemCosts: costs.map((row) => ({ ...row })),
});

// ── 外币汇率 ──

export interface RateDraft {
  currency: string;
  series: string;
}
export function rateIssue(row: RateDraft, all: readonly RateDraft[], bookCurrency: string): string | undefined {
  if (!row.currency) return '选一种外币';
  if (row.currency === bookCurrency) return '本位币不用折算，去掉这一行';
  if (!row.series) return '选一条汇率';
  return all.filter(({ currency }) => currency === row.currency).length > 1 ? '这种外币写了两行' : undefined;
}
/** 经营核算已登的折算里折到本位币的那几种，表单上还没有的才带。两处用同一条汇率，毛利与账上的数才对得起来。 */
export function ratesFromOperating(rows: readonly SettlementParameterRow[], { bookCurrency, rates }: Pick<LedgerBookDocument, 'bookCurrency' | 'rates'>): RateDraft[] {
  if (!bookCurrency) return [];
  return rowsOfRegister([...rows], 'operating-conversion')
    .filter(({ fields }) => fields.reporting_currency === bookCurrency)
    .map(({ fields }) => ({ currency: fields.from_currency ?? '', series: fields.series_id ?? '' }))
    .filter((row) => row.currency && row.series && !rates.some(({ currency }) => currency === row.currency));
}

// ── 导入文件的版式 ──

const copied = (layout: VoucherLayout): VoucherLayout => ({ ...layout, columns: layout.columns.map((column) => ({ ...column })), ...(layout.currencyWords ? { currencyWords: layout.currencyWords.map((row) => ({ ...row })) } : {}) });
/** 照一套抄一份；名称撞了已有的就在后面接数字——下载时靠名称分。 */
export function layoutFrom(source: VoucherLayout, held: readonly VoucherLayout[]): VoucherLayout {
  const taken = new Set(held.map(({ name }) => name.trim()));
  let name = source.name;
  for (let count = 2; taken.has(name); count += 1) name = `${source.name} ${count}`;
  return { ...copied(source), name };
}
export interface LayoutIssues {
  name?: string;
  sheet?: string;
  encoding?: string;
  separator?: string;
  /** 整张表的问题：缺哪几列、太多了。 */
  columns?: string;
  /** 没写表头的几列。 */
  headers: ReadonlySet<number>;
  words: Readonly<Record<number, string>>;
}
export function layoutIssues(layout: VoucherLayout, others: readonly string[]): LayoutIssues {
  const name = layout.name.trim();
  const text = layout.file !== 'XLSX';
  const fields = new Set<LayoutField>(layout.columns.map(({ field }) => field));
  const lacks = requiredLayoutFields.filter((field) => !fields.has(field)).map((field) => `「${layoutFieldLabels[field]}」`);
  const words = layout.currencyWords ?? [];
  const wordIssue = ({ currency, word }: { currency: string; word: string }) => (!currency ? '选一种币' : !word.trim() ? '写上它在财务系统里的叫法' : words.filter((each) => each.currency === currency).length > 1 ? '这种币写了两行' : '');
  return {
    ...(!name ? { name: '起个名字，下载凭证时照它选' } : [...name].length > 40 ? { name: '最多 40 个字' } : others.some((other) => other.trim() === name) ? { name: '已经有一套叫这个，下载时分不出' } : {}),
    ...(!text && (/[[\]:*?/\\]/.test(layout.sheet ?? '') || [...(layout.sheet ?? '')].length > 31) ? { sheet: '最多 31 个字，不能带 [ ] : * ? / \\' } : {}),
    ...(text && !layout.encoding ? { encoding: '选一种' } : {}),
    ...(layout.file === 'TXT' && !layout.separator ? { separator: '选一种' } : {}),
    ...(!layout.columns.length ? { columns: '还没有列' } : lacks.length ? { columns: `还缺${lacks.join('、')}${lacks.length > 1 ? '这几列' : '这一列'}，少了它凭证导不进去` } : layout.columns.length > 100 ? { columns: '最多 100 列' } : {}),
    headers: new Set(text && layout.headerless ? [] : layout.columns.flatMap(({ header }, index) => (header.trim() ? [] : [index]))),
    words: Object.fromEntries(words.flatMap((row, index) => (wordIssue(row) ? [[index, wordIssue(row)]] : []))),
  };
}
export const layoutWrong = ({ headers, words, ...rest }: LayoutIssues): boolean => headers.size > 0 || Object.keys(words).length > 0 || Object.keys(rest).length > 0;
/** 交出去的一套：按文件种类用不上的格不带。 */
export function layoutDocument(layout: VoucherLayout): VoucherLayout {
  const text = layout.file !== 'XLSX';
  return {
    name: layout.name.trim(),
    file: layout.file,
    ...(text ? { encoding: layout.encoding } : { sheet: layout.sheet?.trim() }),
    ...(layout.file === 'TXT' ? { separator: layout.separator } : {}),
    ...(text && layout.preamble ? { preamble: layout.preamble } : {}),
    ...(text && layout.headerless ? { headerless: true } : {}),
    dateFormat: layout.dateFormat,
    ...(layout.entryFromZero ? { entryFromZero: true } : {}),
    ...(layout.currencyWords?.length ? { currencyWords: layout.currencyWords.map(({ currency, word }) => ({ currency, word: word.trim() })) } : {}),
    columns: layout.columns.map(({ header, field, constant }) => ({ header: header.trim(), field, ...(field === 'CONSTANT' && constant ? { constant } : {}) })),
  };
}
/** 改好的一套放回去：新加的排在最后，说了默认用它的排到头一个。 */
export function layoutsWith(held: readonly VoucherLayout[], at: number | null, layout: VoucherLayout, preferred: boolean): VoucherLayout[] {
  const next = at === null ? [...held, layout] : held.map((each, index) => (index === at ? layout : each));
  return preferred ? [layout, ...next.filter((each) => each !== layout)] : next;
}

// ── 列 ──

/** 把一列挪到另一列的位置上。 */
export function movedColumns(columns: readonly LayoutColumn[], from: number, to: number): LayoutColumn[] {
  const next = [...columns];
  if (from === to || !next[from] || to < 0 || to >= next.length) return next;
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
/** 财务系统的模板上常见的表头，放凭证上的哪一格。排在前面的先认；括号里写的已经并进来。 */
const headerWords: readonly (readonly [RegExp, LayoutField])[] = [
  [/^(凭证|制单|记账|单据)?日期$/, 'VOUCHER_DATE'],
  [/^(会计)?年度?$/, 'FISCAL_YEAR'],
  [/^(会计)?(期间|月份)$/, 'FISCAL_PERIOD'],
  [/^凭证(类别|类型)?字$|^凭证(类别|类型)$/, 'VOUCHER_WORD'],
  [/^凭证(号|编号|号数)$/, 'VOUCHER_NUMBER'],
  [/^(分录|行)(号|序号)$/, 'ENTRY_NUMBER'],
  [/^附(件|单据)(张)?数$/, 'ATTACHMENTS'],
  [/^(凭证)?摘要$/, 'SUMMARY'],
  [/^(会计)?科目(编码|代码|编号)$/, 'ACCOUNT_CODE'],
  [/^(会计)?科目(名称)?$/, 'ACCOUNT_NAME'],
  [/^原币借方(金额)?$|^借方(金额)?原币(金额)?$/, 'ORIGINAL_DEBIT'],
  [/^原币贷方(金额)?$|^贷方(金额)?原币(金额)?$/, 'ORIGINAL_CREDIT'],
  [/^(本币|本位币)?借方(金额)?$|^借方(金额)?(本币|本位币)(金额)?$/, 'DEBIT'],
  [/^(本币|本位币)?贷方(金额)?$|^贷方(金额)?(本币|本位币)(金额)?$/, 'CREDIT'],
  [/^币(种|别)$/, 'CURRENCY'],
  [/^汇率$/, 'RATE'],
  [/^原币(金额)?$|^金额原币$/, 'ORIGINAL_AMOUNT'],
  [/^客户(编码|代码|编号)$/, 'CUSTOMER_CODE'],
  [/^客户(名称)?$/, 'CUSTOMER_NAME'],
  [/^供应商(编码|代码|编号)$/, 'SUPPLIER_CODE'],
  [/^供应商(名称)?$/, 'SUPPLIER_NAME'],
  [/^往来单位(编码|代码|编号)$/, 'COUNTERPARTY_CODE'],
  [/^往来单位(名称)?$/, 'COUNTERPARTY_NAME'],
  [/^核算项目$/, 'AUXILIARY_ITEM'],
];
/** 括号里只说怎么填的几种写法，不影响这一列放什么；别的写法都可能换了意思（原币、编码、某一种币），不能略过。 */
const fillingNote = /^(必填|必录|必输|选填|非必填|可空|可不填|不能为空|辅助核算|元|单位[:：]?元|[yYmMdD0-9/.-]+)$/;
const guessField = (header: string): LayoutField => {
  const plain = header.replace(/[\s*＊]/g, '').replace(/[（(]([^（()）]*)[）)]/g, (_, inner: string) => (fillingNote.test(inner) ? '' : inner));
  return headerWords.find(([word]) => word.test(plain))?.[1] ?? 'BLANK';
};
const saysBook = (header: string) => /本币|本位币/.test(header);
/** 从表格里复制来的表头那一行：横着一行按制表符分，竖着一列按行分，也认逗号。认不出放什么的先留空。 */
export function columnsFrom(pasted: string): LayoutColumn[] {
  const text = pasted.replace(/\r/g, '').replace(/^\n+|\n+$/g, '');
  const cells = text.includes('\t') ? (text.split('\n')[0] ?? '').split('\t') : text.includes('\n') ? text.split('\n') : text.split(/[,，、;；]/);
  while (cells.length && !cells[cells.length - 1]?.trim()) cells.pop();
  const columns = cells.map((cell): LayoutColumn => ({ header: cell.trim(), field: guessField(cell) }));
  // 借方、贷方各有两列的，多半一列是原币：没写明是本位币的那一列说不准，不替人认。
  return columns.map((column) => ((column.field === 'DEBIT' || column.field === 'CREDIT') && !saysBook(column.header) && columns.filter(({ field }) => field === column.field).length > 1 ? { ...column, field: 'BLANK' } : column));
}

const dateSamples: Readonly<Record<VoucherLayout['dateFormat'], string>> = { 'YYYY-MM-DD': '2026-12-05', 'YYYY/M/D': '2026/12/5', YYYYMMDD: '20261205' };
/** 这一列在文件里大致是什么样：对着财务系统的模板一格格核时看它。 */
export function columnSample({ field, constant }: LayoutColumn, layout: Pick<VoucherLayout, 'dateFormat' | 'entryFromZero' | 'currencyWords'>, { voucherWord, bookCurrency }: Pick<LedgerBookDocument, 'voucherWord' | 'bookCurrency'>): string {
  const first = layout.entryFromZero ? '0、1、2' : '1、2、3';
  const samples: Readonly<Record<LayoutField, string>> = {
    VOUCHER_DATE: dateSamples[layout.dateFormat],
    FISCAL_YEAR: '2026',
    FISCAL_PERIOD: '12',
    VOUCHER_WORD: voucherWord,
    VOUCHER_NUMBER: '15',
    ENTRY_NUMBER: first,
    ATTACHMENTS: '0',
    SUMMARY: '哪个月、什么业务、哪一方',
    ACCOUNT_CODE: '112201',
    ACCOUNT_NAME: '应收账款',
    DEBIT: '100.00，记在贷方的写 0.00',
    CREDIT: '100.00，记在借方的写 0.00',
    CURRENCY: layout.currencyWords?.find(({ currency }) => currency === bookCurrency)?.word || bookCurrency,
    RATE: '7.1，本位币的写 1',
    ORIGINAL_AMOUNT: '14.08',
    ORIGINAL_DEBIT: '14.08，记在贷方的写 0.00',
    ORIGINAL_CREDIT: '14.08，记在借方的写 0.00',
    FOREIGN_AMOUNT: '14.08，本位币的写 0',
    FOREIGN_RATE: '7.1，本位币的写 0',
    CUSTOMER_CODE: '客户的编码，别的分录空着',
    CUSTOMER_NAME: '客户的名称，别的分录空着',
    SUPPLIER_CODE: '供应商的编码，别的分录空着',
    SUPPLIER_NAME: '供应商的名称，别的分录空着',
    COUNTERPARTY_CODE: '往来单位的编码',
    COUNTERPARTY_NAME: '往来单位的名称',
    AUXILIARY_ITEM: '客户---编码---名称',
    CONSTANT: constant ?? '',
    BLANK: '',
  };
  return samples[field];
}

// ── 第一次设 ──

/** 照另一家抄的：科目用不了的、按银行户分的不抄——各家的银行户不是同一个。 */
export interface CopiedBook {
  basics: BasicsDraft;
  kinds: KindsDraft;
  accounts: AccountsDraft;
  rates: LedgerBookDocument['rates'];
  layouts: VoucherLayout[];
  /** 没抄过来的几处。 */
  left: number;
}
/** 会计科目没读到（`accounts` 是 null）时一个科目都不抄：还能不能用不知道。 */
export function copiedBook(book: LedgerBookDocument, accounts: readonly LedgerAccountRow[] | null): CopiedBook {
  const usable = (account: string) => !!accounts && !accountTrouble(accounts, account);
  const postings = book.postings.filter(({ account, fundsSource }) => !fundsSource && usable(account));
  const feeItemCosts = book.feeItemCosts.filter(({ account }) => usable(account));
  return {
    basics: basicsDraft(book),
    kinds: kindsDraft(book),
    accounts: accountsDraft({ ...book, postings, feeItemCosts }, accounts ?? []),
    rates: book.rates.map((row) => ({ ...row })),
    layouts: book.layouts.map(copied),
    left: book.postings.length - postings.length + book.feeItemCosts.length - feeItemCosts.length,
  };
}
