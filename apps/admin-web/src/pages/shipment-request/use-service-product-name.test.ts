import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import type { ServiceProductRecord } from '../party/api';
import { serviceProductNameOf } from './use-service-product-name';

const product = (objectId: string, version: string, displayName?: string) =>
  ({ objectId, version, scope: 'SYN-SCOPE-01', ...(displayName ? { displayName } : {}) }) as ServiceProductRecord;

test('服务产品的名称只认标识逐字相同的版本，取登了名称的那一版', () => {
  const rows = [
    product('SYN-PROD-CN-SG-EXPRESS-PLUS', 'v1', '中新快递加急'),
    product('SYN-PROD-CN-SG-EXPRESS', 'v2'),
    product('SYN-PROD-CN-SG-EXPRESS', 'v1', '中新快递'),
  ];
  // 检索是包含匹配：标识更长的那一条也会命中，不能拿它的名称。
  equal(serviceProductNameOf(rows, 'SYN-PROD-CN-SG-EXPRESS'), '中新快递');
  equal(serviceProductNameOf(rows, 'SYN-PROD-CN-SG'), null);
  equal(serviceProductNameOf([product('SYN-PROD-01', 'v1')], 'SYN-PROD-01'), null);
});
