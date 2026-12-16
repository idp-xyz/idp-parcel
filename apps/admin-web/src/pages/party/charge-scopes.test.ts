import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { CommercialPolicyListResponseBody, CustomerContractListResponseBody, ResolutionKeyListResponseBody } from './api';
import { chargeScopeHint, chargeScopesInUse } from './charge-scopes';

const contracts = {
  contracts: [
    { objectId: 'C1', version: 'v1', bindings: [{ chargeScope: 'SYN-FREIGHT' }] },
    { objectId: 'C1', version: 'v2', bindings: [{ chargeScope: 'SYN-FREIGHT' }, { chargeScope: 'SYN-DUTY' }] },
  ],
} as unknown as CustomerContractListResponseBody;
const controlPolicies = {
  kind: 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY',
  policies: [{ objectId: 'F1', content: { controls: [{ chargeScope: 'SYN-FREIGHT' }] } }, { objectId: 'F2' }],
} as unknown as CommercialPolicyListResponseBody;
const settlementPolicies = {
  kind: 'SETTLEMENT_POLICY',
  policies: [
    { objectId: 'S1', chargeScope: 'SYN-FREIGHT' },
    { objectId: 'S2', chargeScope: 'SYN-FREIGHT' },
  ],
} as unknown as CommercialPolicyListResponseBody;
const resolutionKeys = {
  keys: [
    {
      customerAccountId: 'A1',
      currentVersion: 2,
      versions: [
        { version: 3, settlement: { chargeScope: 'SYN-FREIGHT' } },
        { version: 2, settlement: { chargeScope: 'SYN-FREIGHT' } },
        { version: 1, settlement: { chargeScope: 'SYN-RETIRED' } },
      ],
    },
    { customerAccountId: 'A2', currentVersion: 1, versions: [{ version: 1 }] },
  ],
} as unknown as ResolutionKeyListResponseBody;

test('四处用着的费用范围合成一份，一个范围一项，同一对象的几版算一份，让位了的旧版不算', () => {
  deepEqual(chargeScopesInUse({ contracts, controlPolicies, settlementPolicies, resolutionKeys }), [
    { value: 'SYN-DUTY', label: '已用在客户合同 1 份' },
    { value: 'SYN-FREIGHT', label: '已用在客户合同 1 份、控制策略 1 份、结算政策 2 份、接单依据 1 份' },
  ]);
});

test('哪一本没读到就不计，全没读到就没有候选', () => {
  deepEqual(chargeScopesInUse({ settlementPolicies }), [{ value: 'SYN-FREIGHT', label: '已用在结算政策 2 份' }]);
  deepEqual(chargeScopesInUse({}), []);
});

test('写了别处没用过的范围时提醒核对，读不到候选时不冤枉人', () => {
  const options = chargeScopesInUse({ settlementPolicies });
  ok(chargeScopeHint('SYN-FRIEGHT', options).startsWith('别处还没有用这个费用范围'));
  equal(chargeScopeHint('SYN-FRIEGHT', []), chargeScopeHint('', []));
  ok(!chargeScopeHint('', options).startsWith('别处还没有'));
});
