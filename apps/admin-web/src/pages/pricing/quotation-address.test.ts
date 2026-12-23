// Covers: 「报价发出」带着要看的、要办的过来时怎么认；认下以后只留检索词。
import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { quotationAskOf, quotationHash, quotationPlainHash, sendQuotationHash } from './quotation-address';

test('打开一条报价、带着售价卡或客户过来报价，各认各的', () => {
  deepEqual(quotationAskOf(quotationHash('QTS-1')), { open: 'quotation', id: 'QTS-1' });
  deepEqual(quotationAskOf(sendQuotationHash({ card: 'SYN-SELL@v1' })), { open: 'send', card: 'SYN-SELL@v1', customer: '' });
  deepEqual(quotationAskOf(sendQuotationHash({ customer: 'SYN-CUS-1' })), { open: 'send', card: '', customer: 'SYN-CUS-1' });
  equal(quotationAskOf('#/quotation-sends'), null);
  equal(quotationAskOf('#/quotation-sends?status=PENDING&q=SYN'), null, '以前收藏过的状态筛选不再认，照样打开这一页');
});

test('认下以后地址只留检索词', () => {
  equal(quotationPlainHash('#/quotation-sends?q=SYN&quotation=QTS-1'), '#/quotation-sends?q=SYN');
  equal(quotationPlainHash(sendQuotationHash({ card: 'SYN-SELL@v1', customer: 'SYN-CUS-1' })), '#/quotation-sends');
});
