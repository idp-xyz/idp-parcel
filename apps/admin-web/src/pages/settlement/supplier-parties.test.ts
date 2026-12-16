import { deepEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { supplierIdsOf, supplierPartyGroups } from './supplier-parties';

const parties = [{ partyId: 'SYN-CUSTOMER-1' }, { partyId: 'SYN-BROKER-1' }, { partyId: 'SYN-WAREHOUSE-1' }];

test('供应商排在前一组，其余往来单位仍可选；关系终止的供应商照算', () => {
  const suppliers = supplierIdsOf([
    { holderId: 'SYN-CUSTOMER-1', role: 'CUSTOMER' },
    { holderId: 'SYN-BROKER-1', role: 'SUPPLIER' },
  ]);
  deepEqual(supplierPartyGroups(parties, suppliers), [
    { label: '供应商', parties: [{ partyId: 'SYN-BROKER-1' }] },
    { label: '其他往来单位', parties: [{ partyId: 'SYN-CUSTOMER-1' }, { partyId: 'SYN-WAREHOUSE-1' }] },
  ]);
});

test('一家供应商都没有、或关系册读不到，只有一组', () => {
  deepEqual(supplierPartyGroups(parties, new Set()).map((group) => group.label), ['其他往来单位']);
  deepEqual(supplierPartyGroups(parties, null), [{ label: '往来单位', parties }]);
});
