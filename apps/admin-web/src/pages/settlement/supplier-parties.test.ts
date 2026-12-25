import { deepEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { supplierIdsOf } from './supplier-parties';

test('持有供应商角色的才算供应商；同一家既是客户又是供应商的也算', () => {
  const suppliers = supplierIdsOf([
    { holderId: 'SYN-CUSTOMER-1', role: 'CUSTOMER' },
    { holderId: 'SYN-BROKER-1', role: 'SUPPLIER' },
    { holderId: 'SYN-CUSTOMER-2', role: 'CUSTOMER' },
    { holderId: 'SYN-CUSTOMER-2', role: 'SUPPLIER' },
  ]);
  deepEqual([...suppliers], ['SYN-BROKER-1', 'SYN-CUSTOMER-2']);
});
