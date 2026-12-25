import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { catalogueRequestPath } from '../catalogue-query';
import { allStatuses, claimItemConditions, compensationConditions, recoveryMatterConditions, workbenchSortParam } from './list-conditions';
import { claimsAwaitingUs } from './claim-stages';
import { recoveriesAwaitingUs } from './recovery-stages';

// 本文件钉索赔、赔付、追偿屏上的检索、胶囊与表头怎么换成读口的条件（票 catalogue-read-pagination-rollout/14）：缺省序不进
// 查询串，第一页不带检索即裸路径；读口点名的维下推。

test('表头排序态换成读口的 sort：缺省序不写，正序写维名，倒序加 -，没对应维的列当缺省', () => {
  const fields = { parcel: 'parcel', 'derived-at': 'derivedAt' };
  const newest = { key: 'derived-at', dir: -1 } as const;
  equal(workbenchSortParam(newest, fields, newest), undefined);
  equal(workbenchSortParam({ key: 'derived-at', dir: 1 }, fields, newest), 'derivedAt');
  equal(workbenchSortParam({ key: 'parcel', dir: -1 }, fields, newest), '-parcel');
  equal(workbenchSortParam({ key: 'parcel', dir: 1 }, fields, newest), 'parcel');
  equal(workbenchSortParam({ key: 'number', dir: 1 }, fields, newest), undefined);
});

// Covers: 「要我们办的」展开成要我方动手的几步，等客户补材料的不在内；不筛时不带这一维；缺省次序由读口定，改成先提的在前才点名。
test('客户索赔按走到哪一步筛', () => {
  const path = (stage: Parameters<typeof claimItemConditions>[1], dir: 1 | -1 = -1) =>
    catalogueRequestPath('/claims-recovery-records', claimItemConditions('', stage, { key: 'submitted', dir }), null);
  equal(path(allStatuses), '/claims-recovery-records?registry=claim-item');
  equal(path('SUPPLEMENT_OVERDUE'), '/claims-recovery-records?registry=claim-item&stage=SUPPLEMENT_OVERDUE');
  equal(
    path(claimsAwaitingUs, 1),
    '/claims-recovery-records?registry=claim-item&sort=submittedAt&stage=AWAITING_COMPENSATION&stage=AWAITING_CONCLUSION&stage=AWAITING_SCREEN&stage=SUPPLEMENT_OVERDUE',
  );
});

test('赔付按走到哪筛：「要付的」展开成还没付清的两种', () => {
  const path = (progress: Parameters<typeof compensationConditions>[1], dir: 1 | -1 = -1) =>
    catalogueRequestPath('/settlement-claim-compensations', compensationConditions('', progress, { key: 'decided', dir }), null);
  equal(path('ALL'), '/settlement-claim-compensations');
  equal(path('ON_STATEMENT', 1), '/settlement-claim-compensations?sort=decidedAt&progress=ON_STATEMENT');
  equal(path('TO_PAY'), '/settlement-claim-compensations?progress=AWAITING_PAYMENT&progress=PARTLY_PAID');
});

test('追偿按走到哪一步筛：「要我们办的」展开成轮到我方的几步，等对方答复的不在内', () => {
  const path = (stage: Parameters<typeof recoveryMatterConditions>[1], dir: 1 | -1 = -1) =>
    catalogueRequestPath('/claims-recovery-records', recoveryMatterConditions('', stage, { key: 'opened', dir }), null);
  equal(path('ALL'), '/claims-recovery-records?registry=recovery-matter');
  equal(path('AWAITING_ANSWER', 1), '/claims-recovery-records?registry=recovery-matter&sort=openedAt&stage=AWAITING_ANSWER');
  equal(
    path(recoveriesAwaitingUs),
    '/claims-recovery-records?registry=recovery-matter&stage=AMOUNT_PENDING&stage=AWAITING_PAYMENT&stage=MATERIALS_WANTED&stage=REFUSED&stage=TO_CLAIM',
  );
});
