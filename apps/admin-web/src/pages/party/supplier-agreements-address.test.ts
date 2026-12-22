import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { agreementStartHash } from './agreement-detail-view';
import {
  supplierAgreementDraftHash,
  supplierAgreementRenewalsOf,
  supplierAgreementsEntityOf,
  supplierAgreementsReturnOf,
  supplierAgreementsServiceOf,
  withSupplierAgreementRenewals,
  withSupplierAgreementsReturn,
  withSupplierAgreementUntil,
  supplierAgreementForSupplierHash,
  supplierAgreementsSupplierOf,
  supplierAgreementsUntilOf,
  supplierAgreementsViewHash,
  supplierAgreementsViewOf,
} from './supplier-agreements-address';

// Covers: 缺省与认不得的值都是目录；登记视图认 `publish`；进出只改这一个键，检索词原样。
test('供应商协议页的视图住在查询串上', () => {
  equal(supplierAgreementsViewOf('#/supplier-agreements'), 'catalogue');
  equal(supplierAgreementsViewOf('#/supplier-agreements?q=SYN&tab=publish'), 'publish');
  equal(supplierAgreementsViewOf('#/supplier-agreements?tab=x'), 'catalogue');
  equal(supplierAgreementsViewHash('#/supplier-agreements?q=SYN', 'publish'), '#/supplier-agreements?q=SYN&tab=publish');
  equal(supplierAgreementsViewHash('#/supplier-agreements?q=SYN&tab=publish', 'catalogue'), '#/supplier-agreements?q=SYN');
});

// Covers: 往来单位页给一家供应商指路——地址落在「签订协议」并带着它的编码（保留字符照样读得回）；回目录时这一格一并去掉，
// 下次进来是空表单；没带或只有空白当没带。
test('带着供应商进「签订协议」：读得回，回目录即去', () => {
  const hash = supplierAgreementForSupplierHash('SYN-PARTY/甲&01');
  equal(supplierAgreementsViewOf(hash), 'publish');
  equal(supplierAgreementsSupplierOf(hash), 'SYN-PARTY/甲&01');
  equal(supplierAgreementsViewHash(hash, 'catalogue'), '#/supplier-agreements');
  equal(supplierAgreementsSupplierOf('#/supplier-agreements?tab=publish'), '');
  equal(supplierAgreementsSupplierOf('#/supplier-agreements?tab=publish&supplier=%20'), '');
});

// Covers: 工作台给定双方起草——两格都读得回，缺一格就不带那一格；回目录时双方、来处与续签清单一并去掉，这张标签下次点开是目录。
test('从供应商与采购带着双方起草，办完回得去', () => {
  const hash = withSupplierAgreementsReturn(supplierAgreementDraftHash({ supplierId: 'SYN-甲&01', companyId: 'SYN-LE-1' }), { tab: 'supplier-workspace', temporary: true });
  equal(supplierAgreementsSupplierOf(hash), 'SYN-甲&01');
  equal(supplierAgreementsEntityOf(hash), 'SYN-LE-1');
  deepEqual(supplierAgreementsReturnOf(hash), { tab: 'supplier-workspace', temporary: true });
  equal(supplierAgreementsViewHash(hash, 'catalogue'), '#/supplier-agreements');
  equal(supplierAgreementDraftHash({}), '#/supplier-agreements?tab=publish');
  equal(supplierAgreementsEntityOf(supplierAgreementDraftHash({ supplierId: 'SYN-A' })), '');
});

// Covers: 从服务覆盖的一格起草多带一项服务，读得回；没带的地址与从前一样；回目录时一并去掉。
test('从一格里起草带着那项服务', () => {
  const hash = supplierAgreementDraftHash({ companyId: 'SYN-LE-1', service: 'WAREHOUSING' });
  deepEqual([supplierAgreementsSupplierOf(hash), supplierAgreementsEntityOf(hash), supplierAgreementsServiceOf(hash)], ['', 'SYN-LE-1', 'WAREHOUSING']);
  equal(supplierAgreementsServiceOf(supplierAgreementDraftHash({ companyId: 'SYN-LE-1' })), '');
  equal(supplierAgreementsViewHash(hash, 'catalogue'), '#/supplier-agreements');
});

// Covers: 来处只认工作台那一张标签，地址里写别的页不照着去；没有来处时地址原样。
test('回程不认地址里随手写的页', () => {
  equal(supplierAgreementsReturnOf('#/supplier-agreements?tab=publish&back=operator-access'), null);
  equal(supplierAgreementsReturnOf('#/supplier-agreements?tab=publish'), null);
  equal(withSupplierAgreementsReturn('#/supplier-agreements?tab=publish', null), '#/supplier-agreements?tab=publish');
});

// Covers: 几份一起续签时清单放在地址上交过去；只有一份不必排队；写坏的那一份略过。
test('一起续签的几份从地址上读得回', () => {
  const items = [{ objectId: 'SYN-A1', version: 'v1' }, { objectId: 'SYN-A2', version: 'v3' }];
  const hash = withSupplierAgreementRenewals(agreementStartHash('renew', items[0]), items);
  deepEqual(supplierAgreementRenewalsOf(hash), items);
  deepEqual(supplierAgreementRenewalsOf(withSupplierAgreementRenewals(hash, [])), []);
  deepEqual(supplierAgreementRenewalsOf(withSupplierAgreementRenewals('#/supplier-agreements?tab=publish', items.slice(0, 1))), items.slice(0, 1));
  deepEqual(supplierAgreementRenewalsOf('#/supplier-agreements?renewals=SYN-A1,@v1,SYN-A2@v2'), [items[1]].map((i) => ({ ...i, version: 'v2' })));
});

// Covers: 有效期视图里拖定的截止日与定下的时刻读得回；不像日期的当没带；回目录时一并去掉，下次续签照旧按一年填。
test('拖定的续签截止日从地址上读得回', () => {
  const hash = withSupplierAgreementUntil(agreementStartHash('renew', { objectId: 'SYN-A1', version: 'v1' }), { day: '2027-09-30', asked: 1766400000000 });
  deepEqual(supplierAgreementsUntilOf(hash), { day: '2027-09-30', asked: 1766400000000 });
  equal(supplierAgreementsUntilOf(agreementStartHash('renew', { objectId: 'SYN-A1', version: 'v1' })), null);
  equal(supplierAgreementsUntilOf('#/supplier-agreements?tab=publish&until=soon'), null);
  equal(supplierAgreementsViewHash(hash, 'catalogue'), '#/supplier-agreements');
});
