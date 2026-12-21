import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { layoutFieldLabels, requiredLayoutFields, voucherLayoutTemplates } from '../../vocabulary/voucher-layouts';
import {
  addedLayout,
  feeItemCostChoices,
  hasLedgerBookProblems,
  ledgerBookAnswerText,
  ledgerBookDocument,
  ledgerBookDraft,
  ledgerBookProblems,
  missingPostingRoles,
  movedColumns,
  postingAccountChoices,
  postingRoles,
  ratesFromOperating,
  type LedgerBookDraft,
} from './ledger-books';
import { ledgerAccountRows } from './ledger-accounts';
import type { SettlementParameterRow } from './parameters';
import type { LedgerBookDocument } from './voucher-api';

// 本文件钉「账务 → 账套设置」的表单：草稿与登记载荷的来回、逐段的问题、科目候选、参考版式。合成数据，证据记 `S`。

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

const book: LedgerBookDocument = {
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

test('新开的一份全空着，问题逐段说；读回的一份原样交回，不多一格也不少一格', () => {
  const blank = ledgerBookProblems(ledgerBookDraft(null));
  equal(blank.basics.length, 3);
  deepEqual(blank.kinds, ['至少选一种由本系统出的凭证']);
  deepEqual(blank.layouts, ['至少加一套参考版式，再照财务系统的导入模板改']);
  deepEqual([blank.postings, blank.costs, blank.rates], [[], [], []]);

  const draft = ledgerBookDraft(book);
  equal(draft.postings.length, postingRoles.length);
  ok(!hasLedgerBookProblems(ledgerBookProblems(draft)));
  deepEqual(ledgerBookDocument(draft), book);
});

test('重复的行、本位币的折算、写错的凭证字与系统标识，各说在自己那一段', () => {
  const draft: LedgerBookDraft = {
    ...ledgerBookDraft(book),
    voucherWord: '记账凭证字',
    externalSystem: '用友',
    kinds: { RECEIVABLE: '', FUNDS: '2026-13' },
    postings: [
      { role: 'BANK', currency: 'USD', fundsSource: '', account: '' },
      { role: 'BANK', currency: '', fundsSource: 'SYN-BANK', account: '100201' },
      { role: 'BANK', currency: '', fundsSource: ' SYN-BANK ', account: '1002' },
    ],
    feeItemCosts: [
      { feeItem: 'SYN-FEE', account: '6401' },
      { feeItem: 'SYN-FEE', account: '' },
    ],
    rates: [
      { currency: 'CNY', series: 'SYN-FX' },
      { currency: 'CNY', series: '' },
    ],
  };
  const problems = ledgerBookProblems(draft);
  equal(problems.basics.length, 2);
  deepEqual(problems.kinds, ['应收：选从哪个月起', '收付款：选从哪个月起']);
  deepEqual(problems.postings, ['银行存款：有一行没选科目', '银行存款：同一币种、同一资金来源写了两行']);
  equal(problems.costs.length, 2);
  equal(problems.rates.length, 3);
});

test('选了出这种凭证、它要用的科目空着，提醒而不拦；预收预付不选不算缺', () => {
  const draft = { ...ledgerBookDraft(book), kinds: { RECEIVABLE: '2026-12', FUNDS: '2026-12' } };
  ok(!hasLedgerBookProblems(ledgerBookProblems(draft)));
  deepEqual(missingPostingRoles(draft), ['应付账款']);
  deepEqual(missingPostingRoles({ ...draft, kinds: {} }), []);
});

test('科目候选只列在用的末级，类别合用途；有明细的、停用的不列', () => {
  deepEqual(postingAccountChoices(accounts, 'BANK').map((option) => option.value), ['100201', '1122']);
  deepEqual(postingAccountChoices(accounts, 'PAYABLE').map((option) => option.value), ['2202']);
  deepEqual(postingAccountChoices(accounts, 'COMPENSATION_EXPENSE').map((option) => option.value), ['6001', '6401']);
  ok(!feeItemCostChoices(accounts).some((option) => ['4001', '6001', '1002', '1123'].includes(option.value)));
});

test('经营核算已登的折算只带折到本位币、表单上还没有的', () => {
  const conversion = (from: string, to: string, series: string) =>
    ({ register: 'operating-conversion', fields: { from_currency: from, reporting_currency: to, series_id: series } }) as SettlementParameterRow;
  const rows = [conversion('USD', 'CNY', 'SYN-A'), conversion('EUR', 'CNY', 'SYN-B'), conversion('GBP', 'USD', 'SYN-C')];
  deepEqual(ratesFromOperating(rows, { bookCurrency: 'CNY', rates: [{ currency: 'USD', series: 'SYN-X' }] }), [{ currency: 'EUR', series: 'SYN-B' }]);
  deepEqual(ratesFromOperating(rows, { bookCurrency: '', rates: [] }), []);
});

test('参考版式都登得上：必需的列齐，列词都认得，交出去的不带用不上的格', () => {
  equal(new Set(voucherLayoutTemplates.map((template) => template.id)).size, voucherLayoutTemplates.length);
  for (const template of voucherLayoutTemplates) {
    const draft = { ...ledgerBookDraft(book), layouts: [template.layout] };
    deepEqual(ledgerBookProblems(draft).layouts, [], template.id);
    deepEqual(ledgerBookDocument(draft).layouts, [template.layout], template.id);
    for (const column of template.layout.columns) ok(column.field in layoutFieldLabels);
  }
});

test('版式的问题：缺列、没写表头、TXT 没选编码与分隔；换成工作簿就不交文本文件才有的格', () => {
  const layout = { ...general, file: 'TXT' as const, preamble: '首行', headerless: false, columns: [{ header: '', field: 'SUMMARY' as const }] };
  const problems = ledgerBookProblems({ ...ledgerBookDraft(book), layouts: [layout] }).layouts;
  ok(problems.includes('选文件编码') && problems.includes('选分隔符') && problems.includes('第 1 列没写表头'));
  equal(problems.filter((problem) => problem.startsWith('缺「')).length, requiredLayoutFields.length - 1);
  const workbook = ledgerBookDocument({ ...ledgerBookDraft(book), layouts: [{ ...layout, file: 'XLSX', encoding: 'UTF-8', separator: 'TAB', headerless: true }] }).layouts[0]!;
  deepEqual([workbook.preamble, workbook.encoding, workbook.separator, workbook.headerless], [undefined, undefined, undefined, undefined]);
});

test('一个账套能登几套版式：同一套加两次名称接数字，三套一起交；问题点名是哪一套，同名的拦下', () => {
  const all = voucherLayoutTemplates.reduce<LedgerBookDocument['layouts']>((layouts, template) => addedLayout(layouts, template.layout), []);
  deepEqual(all.map((layout) => layout.name), voucherLayoutTemplates.map((template) => template.layout.name));
  const draft = { ...ledgerBookDraft(book), layouts: all };
  deepEqual(ledgerBookProblems(draft).layouts, []);
  deepEqual(ledgerBookDocument(draft).layouts, all);
  equal(addedLayout(all, general)[3]?.name, `${general.name} 2`);
  deepEqual(ledgerBookProblems({ ...draft, layouts: [general, { ...general, columns: general.columns.slice(1) }] }).layouts, [
    `${general.name}：缺「凭证日期」这一列`,
    '有两套版式同名，下载时分不出，改掉一个',
  ]);
});

test('挪列到头不动；保存的答复说清存没存上', () => {
  const columns = general.columns.slice(0, 3);
  deepEqual(movedColumns(columns, 0, 1).map((column) => column.field), ['FISCAL_YEAR', 'VOUCHER_DATE', 'FISCAL_PERIOD']);
  deepEqual(movedColumns(columns, 0, -1), columns);
  deepEqual(movedColumns(columns, 2, 1), columns);
  ok(ledgerBookAnswerText({ kind: 'outcome', status: 201, body: { outcome: 'REGISTERED' } }).saved);
  const refused = ledgerBookAnswerText({ kind: 'outcome', status: 200, body: { outcome: 'INPUT_NOT_ACCEPTED', cause: '科目 1002 还没登记' } });
  deepEqual(refused, { saved: false, text: '没有保存：科目 1002 还没登记' });
});
