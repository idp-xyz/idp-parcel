// 「账务 → 账套设置」的纯函数。账套是一家公司主体在租户财务系统里的那一套账：用哪种币记账、哪几种业务由本产品出凭证、往来与银行
// 各记哪个科目、外币用哪条汇率、导出文件排成什么样。规则与服务端登记同一套（settlementaccounting/domain/voucher_book.go、
// voucher_layout.go），页面先判，省得交上去才被拒；服务端照样再判。各格都是租户取值，新开的一份全空着，不替人选。

import type { ApiResult } from '../catalogue-api';
import type { RegistrationResponseBody } from '../../components/registration';
import type { LedgerAccountCategory } from '../../vocabulary/ledger-account-templates';
import { layoutFieldLabels, requiredLayoutFields, type LayoutColumn, type LayoutField, type VoucherLayout } from '../../vocabulary/voucher-layouts';
import { ledgerAnswerText, type LedgerAccountRow } from './ledger-accounts';
import { rowsOfRegister, type SettlementParameterRow } from './parameters';
import type { LedgerBookDocument, PostingRole, VoucherKind } from './voucher-api';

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

interface PostingRoleSpec {
  role: PostingRole;
  label: string;
  hint: string;
  /** 没选科目时记到哪里。没有这一格的用途不选就出不了凭证。 */
  unset?: string;
  categories: readonly LedgerAccountCategory[];
  /** 出哪几种凭证会用到它。 */
  usedBy: readonly VoucherKind[];
  /** 不选也编得出凭证。 */
  optional?: true;
}

export const postingRoles: readonly PostingRoleSpec[] = [
  { role: 'RECEIVABLE', label: '应收账款', hint: '客户欠本公司的款。', categories: ['ASSET', 'COMMON'], usedBy: ['RECEIVABLE', 'COMPENSATION', 'FUNDS'] },
  { role: 'PAYABLE', label: '应付账款', hint: '本公司欠供应商的款。', categories: ['LIABILITY', 'COMMON'], usedBy: ['PAYABLE', 'FUNDS'] },
  {
    role: 'ADVANCE_RECEIPT',
    label: '预收账款',
    hint: '已收到、还没核销的款。',
    unset: '不单设，记在应收账款',
    categories: ['ASSET', 'LIABILITY', 'COMMON'],
    usedBy: ['FUNDS'],
    optional: true,
  },
  {
    role: 'ADVANCE_PAYMENT',
    label: '预付账款',
    hint: '已付出、还没核销的款。',
    unset: '不单设，记在应付账款',
    categories: ['ASSET', 'LIABILITY', 'COMMON'],
    usedBy: ['FUNDS'],
    optional: true,
  },
  { role: 'BANK', label: '银行存款', hint: '几个银行户各记一个明细时，按资金来源加行。', categories: ['ASSET', 'COMMON'], usedBy: ['FUNDS'] },
  { role: 'COMPENSATION_EXPENSE', label: '赔付支出', hint: '赔给客户的款记哪个损益或成本科目。', categories: ['PROFIT_LOSS', 'COST'], usedBy: ['COMPENSATION'] },
  { role: 'COMPENSATION_PAYABLE', label: '应付客户赔款', hint: '另行付款的赔款，付出之前记在这里。', categories: ['LIABILITY', 'COMMON'], usedBy: ['COMPENSATION'] },
  { role: 'RECOVERY_RECEIVABLE', label: '应收追偿款', hint: '责任方已认可、还没收到的款。', categories: ['ASSET', 'COMMON'], usedBy: ['RECOVERY'] },
  { role: 'RECOVERY_INCOME', label: '追偿冲减', hint: '追回的款冲减哪个损益或成本科目。', categories: ['PROFIT_LOSS', 'COST'], usedBy: ['RECOVERY'] },
];

export function postingRoleLabel(role: string): string {
  return postingRoles.find((item) => item.role === role)?.label ?? role;
}

type AccountOption = { value: string; label: string };

function accountChoices(rows: readonly LedgerAccountRow[], accepts: (row: LedgerAccountRow) => boolean): AccountOption[] {
  return rows.filter((row) => row.active && row.childCount === 0 && accepts(row)).map((row) => ({ value: row.code, label: `${row.code} ${row.fullName}` }));
}

/** 一个用途可选的科目：在用、末级、类别合用途。 */
export function postingAccountChoices(rows: readonly LedgerAccountRow[], role: PostingRole): AccountOption[] {
  const categories = postingRoles.find((item) => item.role === role)?.categories ?? [];
  return accountChoices(rows, (row) => categories.includes(row.category));
}

/** 按费用项目记的成本科目：与费用代码的成本一头同一个口径。 */
export function feeItemCostChoices(rows: readonly LedgerAccountRow[]): AccountOption[] {
  return accountChoices(rows, (row) => row.category !== 'EQUITY' && !(row.category === 'PROFIT_LOSS' && row.direction === 'CREDIT'));
}

export interface PostingDraft {
  role: PostingRole;
  currency: string;
  fundsSource: string;
  account: string;
}

export interface LedgerBookDraft {
  bookCurrency: string;
  timezone: string;
  voucherWord: string;
  externalSystem: string;
  /** 选了的种类各从哪个月起；没选的不在里面。 */
  kinds: Partial<Record<VoucherKind, string>>;
  postings: PostingDraft[];
  feeItemCosts: { feeItem: string; account: string }[];
  rates: { currency: string; series: string }[];
  /** 头一套是默认的。 */
  layouts: VoucherLayout[];
}

/** 每个用途至少摆一行；登过的照登的摆，按用途的次序。 */
function postingDrafts(book: LedgerBookDocument | null): PostingDraft[] {
  return postingRoles.flatMap(({ role }) => {
    const existing = (book?.postings ?? []).filter((posting) => posting.role === role);
    if (existing.length === 0) return [{ role, currency: '', fundsSource: '', account: '' }];
    return existing.map((posting) => ({ role, currency: posting.currency ?? '', fundsSource: posting.fundsSource ?? '', account: posting.account }));
  });
}

const copiedLayout = (layout: VoucherLayout): VoucherLayout => ({ ...layout, columns: layout.columns.map((column) => ({ ...column })) });

/** 加一套版式：照参考版式抄一份，名称撞了已有的就在后面接数字——下载时靠名称分。 */
export function addedLayout(layouts: readonly VoucherLayout[], template: VoucherLayout): VoucherLayout[] {
  const taken = new Set(layouts.map((layout) => layout.name.trim()));
  let name = template.name;
  for (let count = 2; taken.has(name); count += 1) name = `${template.name} ${count}`;
  return [...layouts, { ...copiedLayout(template), name }];
}

export function ledgerBookDraft(book: LedgerBookDocument | null): LedgerBookDraft {
  return {
    bookCurrency: book?.bookCurrency ?? '',
    timezone: book?.timezone ?? '',
    voucherWord: book?.voucherWord ?? '',
    externalSystem: book?.externalSystem ?? '',
    kinds: Object.fromEntries((book?.kinds ?? []).map((item) => [item.kind, item.from])),
    postings: postingDrafts(book),
    feeItemCosts: (book?.feeItemCosts ?? []).map((row) => ({ ...row })),
    rates: (book?.rates ?? []).map((row) => ({ ...row })),
    layouts: (book?.layouts ?? []).map(copiedLayout),
  };
}

/** 交给登记口的那一份：没选科目的用途行不交，按文件种类用不上的版式格也不交。 */
export function ledgerBookDocument(draft: LedgerBookDraft): LedgerBookDocument {
  const system = draft.externalSystem.trim();
  return {
    bookCurrency: draft.bookCurrency,
    timezone: draft.timezone,
    kinds: voucherKinds.flatMap(({ kind }) => (draft.kinds[kind] === undefined ? [] : [{ kind, from: draft.kinds[kind] ?? '' }])),
    voucherWord: draft.voucherWord.trim(),
    ...(system ? { externalSystem: system } : {}),
    postings: draft.postings
      .filter((row) => row.account !== '')
      .map((row) => ({
        role: row.role,
        ...(row.currency ? { currency: row.currency } : {}),
        ...(row.fundsSource.trim() ? { fundsSource: row.fundsSource.trim() } : {}),
        account: row.account,
      })),
    feeItemCosts: draft.feeItemCosts.map((row) => ({ ...row })),
    rates: draft.rates.map((row) => ({ ...row })),
    layouts: draft.layouts.map(layoutDocument),
  };
}

function layoutDocument(layout: VoucherLayout): VoucherLayout {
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
    ...(layout.currencyWords?.length ? { currencyWords: layout.currencyWords.map((row) => ({ currency: row.currency, word: row.word.trim() })) } : {}),
    columns: layout.columns.map((column) => ({
      header: column.header.trim(),
      field: column.field,
      ...(column.field === 'CONSTANT' && column.constant ? { constant: column.constant } : {}),
    })),
  };
}

export type LedgerBookSection = 'basics' | 'kinds' | 'postings' | 'costs' | 'rates' | 'layouts';

const monthShape = /^\d{4}-(0[1-9]|1[0-2])$/;
const systemShape = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

/** 登不上的问题，按段归，表单摆在那一段下面。 */
export function ledgerBookProblems(draft: LedgerBookDraft): Record<LedgerBookSection, string[]> {
  const problems: Record<LedgerBookSection, string[]> = { basics: [], kinds: [], postings: [], costs: [], rates: [], layouts: [] };
  if (draft.bookCurrency === '') problems.basics.push('选记账本位币');
  if (draft.timezone === '') problems.basics.push('选账套的时区');
  const word = draft.voucherWord.trim();
  if (word === '' || [...word].length > 4 || /[,\t\r\n"]/.test(word)) problems.basics.push('写财务系统里的凭证字，一到四个字，如「记」');
  const system = draft.externalSystem.trim();
  if (system !== '' && !systemShape.test(system)) problems.basics.push('财务系统标识只能是字母、数字、点、横线和下划线，与往来单位外部编码上写的一致');

  const chosen = voucherKinds.filter(({ kind }) => draft.kinds[kind] !== undefined);
  if (chosen.length === 0) problems.kinds.push('至少选一种由本系统出的凭证');
  for (const { kind, label } of chosen) {
    if (!monthShape.test(draft.kinds[kind] ?? '')) problems.kinds.push(`${label}：选从哪个月起`);
  }

  const postingKeys = new Set<string>();
  for (const row of draft.postings) {
    if (row.account === '') {
      if (row.currency !== '' || row.fundsSource.trim() !== '') problems.postings.push(`${postingRoleLabel(row.role)}：有一行没选科目`);
      continue;
    }
    const key = [row.role, row.currency, row.fundsSource.trim()].join('|');
    if (postingKeys.has(key)) problems.postings.push(`${postingRoleLabel(row.role)}：同一币种、同一资金来源写了两行`);
    postingKeys.add(key);
  }

  const costItems = draft.feeItemCosts.map((row) => row.feeItem);
  if (draft.feeItemCosts.some((row) => row.feeItem === '' || row.account === '')) problems.costs.push('每行选一个费用项目和一个成本科目');
  if (new Set(costItems).size !== costItems.length) problems.costs.push('同一个费用项目写了两行');

  const rateCurrencies = draft.rates.map((row) => row.currency);
  if (draft.rates.some((row) => row.currency === '' || row.series === '')) problems.rates.push('每行选一种外币和一条汇率');
  if (new Set(rateCurrencies).size !== rateCurrencies.length) problems.rates.push('同一种外币写了两行');
  if (draft.bookCurrency !== '' && rateCurrencies.includes(draft.bookCurrency)) problems.rates.push('本位币不用折算，删掉这一行');

  if (draft.layouts.length === 0) problems.layouts.push('至少加一套参考版式，再照财务系统的导入模板改');
  if (draft.layouts.length > 10) problems.layouts.push('最多十套');
  for (const layout of draft.layouts) {
    const said = layoutProblems(layout);
    problems.layouts.push(...(draft.layouts.length > 1 ? said.map((problem) => `${layout.name.trim() || '没起名的一套'}：${problem}`) : said));
  }
  const names = draft.layouts.map((layout) => layout.name.trim()).filter((name) => name !== '');
  if (new Set(names).size !== names.length) problems.layouts.push('有两套版式同名，下载时分不出，改掉一个');
  return problems;
}

function layoutProblems(layout: VoucherLayout): string[] {
  const problems: string[] = [];
  if (layout.name.trim() === '' || [...layout.name.trim()].length > 40) problems.push('起个名字，最多 40 个字');
  if (layout.columns.length === 0) problems.push('还没有列');
  if (layout.file === 'XLSX' && (/[[\]:*?/\\]/.test(layout.sheet ?? '') || [...(layout.sheet ?? '')].length > 31)) {
    problems.push('工作表名最多 31 个字，不能带 [ ] : * ? / \\');
  }
  if (layout.file !== 'XLSX' && !layout.encoding) problems.push('选文件编码');
  if (layout.file === 'TXT' && !layout.separator) problems.push('选分隔符');
  if (layout.columns.length > 100) problems.push('最多 100 列');
  const headerless = layout.file !== 'XLSX' && layout.headerless === true;
  layout.columns.forEach((column, index) => {
    if (column.header.trim() === '' && !headerless) problems.push(`第 ${index + 1} 列没写表头`);
  });
  const fields = new Set<LayoutField>(layout.columns.map((column) => column.field));
  for (const field of requiredLayoutFields) if (!fields.has(field)) problems.push(`缺「${layoutFieldLabels[field]}」这一列`);
  const words = layout.currencyWords ?? [];
  if (words.some((row) => row.currency === '' || row.word.trim() === '')) problems.push('币种写法每行一种币、一个写法');
  if (new Set(words.map((row) => row.currency)).size !== words.length) problems.push('币种写法里有一种币写了两行');
  return problems;
}

export function hasLedgerBookProblems(problems: Record<LedgerBookSection, string[]>): boolean {
  return Object.values(problems).some((list) => list.length > 0);
}

/**
 * 登得上、但到生成时会挡住凭证的格：选了出这种凭证，它要用的科目却空着。不拦登记——财务可以先设一部分，生成时缺的那几条会逐条
 * 说出来。
 */
export function missingPostingRoles(draft: LedgerBookDraft): string[] {
  return postingRoles
    .filter(
      (spec) =>
        !spec.optional &&
        spec.usedBy.some((kind) => draft.kinds[kind] !== undefined) &&
        !draft.postings.some((row) => row.role === spec.role && row.account !== ''),
    )
    .map((spec) => spec.label);
}

/** 经营核算已登的折算里折到本位币的那几种，表单上还没有的才带。两处用同一条汇率，毛利与账上的数才对得起来。 */
export function ratesFromOperating(rows: readonly SettlementParameterRow[], draft: Pick<LedgerBookDraft, 'bookCurrency' | 'rates'>): LedgerBookDraft['rates'] {
  if (draft.bookCurrency === '') return [];
  return rowsOfRegister([...rows], 'operating-conversion')
    .filter((row) => row.fields.reporting_currency === draft.bookCurrency)
    .map((row) => ({ currency: row.fields.from_currency ?? '', series: row.fields.series_id ?? '' }))
    .filter((row) => row.currency !== '' && row.series !== '' && !draft.rates.some((existing) => existing.currency === row.currency));
}

/** 把一列挪到前一位或后一位；到头了不动。 */
export function movedColumns(columns: readonly LayoutColumn[], index: number, step: -1 | 1): LayoutColumn[] {
  const target = index + step;
  if (target < 0 || target >= columns.length) return [...columns];
  const next = [...columns];
  const [moved] = next.splice(index, 1);
  if (moved) next.splice(target, 0, moved);
  return next;
}

export function ledgerBookAnswerText(answer: ApiResult<RegistrationResponseBody>): { saved: boolean; text: string } {
  if (answer.kind === 'outcome' && answer.body.outcome === 'REGISTERED') return { saved: true, text: '账套设置已保存。' };
  if (answer.kind === 'outcome' && answer.body.outcome === 'ALREADY_REGISTERED') return { saved: true, text: '与现在的设置一样，没有变化。' };
  return { saved: false, text: ledgerAnswerText(answer).replace(/^没有登记：/, '没有保存：') };
}
