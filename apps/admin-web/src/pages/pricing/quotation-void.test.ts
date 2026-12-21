import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { quotationCanVoid } from './quotation-void';

test('没答复也没作废过的都能作废，过期的也能；答复过或作废过的不能', () => {
  for (const reading of ['PENDING', 'NOT_YET_VALID', 'EXPIRED', 'REFERENCED_PRICE_WITHDRAWN']) equal(quotationCanVoid({ reading }), true);
  equal(quotationCanVoid({ reading: 'ACCEPTED', reply: {} }), false);
  equal(quotationCanVoid({ reading: 'REJECTED', reply: {} }), false);
  equal(quotationCanVoid({ reading: 'VOIDED', void: {} }), false);
  equal(quotationCanVoid({}), false);
});
