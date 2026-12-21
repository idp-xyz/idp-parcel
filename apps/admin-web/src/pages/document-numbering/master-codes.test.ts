import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import { changeOf, formatIssues, masterIssue, masterTemplate, visibleMasterRules, type MasterRule } from './master-codes';

const company: MasterRule = {
  kind: 'LEGAL_ENTITY', space: 'LEGAL_ENTITY', revision: 0, prefix: 'LE', width: 4, start: 1, allowManual: true,
  count: 2, pending: 0, last: '', next: 'LE-0003', high: 2, history: [],
};

test('编辑草稿不带用量、预览和租户，变更原因须另填', () => {
  deepEqual(changeOf(company), { kind: 'LEGAL_ENTITY', revision: 0, prefix: 'LE', width: 4, start: 1, allowManual: true, reason: '' });
});

test('前缀只接受受支持的字母和数字，位数与起点遵循服务端的范围', () => {
  const draft = changeOf(company);
  for (const prefix of ['3PL', 'L-E', 'LE ', '{seq}', 'ABCDEFGHIJKLM', '公司']) match(formatIssues({ ...draft, prefix }).prefix!, /前缀/);
  for (const width of [-1, 0, 1.2, 13]) match(formatIssues({ ...draft, width }).width!, /位数/);
  for (const start of [0, -1, 1.1, Number.NaN, 1e12]) match(formatIssues({ ...draft, start }).start!, /起始/);
  deepEqual(formatIssues({ ...draft, prefix: 'A1', width: 12, start: 999999999999 }), {});
});

test('规则列表支持类型、编码和来源筛选，预览冲突给出明确的类型', () => {
  const other: MasterRule = { ...company, kind: 'WAREHOUSE', space: 'WAREHOUSE', revision: 1, prefix: 'DEPOT', next: 'DEPOT-0003' };
  const data = [other, company];
  deepEqual(visibleMasterRules(data, '', 'ALL'), [company, other]);
  deepEqual(visibleMasterRules(data, '仓库', 'DEFAULT'), []);
  deepEqual(visibleMasterRules(data, 'depot-00', 'CUSTOM'), [other]);
  deepEqual(visibleMasterRules(data, 'Le-0003', 'DEFAULT'), [company]);
  match(masterIssue({ outcome: 'PREFIX_CONFLICT', conflictKind: 'WAREHOUSE' }), /仓库/);
  match(masterIssue({ outcome: 'STALE_RULE' }), /刷新/);
  match(masterIssue({ outcome: 'EXHAUSTED' }), /用完/);
});

test('详情按编码规则展示格式，流水超过最少位数仍显示原规则', () => {
  equal(masterTemplate(company), 'LE-{seq:4}');
  const expanded = { ...company, next: 'LE-10000' };
  equal(masterTemplate(expanded), 'LE-{seq:4}');
});

test('复制历史规则只带入格式，保留当前版本并清空原因', () => {
  const previous = { revision: 1, prefix: 'OLD', width: 6, start: 300, allowManual: false, at: '', by: 'SYN', reason: 'SYN' };
  const current = { ...company, revision: 3 };
  deepEqual(changeOf(current, previous), {
    kind: 'LEGAL_ENTITY', revision: 3, prefix: 'OLD', width: 6, start: 300, allowManual: false, reason: '',
  });
  for (const kind of ['CUSTOMER', 'SUPPLIER'] as const) {
    equal(changeOf({ ...current, kind, space: 'BUSINESS_PARTY' }, previous).allowManual, true);
  }
});
