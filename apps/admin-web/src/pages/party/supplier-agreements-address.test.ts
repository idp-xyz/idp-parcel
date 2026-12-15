import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import {
  supplierAgreementForSupplierHash,
  supplierAgreementsSupplierOf,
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
