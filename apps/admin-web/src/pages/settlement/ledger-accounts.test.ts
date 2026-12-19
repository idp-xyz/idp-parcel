import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { ledgerAccountTemplates } from '../../vocabulary/ledger-account-templates';
import {
  chargeCodeLedgerAccounts,
  ledgerAccountChoices,
  ledgerAccountDraftProblems,
  ledgerAccountRows,
  ledgerBatchSummary,
  ledgerSideRefusal,
  templatePlan,
  toggleTemplateEntry,
} from './ledger-accounts';
import type { SettlementParameterRow } from './parameters';

// 本文件钉「账务 → 会计科目」与费用代码选科目：科目按树排、带上级名称，选科目只给在用的末级、合这一头的；表单与服务端同一套编码
// 规则；模板对着册看哪些可采用，勾选连带上下级。合成数据，证据记 `S`。

const account = (code: string, name: string, category: string, direction: string, parent = '', active = 'true'): SettlementParameterRow => ({
  register: 'ledger-account',
  fields: { account_code: code, name, category, balance_direction: direction, ...(parent ? { parent_code: parent } : {}), active },
});

const parameterRows: SettlementParameterRow[] = [
  account('6401', '主营业务成本', 'PROFIT_LOSS', 'DEBIT'),
  account('600102', '附加费收入', 'PROFIT_LOSS', 'CREDIT', '6001', 'false'),
  account('6001', '主营业务收入', 'PROFIT_LOSS', 'CREDIT'),
  account('600101', '运费收入', 'PROFIT_LOSS', 'CREDIT', '6001'),
  account('2241', '其他应付款', 'LIABILITY', 'CREDIT'),
  account('224101', '代收款项', 'LIABILITY', 'CREDIT', '2241'),
  { register: 'charge-code-ledger-account', fields: { pricing_charge_code: 'BASE_FREIGHT', side: 'INCOME', ledger_account: '600101' } },
  { register: 'charge-code-ledger-account', fields: { pricing_charge_code: 'BASE_FREIGHT', side: 'COST', ledger_account: '6401' } },
  { register: 'charge-code-ledger-account', fields: { pricing_charge_code: 'DUTY', side: 'INCOME', ledger_account: '224101' } },
];

test('科目按树排、带各级上级的名称；数得出下级与记在上面的费用代码', () => {
  const rows = ledgerAccountRows(parameterRows);
  deepEqual(
    rows.map((row) => [row.code, row.level, row.fullName]),
    [
      ['2241', 0, '其他应付款'],
      ['224101', 1, '其他应付款—代收款项'],
      ['6001', 0, '主营业务收入'],
      ['600101', 1, '主营业务收入—运费收入'],
      ['600102', 1, '主营业务收入—附加费收入'],
      ['6401', 0, '主营业务成本'],
    ],
  );
  const income = rows.find((row) => row.code === '6001');
  equal(income?.childCount, 2);
  equal(income?.activeChildCount, 1);
  deepEqual(rows.find((row) => row.code === '600101')?.chargeCodes, [{ chargeCode: 'BASE_FREIGHT', side: 'INCOME' }]);
  deepEqual(chargeCodeLedgerAccounts(parameterRows).get('BASE_FREIGHT'), { INCOME: '600101', COST: '6401' });
});

test('一头可选的科目：在用、末级、合类别与方向；损益科目排前，代收代付的往来科目排后', () => {
  const rows = ledgerAccountRows(parameterRows);
  deepEqual(
    ledgerAccountChoices(rows, 'INCOME').map((choice) => choice.label),
    ['600101 主营业务收入—运费收入', '224101 其他应付款—代收款项'],
  );
  deepEqual(
    ledgerAccountChoices(rows, 'COST').map((choice) => choice.value),
    ['6401', '224101'],
  );
  equal(ledgerSideRefusal('INCOME', 'PROFIT_LOSS', 'DEBIT') !== '', true);
  equal(ledgerSideRefusal('COST', 'COST', 'DEBIT'), '');
  equal(ledgerSideRefusal('COST', 'EQUITY', 'CREDIT') !== '', true);
});

test('登记表单与服务端同一套编码规则：一级 4 位，明细是上级编码接 1 到 4 位数字，点可有可无', () => {
  const rows = ledgerAccountRows(parameterRows);
  const draft = { code: '600103', name: '报关清关收入', category: 'PROFIT_LOSS' as const, direction: 'CREDIT' as const, parent: '6001' };
  deepEqual(ledgerAccountDraftProblems(draft, rows), []);
  deepEqual(ledgerAccountDraftProblems({ ...draft, code: '6001.03' }, rows), []);
  equal(ledgerAccountDraftProblems({ ...draft, code: '640103' }, rows).length, 1);
  deepEqual(ledgerAccountDraftProblems({ ...draft, code: '600101' }, rows), ['科目 600101 已经登记过了']);
  deepEqual(ledgerAccountDraftProblems({ ...draft, code: '600', parent: '' }, rows), ['一级科目的编码是 4 位数字，照准则附录，如 6001']);
  deepEqual(ledgerAccountDraftProblems({ ...draft, code: '60010201', parent: '600102' }, rows), ['上级科目 600102 已停用']);
  deepEqual(ledgerAccountDraftProblems({ ...draft, code: '600101', name: '' }, rows, true), ['请填写科目名称']);
});

test('模板对着册看：没登的可采用，已登一致的不用再登，已登而不同的不动；勾明细带上级，取消上级带走明细', () => {
  const template = ledgerAccountTemplates.find((candidate) => candidate.id === 'enterprise');
  if (!template) throw new Error('缺一般企业模板');
  const plan = templatePlan(template, ledgerAccountRows(parameterRows));
  const stateOf = (code: string) => plan.find((item) => item.entry.code === code);
  equal(stateOf('6001')?.state, 'present');
  equal(stateOf('600102')?.state, 'present');
  equal(stateOf('6603')?.state, 'new');
  equal(stateOf('224101')?.state, 'present');
  let selected = toggleTemplateEntry(plan, new Set(), '660301');
  deepEqual([...selected].sort(), ['6603', '660301']);
  selected = toggleTemplateEntry(plan, selected, '6603');
  deepEqual([...selected], []);
  selected = toggleTemplateEntry(plan, new Set(), '600103');
  deepEqual([...selected], ['600103']);
});

test('两套模板：一级科目照各自准则的编号，明细挂在模板里的上级下面，小企业不设合同负债', () => {
  const codes = (id: string) => ledgerAccountTemplates.find((template) => template.id === id)?.entries.map((entry) => entry.code) ?? [];
  equal(codes('enterprise').includes('6001') && codes('enterprise').includes('2205'), true);
  equal(codes('small-enterprise').includes('5001') && !codes('small-enterprise').includes('2205'), true);
  for (const template of ledgerAccountTemplates) {
    const present = new Set(template.entries.map((entry) => entry.code));
    for (const entry of template.entries) {
      if (entry.parent) equal(present.has(entry.parent) && entry.code.startsWith(entry.parent), true, entry.code);
    }
  }
});

test('成批结果归成三堆', () => {
  const summary = ledgerBatchSummary([
    { subject: '6001', answer: { kind: 'outcome', status: 201, body: { outcome: 'REGISTERED' } } },
    { subject: '6401', answer: { kind: 'outcome', status: 200, body: { outcome: 'ALREADY_REGISTERED' } } },
    { subject: '640101', answer: { kind: 'outcome', status: 200, body: { outcome: 'TARGET_MISSING', cause: '上级科目 6401 还不在会计科目里' } } },
  ]);
  deepEqual(summary, { done: ['6001'], unchanged: ['6401'], failed: [{ subject: '640101', reason: '没有登记：上级科目 6401 还不在会计科目里' }] });
});
