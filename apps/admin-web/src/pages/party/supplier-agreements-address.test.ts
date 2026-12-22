import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { hashForSavedView } from '../../templates/address-query';
import { agreementStartHash } from './agreement-detail-view';
import {
  isSupplierAgreementForm,
  migrateSupplierAgreementsHash,
  supplierAgreementDraftHash,
  supplierAgreementFormHash,
  supplierAgreementForSupplierHash,
  supplierAgreementRenewalsOf,
  supplierAgreementsEntityOf,
  supplierAgreementsServiceOf,
  supplierAgreementsSupplierOf,
  supplierAgreementsUntilOf,
  supplierWorkspaceHash,
  withSupplierAgreementRenewals,
  withSupplierAgreementUntil,
} from './supplier-agreements-address';

// Covers: 旧列表的地址（收藏、别人发来的、存过的视图）到工作台，带着的编号照样筛好，别的键不带；尾斜杠与没写斜杠的同此。
test('协议列表的旧地址改道到供应商与采购，只带检索词', () => {
  equal(migrateSupplierAgreementsHash('#/supplier-agreements'), '#/supplier-workspace');
  equal(migrateSupplierAgreementsHash('#supplier-agreements/'), '#/supplier-workspace');
  equal(migrateSupplierAgreementsHash('#/supplier-agreements?q=SYN-A%2F1&tab=x&section=files'), supplierWorkspaceHash('SYN-A/1'));
  equal(migrateSupplierAgreementsHash(hashForSavedView('supplier-agreements', 'q=SYN', 'view-1')), '#/supplier-workspace?q=SYN');
});

// Covers: 填表与某一份协议照旧用自己的地址；名字只是开头相同的模块、已经在工作台上的，原样。
test('填表和某一份协议的地址不改道', () => {
  for (const hash of [
    supplierAgreementFormHash,
    supplierAgreementForSupplierHash('SYN-S1'),
    agreementStartHash('renew', { objectId: 'SYN-A1', version: 'v1' }),
    '#/supplier-agreements/SYN-A1',
    '#/supplier-agreements/SYN-A1/v1?section=summary&stage=review',
    '#/supplier-agreements-x?q=SYN',
    '#/supplier-workspace?q=SYN',
    '',
  ])
    equal(migrateSupplierAgreementsHash(hash), hash);
});

// Covers: 往来单位页给一家供应商指路——地址落在「签订协议」并带着它的编码（保留字符照样读得回）；没带或只有空白当没带。
test('带着供应商进「签订协议」读得回', () => {
  const hash = supplierAgreementForSupplierHash('SYN-PARTY/甲&01');
  equal(isSupplierAgreementForm(hash), true);
  equal(supplierAgreementsSupplierOf(hash), 'SYN-PARTY/甲&01');
  equal(isSupplierAgreementForm('#/supplier-agreements?tab=x'), false);
  equal(supplierAgreementsSupplierOf('#/supplier-agreements?tab=publish'), '');
  equal(supplierAgreementsSupplierOf('#/supplier-agreements?tab=publish&supplier=%20'), '');
});

// Covers: 工作台给定双方起草——两格都读得回，缺一格就不带那一格。
test('从供应商与采购带着双方起草', () => {
  const hash = supplierAgreementDraftHash({ supplierId: 'SYN-甲&01', companyId: 'SYN-LE-1' });
  equal(supplierAgreementsSupplierOf(hash), 'SYN-甲&01');
  equal(supplierAgreementsEntityOf(hash), 'SYN-LE-1');
  equal(supplierAgreementDraftHash({}), supplierAgreementFormHash);
  equal(supplierAgreementsEntityOf(supplierAgreementDraftHash({ supplierId: 'SYN-A' })), '');
});

// Covers: 从服务覆盖的一格起草多带一项服务，读得回；没带的地址与从前一样。
test('从一格里起草带着那项服务', () => {
  const hash = supplierAgreementDraftHash({ companyId: 'SYN-LE-1', service: 'WAREHOUSING' });
  deepEqual([supplierAgreementsSupplierOf(hash), supplierAgreementsEntityOf(hash), supplierAgreementsServiceOf(hash)], ['', 'SYN-LE-1', 'WAREHOUSING']);
  equal(supplierAgreementsServiceOf(supplierAgreementDraftHash({ companyId: 'SYN-LE-1' })), '');
});

// Covers: 几份一起续签时清单放在地址上交过去；只有一份不必排队；写坏的那一份略过。
test('一起续签的几份从地址上读得回', () => {
  const items = [{ objectId: 'SYN-A1', version: 'v1' }, { objectId: 'SYN-A2', version: 'v3' }];
  const hash = withSupplierAgreementRenewals(agreementStartHash('renew', items[0]), items);
  deepEqual(supplierAgreementRenewalsOf(hash), items);
  deepEqual(supplierAgreementRenewalsOf(withSupplierAgreementRenewals(hash, [])), []);
  deepEqual(supplierAgreementRenewalsOf(withSupplierAgreementRenewals(supplierAgreementFormHash, items.slice(0, 1))), items.slice(0, 1));
  deepEqual(supplierAgreementRenewalsOf('#/supplier-agreements?renewals=SYN-A1,@v1,SYN-A2@v2'), [items[1]].map((i) => ({ ...i, version: 'v2' })));
});

// Covers: 有效期视图里拖定的截止日与定下的时刻读得回；不像日期的当没带。
test('拖定的续签截止日从地址上读得回', () => {
  const hash = withSupplierAgreementUntil(agreementStartHash('renew', { objectId: 'SYN-A1', version: 'v1' }), { day: '2027-09-30', asked: 1766400000000 });
  deepEqual(supplierAgreementsUntilOf(hash), { day: '2027-09-30', asked: 1766400000000 });
  equal(supplierAgreementsUntilOf(agreementStartHash('renew', { objectId: 'SYN-A1', version: 'v1' })), null);
  equal(supplierAgreementsUntilOf('#/supplier-agreements?tab=publish&until=soon'), null);
});
