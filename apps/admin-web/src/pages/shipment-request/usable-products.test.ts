import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import type { ApiResult } from '../catalogue-api';
import type { AcceptanceCheckListResponseBody, AcceptanceCheckResultRecord } from '../party/api';
import { productChoicesOf, unusableText } from './usable-products';

const result = (serviceProduct: string | undefined, more: Partial<AcceptanceCheckResultRecord> = {}): AcceptanceCheckResultRecord => ({
  serviceProduct,
  resolution: 'UNIQUELY_RESOLVED',
  adopted: [],
  missing: [],
  conflicting: [],
  awaitingContract: [],
  ...more,
});
const outside: Partial<AcceptanceCheckResultRecord> = { resolution: 'NO_APPLICABLE_BASIS', reason: 'CONTRACT_EXCLUDES_SERVICE_PRODUCT', missing: ['CUSTOMER_CONTRACT'], awaitingContract: ['ACCEPTANCE_RULE_PACKAGE'] };
const noRules: Partial<AcceptanceCheckResultRecord> = { resolution: 'NO_APPLICABLE_BASIS', missing: ['ACCEPTANCE_RULE_PACKAGE'] };
const answered = (...results: AcceptanceCheckResultRecord[]): ApiResult<AcceptanceCheckListResponseBody> => ({
  kind: 'outcome',
  status: 200,
  body: { outcome: 'ACCEPTANCE_CHECKS_LISTED', checkedAt: '2026-12-23T00:00:00Z', checks: [{ customerAccountId: 'SYN-AC1', keyVersion: 1, results }] },
});
const whyOf = (choices: ReturnType<typeof productChoicesOf>) => (choices.kind === 'type' ? choices.why : choices.kind);

test('没选客户、还在核对时没得选；选了客户只从接得了的里挑，用不了的说清缘故', () => {
  equal(productChoicesOf('', null).kind, 'noCustomer');
  equal(productChoicesOf('SYN-AC1', null).kind, 'reading');
  deepEqual(productChoicesOf('SYN-AC1', answered(result('SYN-A'), result('SYN-B', outside), result('SYN-C', noRules), result('SYN-D'))), {
    kind: 'pick',
    usable: ['SYN-A', 'SYN-D'],
    unusable: [
      { products: ['SYN-B'], why: '合同里没有' },
      { products: ['SYN-C'], why: '缺接单规则包' },
    ],
  });
});

test('没有得选时退回手填，缘故各说各的', () => {
  match(whyOf(productChoicesOf('SYN-AC1', { kind: 'transport', message: '断了' })), /没读到/);
  match(whyOf(productChoicesOf('SYN-AC2', answered(result('SYN-A')))), /还没登接单依据/);
  match(whyOf(productChoicesOf('SYN-AC1', answered(result('SYN-B', outside), result('SYN-C', noRules)))), /没有能用的产品（合同里没有；缺接单规则包）/);
  match(whyOf(productChoicesOf('SYN-AC1', answered(result(undefined)))), /不分产品/);
  match(whyOf(productChoicesOf('SYN-AC1', answered(result(undefined, noRules)))), /接不了单（缺接单规则包）/);
});

test('用不了的产品多时只点前几个的名', () => {
  equal(unusableText([{ products: ['A', 'B', 'C', 'D'], why: '合同里没有' }, { products: ['E'], why: '缺接单规则包' }], (id) => `产品${id}`), '产品A、产品B、产品C 等 4 个：合同里没有；产品E：缺接单规则包');
});
