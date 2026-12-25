import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { catalogueRequestPath } from '../catalogue-query';
import {
  billListConditions,
  defaultBillSort,
  defaultPayableSort,
  pageEmptyNote,
  pageOnlyNote,
  pageStatusLabels,
  payableListConditions,
  workbenchSortParam,
} from './list-conditions';

test('表头排序态换成读口的 sort：缺省序不写，正序写维名，倒序加 -，没对应维的列当缺省', () => {
  const fields = { parcel: 'parcel', 'derived-at': 'derivedAt' };
  const newest = { key: 'derived-at', dir: -1 } as const;
  equal(workbenchSortParam(newest, fields, newest), undefined);
  equal(workbenchSortParam({ key: 'derived-at', dir: 1 }, fields, newest), 'derivedAt');
  equal(workbenchSortParam({ key: 'parcel', dir: -1 }, fields, newest), '-parcel');
  equal(workbenchSortParam({ key: 'parcel', dir: 1 }, fields, newest), 'parcel');
  equal(workbenchSortParam({ key: 'number', dir: 1 }, fields, newest), undefined);
});

// Covers: 账单签表头两列下推成读口的 receivedAt、period；缺省序（收到时间新→旧）不写进查询串；账单号列没有可排维，存下的旧排序当缺省序。
test('账单签：检索词与收到时间、账期的先后下推，缺省序不带 sort', () => {
  const path = (keyword: string, sort: Parameters<typeof billListConditions>[1]) =>
    catalogueRequestPath('/settlement-statements', billListConditions(keyword, sort), null);
  equal(path('', defaultBillSort), '/settlement-statements?registry=supplier-bill-reception');
  equal(path('INV-2610', { key: 'received', dir: 1 }), '/settlement-statements?registry=supplier-bill-reception&sort=receivedAt&q=INV-2610');
  equal(path('', { key: 'period', dir: -1 }), '/settlement-statements?registry=supplier-bill-reception&sort=-period');
  equal(path('', { key: 'period', dir: 1 }), '/settlement-statements?registry=supplier-bill-reception&sort=period');
  equal(path('', { key: 'bill', dir: 1 }), '/settlement-statements?registry=supplier-bill-reception');
});

// Covers: 应付签只有审核时间一维可排；按应付单号检索走 q，不再另发逐字比的 documentNumber。
test('应付签：检索词走 q，只有审核时间可排', () => {
  const path = (keyword: string, sort: Parameters<typeof payableListConditions>[1]) =>
    catalogueRequestPath('/settlement-audited-payables', payableListConditions(keyword, sort), null);
  equal(path('', defaultPayableSort), '/settlement-audited-payables');
  equal(path('AP-202611-00001', defaultPayableSort), '/settlement-audited-payables?q=AP-202611-00001');
  equal(path('', { key: 'audited', dir: 1 }), '/settlement-audited-payables?sort=auditedAt');
  equal(path('', { key: 'number', dir: 1 }), '/settlement-audited-payables');
});

// Covers: 只筛本页的胶囊只列这一页上出现过的状态，按给定的先后；选中的那一格翻到没有它的页也留着。
test('只筛本页的状态胶囊：本页出现过的按先后列，选中的那一格留着', () => {
  const order = ['待审核', '审核人未配置', '有争议待再审', '已审完'];
  const rows = [{ label: '已审完' }, { label: '待审核' }, { label: '已审完' }];
  deepEqual(pageStatusLabels(rows, (row) => row.label, order, 'ALL'), ['待审核', '已审完']);
  deepEqual(pageStatusLabels(rows, (row) => row.label, order, '有争议待再审'), ['待审核', '有争议待再审', '已审完']);
  deepEqual(pageStatusLabels([], (row: { label: string }) => row.label, order, 'ALL'), []);
});

// Covers: 只筛本页的那一句与筛空时的那一句——页内筛空了要说翻页看看，读口答零行就只说没有匹配的。
test('只筛本页的提醒与筛空时的话', () => {
  equal(pageOnlyNote(12, 12, false, '份'), '状态只筛本页');
  equal(pageOnlyNote(12, 3, true, '份'), '只筛本页：本页 12 份里有 3 份');
  equal(pageEmptyNote('账单', 5), '这一页上没有匹配的账单；只筛本页的条件不看其余几页，翻页看看');
  equal(pageEmptyNote('账单', 0), '没有匹配的账单');
});
