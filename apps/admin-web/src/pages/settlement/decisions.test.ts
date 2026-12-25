import { match } from 'node:assert/strict';
import { test } from 'node:test';
import { settlementDecisionEndpoints } from './decisions';

test('账务的每个运营决定口都有路径', () => {
  for (const path of Object.values(settlementDecisionEndpoints)) match(path, /^\/settlement-[a-z-]+$/);
});
