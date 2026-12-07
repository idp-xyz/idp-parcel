import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import {
  emptyResolutionKeyDraft,
  requiredBaseOptions,
  requiredBasesText,
  resolutionKeyDirty,
  resolutionKeyGaps,
  resolutionKeyPayload,
  resolutionKeySettlementText,
  withRequiredBase,
  type ResolutionKeyDraft,
} from './resolution-key-form';

const zone = 'Asia/Shanghai';

function filled(): ResolutionKeyDraft {
  let draft: ResolutionKeyDraft = {
    ...emptyResolutionKeyDraft(),
    customerAccountId: ' SYN-ACCT-01 ',
    scope: 'SYN-SCOPE',
    legalEntity: 'SYN-LE-01',
    anchorPolicyVersion: 'SYN-ANCHOR-01',
    anchorAt: '2026-01-04T00:00:00',
  };
  draft = withRequiredBase(draft, 'SETTLEMENT_POLICY', true);
  draft = withRequiredBase(draft, 'SERVICE_PRODUCT', true);
  return { ...draft, counterparty: 'SYN-PARTY-01', chargeScope: 'SYN-CHARGE', currency: 'CNY' };
}

test('必需依据的候选不含商业价格政策，勾选结果按候选次序排', () => {
  equal(requiredBaseOptions.some((option) => (option.value as string) === 'PRICE_RULE'), false);
  deepEqual(filled().requiredBases, ['SERVICE_PRODUCT', 'SETTLEMENT_POLICY']);
  deepEqual(withRequiredBase(filled(), 'SERVICE_PRODUCT', false).requiredBases, ['SETTLEMENT_POLICY']);
});

test('空表单逐格报缺；勾了结算政策没勾客户合同要说清为什么', () => {
  deepEqual(
    resolutionKeyGaps(emptyResolutionKeyDraft(), zone).map((gap) => gap.path),
    ['customerAccountId', 'scope', 'legalEntity', 'anchorPolicyVersion', 'anchorAt', 'requiredBases'],
  );
  const gaps = resolutionKeyGaps(filled(), zone);
  equal(gaps.length, 1);
  equal(gaps[0].path, 'requiredBases');
  equal(gaps[0].text.includes('客户合同'), true);
  equal(resolutionKeyPayload(filled(), zone), null);
});

test('载荷把锚点换成 UTC 时刻，只在勾了结算政策时带结算节，信用节没勾就不带', () => {
  const draft = { ...withRequiredBase(filled(), 'CUSTOMER_CONTRACT', true), creditLevel: '填过又不要了' };
  deepEqual(resolutionKeyPayload(draft, zone), {
    customerAccountId: 'SYN-ACCT-01',
    scope: 'SYN-SCOPE',
    legalEntity: 'SYN-LE-01',
    anchorPolicyVersion: 'SYN-ANCHOR-01',
    anchorAt: '2026-01-03T16:00:00Z',
    requiredBases: ['SERVICE_PRODUCT', 'CUSTOMER_CONTRACT', 'SETTLEMENT_POLICY'],
    settlement: { counterparty: 'SYN-PARTY-01', chargeScope: 'SYN-CHARGE', currency: 'CNY' },
  });
  const withoutSettlement = resolutionKeyPayload(withRequiredBase(draft, 'SETTLEMENT_POLICY', false), zone);
  equal(withoutSettlement !== null && 'settlement' in withoutSettlement, false);
});

test('勾了信用政策要两维都填', () => {
  const draft = withRequiredBase(withRequiredBase(filled(), 'CUSTOMER_CONTRACT', true), 'CREDIT_POLICY', true);
  deepEqual(
    resolutionKeyGaps(draft, zone).map((gap) => gap.path),
    ['creditLevel', 'creditChargeType'],
  );
});

test('列表格：依据按中文名，没登结算节读作不要结算依据；空表单不算有输入', () => {
  equal(requiredBasesText(['SERVICE_PRODUCT', 'CUSTOMER_SERVICE_RULE']), '服务产品、客户服务规则');
  const key = {
    customerAccountId: 'A',
    scope: 'S',
    legalEntity: 'L',
    anchorPolicyVersion: 'P',
    anchorAt: '2026-01-03T16:00:00Z',
    requiredBases: ['SERVICE_PRODUCT'],
    registeredAt: '2026-01-03T16:00:00Z',
  };
  equal(resolutionKeySettlementText(key), '不要结算依据');
  equal(resolutionKeySettlementText({ ...key, settlement: { counterparty: 'P1', chargeScope: 'C', currency: 'CNY' } }), 'P1 · C · CNY');
  equal(resolutionKeyDirty(emptyResolutionKeyDraft()), false);
  equal(resolutionKeyDirty(filled()), true);
});
