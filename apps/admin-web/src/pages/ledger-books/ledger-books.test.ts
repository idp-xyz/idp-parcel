import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { layoutFieldLabels, requiredLayoutFields, voucherLayoutTemplates, type VoucherLayout } from '../../vocabulary/voucher-layouts';
import { ledgerAccountRows } from '../settlement/ledger-accounts';
import type { SettlementParameterRow } from '../settlement/parameters';
import type { LedgerBookDocument, LedgerBookRecord } from '../settlement/voucher-api';
import { bookPlaceHash, bookPlaceOf, everyBook, ledgerBooksHash } from './ledger-books-address';
import {
  accountsChange,
  accountsDraft,
  accountsWrong,
  basicsChange,
  basicsDraft,
  basicsIssues,
  columnSample,
  columnsFrom,
  copiedBook,
  costIssue,
  documentOf,
  extraIssue,
  kindsChange,
  kindsDraft,
  kindsWrong,
  layoutDocument,
  layoutFrom,
  layoutIssues,
  layoutsWith,
  layoutWrong,
  movedColumns,
  rateIssue,
  ratesFromOperating,
  toggledKind,
} from './ledger-books-draft';
import { companiesOf, feeItemCostChoices, fixText, gapNotes, kindsText, missingRoles, postingAccountChoices, shownCompanies, toFix } from './ledger-books-words';

// 账套设置页的说法与表单：什么算要补，草稿与登记载荷的来回，逐格的问题，科目候选，版式怎么起头、怎么改。合成数据，证据记 `S`。

const account = (code: string, name: string, category: string, direction: string, parent = '', active = 'true'): SettlementParameterRow =>
  ({ register: 'ledger-account', fields: { account_code: code, name, category, balance_direction: direction, parent_code: parent, active } }) as SettlementParameterRow;
const accounts = ledgerAccountRows([
  account('1002', '银行存款', 'ASSET', 'DEBIT'),
  account('100201', '基本户', 'ASSET', 'DEBIT', '1002'),
  account('1122', '应收账款', 'ASSET', 'DEBIT'),
  account('1123', '预付账款', 'ASSET', 'DEBIT', '', 'false'),
  account('2202', '应付账款', 'LIABILITY', 'CREDIT'),
  account('4001', '实收资本', 'EQUITY', 'CREDIT'),
  account('6001', '主营业务收入', 'PROFIT_LOSS', 'CREDIT'),
  account('6401', '主营业务成本', 'PROFIT_LOSS', 'DEBIT'),
]);
const general = voucherLayoutTemplates[0]!.layout;
const document: LedgerBookDocument = {
  bookCurrency: 'CNY',
  timezone: 'Asia/Shanghai',
  kinds: [{ kind: 'RECEIVABLE', from: '2026-12' }],
  voucherWord: '记',
  externalSystem: 'SYN-ERP',
  postings: [
    { role: 'RECEIVABLE', account: '1122' },
    { role: 'BANK', account: '100201', fundsSource: 'SYN-BANK' },
  ],
  feeItemCosts: [{ feeItem: 'SYN-FEE', account: '6401' }],
  rates: [{ currency: 'USD', series: 'SYN-FX' }],
  layouts: [general],
};
const book: LedgerBookRecord = { legalEntity: 'SYN-LE-01', revision: 3, registeredAt: '2026-12-01T00:00:00Z', ...document };
const names = [
  { id: 'SYN-LE-01', name: '合成甲' },
  { id: 'SYN-LE-02', name: '合成乙' },
];
const values = (options: readonly { value: string }[]) => options.map(({ value }) => value);

test('册上读回来的一份拆成几张表单，没动的原样交回，不多一格也不少一格', () => {
  deepEqual(documentOf(book), document);
  deepEqual({ ...document, ...basicsChange(basicsDraft(document)), ...kindsChange(kindsDraft(document)), ...accountsChange(accountsDraft(document, accounts)) }, document);
  deepEqual(layoutDocument(general), general);
});

test('要补：凭证用得到的科目一个都没选，或选着的停用了、有了明细、册上没有；会计科目没读到时后几样不说', () => {
  const [one, two] = companiesOf(names, [{ ...book, kinds: [...book.kinds, { kind: 'FUNDS', from: '2026-12' }], postings: [{ role: 'RECEIVABLE', account: '1002' }, { role: 'ADVANCE_PAYMENT', account: '1123', currency: 'USD' }], feeItemCosts: [{ feeItem: 'SYN-FEE', account: '9999' }] }], accounts, () => '合成费');
  deepEqual(one.missing, [{ role: 'PAYABLE' }, { role: 'BANK' }]);
  deepEqual(one.bad.map(({ what, account: code, why }) => [what, code, why]), [
    ['应收账款', '1002', '下面有了明细'],
    ['预付账款，USD', '1123', '停用了'],
    ['合成费的成本', '9999', '册上没有'],
  ]);
  equal(fixText(one), '没选应付账款、银行存款的科目；科目 1002 下面有了明细；科目 1123 停用了；科目 9999 册上没有');
  deepEqual([toFix(one), toFix(two), two.book], [true, false, undefined]);
  deepEqual(companiesOf(names, [book], null)[0]!.bad, []);
});

test('科目只给别的币选了、缺本位币的算要补；只给点名的账户选了、碰上才用到的不算缺，但要说', () => {
  const funds = { bookCurrency: 'CNY', kinds: [{ kind: 'FUNDS' as const, from: '2026-12' }], postings: [...document.postings, { role: 'PAYABLE' as const, account: '2202' }] };
  deepEqual(missingRoles(funds), []);
  deepEqual(gapNotes(funds), ['银行存款只给点名的账户或币种选了，别的来了没处记', '没选应付客户赔款、应收追偿款，收付款里有付给客户的赔款、收回来的追偿款时才用得到']);
  const usdOnly = { ...funds, postings: funds.postings.map((row) => (row.role === 'RECEIVABLE' ? { ...row, currency: 'USD' } : row)) };
  deepEqual(missingRoles(usdOnly), [{ role: 'RECEIVABLE', only: 'CNY' }]);
  equal(fixText({ missing: [{ role: 'PAYABLE' }, ...missingRoles(usdOnly)], bad: [] }), '没选应付账款的科目；应收账款没选 CNY 的科目');
  // 写明了是本位币的一行，等于选了。
  deepEqual(missingRoles({ ...usdOnly, bookCurrency: 'USD' }), []);
  // 由这里出赔付凭证的，应付客户赔款就是一定要的。
  deepEqual(missingRoles({ ...funds, kinds: [...funds.kinds, { kind: 'COMPENSATION', from: '2026-12' }] }), [{ role: 'COMPENSATION_EXPENSE' }, { role: 'COMPENSATION_PAYABLE' }]);
});

test('筛：要补的一队、设好的、还没设的，按名称与编号搜', () => {
  const rows = companiesOf(names, [book], accounts);
  const ids = (place: Partial<typeof everyBook>, search = '') => shownCompanies(rows, { ...everyBook, ...place }, search).map(({ id }) => id);
  deepEqual([ids({ task: 'fix' }), ids({ set: 'yes' }), ids({ set: 'no' }), ids({}, '乙'), ids({}, 'le-01')], [[], ['SYN-LE-01'], ['SYN-LE-02'], ['SYN-LE-02'], ['SYN-LE-01']]);
  deepEqual(bookPlaceOf('#/ledger-books?task=fix&set=no'), { task: 'fix', set: '' });
  deepEqual(bookPlaceOf(bookPlaceHash(ledgerBooksHash('SYN-LE-01'), { task: '', set: 'no' })), { task: '', set: 'no' });
  equal(bookPlaceHash(ledgerBooksHash('SYN-LE-01'), everyBook), '#/ledger-books');
});

test('出哪几种凭证：同一个月起的写在一起；勾上一种先照别的几种的起始月', () => {
  equal(kindsText([{ kind: 'FUNDS', from: '2027-01' }, { kind: 'PAYABLE', from: '2026-12' }, { kind: 'RECEIVABLE', from: '2026-12' }]), '应收、应付从 2026 年 12 月起；收付款从 2027 年 1 月起');
  const more = toggledKind({ RECEIVABLE: '2026-12' }, 'FUNDS');
  deepEqual(more, { RECEIVABLE: '2026-12', FUNDS: '2026-12' });
  deepEqual(toggledKind(more, 'RECEIVABLE'), { FUNDS: '2026-12' });
  deepEqual([kindsWrong({}), kindsWrong({ FUNDS: '' }), kindsWrong({ FUNDS: '2026-13' }), kindsWrong(more)], [true, true, true, false]);
});

test('记账口径：币、时区、凭证字必填，系统标识照往来单位的写法；汇率里还有的外币不能当本位币', () => {
  deepEqual(Object.keys(basicsIssues(basicsDraft())), ['bookCurrency', 'timezone', 'voucherWord']);
  deepEqual(Object.keys(basicsIssues({ ...basicsDraft(document), voucherWord: '记账凭证字', externalSystem: '用友' })), ['voucherWord', 'externalSystem']);
  ok(basicsIssues({ ...basicsDraft(document), voucherWord: '记,' }).voucherWord);
  ok(basicsIssues({ ...basicsDraft(document), bookCurrency: 'USD' }, document.rates).bookCurrency);
  deepEqual(basicsIssues(basicsDraft(document), document.rates), {});
  equal(basicsChange({ ...basicsDraft(document), externalSystem: ' ' }).externalSystem, undefined);
});

test('科目候选只列在用的末级，类别合用途；用不了的那一格空出来等人改选', () => {
  deepEqual(values(postingAccountChoices(accounts, 'BANK')), ['100201', '1122']);
  deepEqual(values(postingAccountChoices(accounts, 'PAYABLE')), ['2202']);
  deepEqual(values(postingAccountChoices(accounts, 'COMPENSATION_EXPENSE')), ['6001', '6401']);
  ok(!values(feeItemCostChoices(accounts)).some((code) => ['4001', '6001', '1002', '1123'].includes(code)));
  const draft = accountsDraft({ ...document, postings: [{ role: 'RECEIVABLE', account: '1002' }, { role: 'BANK', account: '1123', currency: 'USD' }] }, accounts);
  deepEqual([draft.base.RECEIVABLE, draft.extras.BANK?.[0]?.account], ['', '']);
  // 单设着的预收用不了了：空着等于改成不单设，要人说了才算。
  const asked = accountsDraft({ ...document, postings: [{ role: 'ADVANCE_RECEIPT', account: '1002' }] }, accounts);
  deepEqual([asked.asks, accountsWrong(asked), accountsWrong({ ...asked, asks: [] }), draft.asks], [['ADVANCE_RECEIPT'], true, false, []]);
  // 平时的那一格能空着存；另记的一行、人工成本的一行写了就要写全。
  deepEqual([accountsWrong(draft), accountsWrong({ ...draft, extras: {} })], [true, false]);
});

test('另记的几行、人工成本、外币汇率：写全、不重', () => {
  const extra = { currency: 'USD', fundsSource: ' SYN-BANK', account: '100201' };
  deepEqual([extraIssue({ ...extra, currency: '', fundsSource: ' ' }, []), extraIssue({ ...extra, account: '' }, []), extraIssue(extra, [extra, { ...extra, fundsSource: 'SYN-BANK' }]), extraIssue(extra, [extra])], ['写清是哪种币、哪个账户的', '选一个科目', '这一种写了两行', undefined]);
  deepEqual([costIssue({ feeItem: '', account: '6401' }, []), costIssue({ feeItem: 'SYN-FEE', account: '6401' }, [...document.feeItemCosts, { feeItem: 'SYN-FEE', account: '' }])], ['选一项费用', '这一项写了两行']);
  deepEqual([rateIssue({ currency: 'CNY', series: 'SYN-FX' }, [], 'CNY'), rateIssue({ currency: 'USD', series: '' }, [], 'CNY'), rateIssue({ currency: 'USD', series: 'SYN-FX' }, document.rates, 'CNY')], ['本位币不用折算，去掉这一行', '选一条汇率', undefined]);
});

test('经营核算已登的折算只带折到本位币、表单上还没有的', () => {
  const conversion = (from: string, to: string, series: string) => ({ register: 'operating-conversion', fields: { from_currency: from, reporting_currency: to, series_id: series } }) as SettlementParameterRow;
  const rows = [conversion('USD', 'CNY', 'SYN-A'), conversion('EUR', 'CNY', 'SYN-B'), conversion('GBP', 'USD', 'SYN-C')];
  deepEqual(ratesFromOperating(rows, { bookCurrency: 'CNY', rates: [{ currency: 'USD', series: 'SYN-X' }] }), [{ currency: 'EUR', series: 'SYN-B' }]);
  deepEqual(ratesFromOperating(rows, { bookCurrency: '', rates: [] }), []);
});

test('参考版式都登得上：必需的列齐，列词都认得，交出去的不带用不上的格', () => {
  equal(new Set(voucherLayoutTemplates.map(({ id }) => id)).size, voucherLayoutTemplates.length);
  for (const { id, layout } of voucherLayoutTemplates) {
    ok(!layoutWrong(layoutIssues(layout, [])), id);
    deepEqual(layoutDocument(layout), layout, id);
    for (const { field } of layout.columns) ok(field in layoutFieldLabels);
  }
});

test('版式的问题：缺列、没写表头、TXT 没选编码与分隔、同名；换成工作簿就不交文本文件才有的格', () => {
  const layout: VoucherLayout = { ...general, file: 'TXT', preamble: '首行', headerless: false, columns: [{ header: '', field: 'SUMMARY' }] };
  const issues = layoutIssues(layout, [general.name]);
  ok(issues.name && issues.encoding && issues.separator && issues.headers.has(0));
  equal(issues.columns?.split('「').length, requiredLayoutFields.length);
  equal(layoutIssues({ ...layout, headerless: true }, []).headers.size, 0);
  const workbook = layoutDocument({ ...layout, file: 'XLSX', encoding: 'UTF-8', separator: 'TAB', headerless: true });
  deepEqual([workbook.preamble, workbook.encoding, workbook.separator, workbook.headerless], [undefined, undefined, undefined, undefined]);
  deepEqual(Object.keys(layoutIssues({ ...general, currencyWords: [{ currency: 'CNY', word: '人民币' }, { currency: 'USD', word: ' ' }] }, []).words), ['1']);
});

test('照一套起头：同名接数字，改了抄来的不动原来那套；默认的排头一个', () => {
  const copy = layoutFrom(general, [general]);
  equal(copy.name, `${general.name} 2`);
  copy.columns[0]!.header = '改了';
  ok(general.columns[0]!.header !== '改了');
  const other = layoutFrom(general, [general]);
  deepEqual(layoutsWith([general], null, other, false).map(({ name }) => name), [general.name, other.name]);
  deepEqual(layoutsWith([general, other], 1, other, true).map(({ name }) => name), [other.name, general.name]);
  const renamed = { ...general, name: '改了名' };
  deepEqual(layoutsWith([general, other], 0, renamed, true).map(({ name }) => name), ['改了名', other.name]);
});

test('挪列：拖到哪一列就排在哪一列的位置上，出了头不动', () => {
  const columns = general.columns.slice(0, 3);
  const fields = (list: readonly { field: string }[]) => list.map(({ field }) => field);
  deepEqual(fields(movedColumns(columns, 0, 2)), [columns[1], columns[2], columns[0]].map((column) => column!.field));
  deepEqual(fields(movedColumns(columns, 2, 0)), [columns[2], columns[0], columns[1]].map((column) => column!.field));
  deepEqual(movedColumns(columns, 0, -1), columns);
  deepEqual(movedColumns(columns, 2, 3), columns);
});

test('粘来的表头：横着一行、竖着一列都认，认不出放什么的留空', () => {
  const across = columnsFrom('凭证日期\t凭证字\t凭证号\t摘要\t科目代码\t借方金额\t贷方金额\t部门\t\r\n2026/12/5\t记\t1\t\t\t\t\t');
  deepEqual(across.map(({ field }) => field), ['VOUCHER_DATE', 'VOUCHER_WORD', 'VOUCHER_NUMBER', 'SUMMARY', 'ACCOUNT_CODE', 'DEBIT', 'CREDIT', 'BLANK']);
  equal(across[7]!.header, '部门');
  deepEqual(columnsFrom('制单日期\n凭证类别字\n*科目编码\n原币借方金额\n客户编码（辅助核算）').map(({ field }) => field), ['VOUCHER_DATE', 'VOUCHER_WORD', 'ACCOUNT_CODE', 'ORIGINAL_DEBIT', 'CUSTOMER_CODE']);
  deepEqual(columnsFrom(' \n'), []);
});

test('粘来的表头：括号里写的原币、编码算数，只说怎么填的不算；说不准的留空，不认成别的', () => {
  const fields = (pasted: string) => columnsFrom(pasted).map(({ field }) => field);
  deepEqual(fields('借方金额(原币)\t贷方金额（原币）\t借方金额(本位币)\t贷方金额(本位币)\t科目(编码)\t客户(编码)\t供应商(名称)'), ['ORIGINAL_DEBIT', 'ORIGINAL_CREDIT', 'DEBIT', 'CREDIT', 'ACCOUNT_CODE', 'CUSTOMER_CODE', 'SUPPLIER_NAME']);
  deepEqual(fields('凭证日期(必填)\t借方金额(元)\t贷方金额（选填）\t凭证日期(yyyy-MM-dd)'), ['VOUCHER_DATE', 'DEBIT', 'CREDIT', 'VOUCHER_DATE']);
  deepEqual(fields('借方金额(外币)\t贷方金额(USD)\t科目(简称)'), ['BLANK', 'BLANK', 'BLANK']);
  // 两列借方：没写明本位币的那一列多半是原币。
  deepEqual(fields('借方金额\t本币借方金额\t贷方\t贷方'), ['BLANK', 'DEBIT', 'BLANK', 'BLANK']);
});

test('每一列写出来大致什么样：照这一套的日期写法、分录号与币种叫法', () => {
  const sample = (field: keyof typeof layoutFieldLabels, layout: Partial<VoucherLayout> = {}) => columnSample({ header: 'x', field }, { ...general, ...layout }, document);
  deepEqual([sample('VOUCHER_DATE', { dateFormat: 'YYYYMMDD' }), sample('ENTRY_NUMBER', { entryFromZero: true }), sample('VOUCHER_WORD'), sample('CURRENCY', { currencyWords: [{ currency: 'CNY', word: '人民币' }] }), sample('CURRENCY', { currencyWords: [] }), sample('BLANK')], ['20261205', '0、1、2', '记', '人民币', 'CNY', '']);
});

test('照另一家抄：按银行户分的、用不了的科目不抄，抄来的改了不动那一家', () => {
  const copied = copiedBook({ ...document, postings: [...document.postings, { role: 'PAYABLE', account: '1123' }] }, accounts);
  deepEqual([copied.accounts.base, copied.accounts.extras, copied.accounts.costs, copied.left], [{ RECEIVABLE: '1122' }, {}, document.feeItemCosts, 2]);
  // 会计科目没读到：一个都不抄，也不说成用不了。
  const blind = copiedBook(document, null);
  deepEqual([blind.accounts.base, blind.accounts.costs], [{}, []]);
  copied.layouts[0]!.columns[0]!.header = '改了';
  ok(general.columns[0]!.header !== '改了');
});
