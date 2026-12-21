import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { quotationHash, quotationOf, quotationStatusHash, quotationStatusOf } from './quotation-address';

test('开着哪一条与状态筛选各占地址一格，互不覆盖，收起时不留空键', () => {
  const filtered = quotationStatusHash('#/quotation-sends?q=%E9%9D%92%E7%A6%BE', 'PENDING');
  const opened = quotationHash(filtered, 'QTS-1');
  equal(quotationOf(opened), 'QTS-1');
  equal(quotationStatusOf(opened), 'PENDING');
  equal(quotationHash(opened, null), filtered);
  equal(quotationStatusHash(filtered, ''), '#/quotation-sends?q=%E9%9D%92%E7%A6%BE');
  equal(quotationOf('#/quotation-sends'), null);
});
