import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { ResolutionKeyRecord, ResolutionKeyVersionRecord } from './api';
import { formatInstant } from '../moment';
import {
  currentResolutionKey,
  emptyResolutionKeyDraft,
  latestResolutionKey,
  pendingResolutionKey,
  requiredBaseOptions,
  requiredBasesText,
  resolutionKeyCreditText,
  resolutionKeyDirty,
  resolutionKeyDraftForAccount,
  resolutionKeyDraftOf,
  resolutionKeyGaps,
  resolutionKeyHistory,
  resolutionKeyPayload,
  resolutionKeyPeriodText,
  resolutionKeyStanding,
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
  };
  draft = withRequiredBase(draft, 'SETTLEMENT_POLICY', true);
  draft = withRequiredBase(draft, 'SERVICE_PRODUCT', true);
  return { ...draft, counterparty: 'SYN-PARTY-01', chargeScope: 'SYN-CHARGE', currency: 'CNY' };
}

function version(number: number, over: Partial<ResolutionKeyVersionRecord> = {}): ResolutionKeyVersionRecord {
  return {
    version: number,
    registeredAt: '2026-01-03T16:00:00Z',
    scope: `SYN-SCOPE-${number}`,
    legalEntity: 'SYN-LE-01',
    requiredBases: ['SERVICE_PRODUCT'],
    ...over,
  };
}

test('依据的候选不含商业价格政策，勾选结果按候选次序排', () => {
  equal(requiredBaseOptions.some((option) => (option.value as string) === 'PRICE_RULE'), false);
  deepEqual(filled().requiredBases, ['SERVICE_PRODUCT', 'SETTLEMENT_POLICY']);
  deepEqual(withRequiredBase(filled(), 'SERVICE_PRODUCT', false).requiredBases, ['SETTLEMENT_POLICY']);
});

test('空表单逐格报缺；勾了结算政策没勾客户合同要说清为什么', () => {
  deepEqual(
    resolutionKeyGaps(emptyResolutionKeyDraft(), zone).map((gap) => gap.path),
    ['customerAccountId', 'legalEntity', 'scope', 'requiredBases'],
  );
  const gaps = resolutionKeyGaps(filled(), zone);
  equal(gaps.length, 1);
  equal(gaps[0].path, 'requiredBases');
  equal(gaps[0].text.includes('客户合同'), true);
  equal(resolutionKeyPayload(filled(), zone), null);
});

test('第一版不带在哪一版上改、也不带起用时刻；只在勾了结算政策时带结算节，信用节没勾就不带', () => {
  const draft: ResolutionKeyDraft = {
    ...withRequiredBase(filled(), 'CUSTOMER_CONTRACT', true),
    creditLevel: '填过又不要了',
    starts: 'at',
    startsAt: '2026-01-04T00:00:00',
  };
  deepEqual(resolutionKeyPayload(draft, zone), {
    customerAccountId: 'SYN-ACCT-01',
    scope: 'SYN-SCOPE',
    legalEntity: 'SYN-LE-01',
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

const record: ResolutionKeyRecord = {
  customerAccountId: 'SYN-ACCT-01',
  currentVersion: 2,
  versions: [
    version(3, {
      effectiveFrom: '2026-12-31T16:00:00Z',
      requiredBases: ['SETTLEMENT_POLICY', 'CUSTOMER_CONTRACT'],
      settlement: { counterparty: 'SYN-PARTY-01', chargeScope: 'SYN-CHARGE', currency: 'CNY' },
    }),
    version(2, { effectiveFrom: '2026-06-30T16:00:00Z' }),
    version(1),
  ],
};

// Covers: 改接单依据是在最新一版上登新的一版。预填抄最新一版（不是此刻在用的那一版），起用时刻不抄。
test('改的时候带出最新一版的内容，载荷说在哪一版上改；从现在起不送时刻，指定时刻换成 UTC', () => {
  const draft = resolutionKeyDraftOf(record);
  equal(draft.baseVersion, 3);
  equal(draft.scope, 'SYN-SCOPE-3');
  deepEqual(draft.requiredBases, ['CUSTOMER_CONTRACT', 'SETTLEMENT_POLICY']);
  equal(draft.startsAt, '');
  const now = resolutionKeyPayload(draft, zone);
  equal(now?.baseVersion, 3);
  equal(now !== null && 'effectiveFrom' in now, false);
  deepEqual(
    resolutionKeyGaps({ ...draft, starts: 'at' }, zone).map((gap) => gap.path),
    ['startsAt'],
  );
  equal(resolutionKeyPayload({ ...draft, starts: 'at', startsAt: '2027-01-04T00:00:00' }, zone)?.effectiveFrom, '2027-01-03T16:00:00Z');
});

test('换账户：登过的带出它的最新一版；没登过的留着自己填的，从别的账户带出来的不留', () => {
  equal(resolutionKeyDraftForAccount(filled(), 'SYN-ACCT-01', [record]).scope, 'SYN-SCOPE-3');
  const typed = resolutionKeyDraftForAccount(filled(), 'SYN-ACCT-02', [record]);
  equal(typed.customerAccountId, 'SYN-ACCT-02');
  equal(typed.scope, 'SYN-SCOPE');
  deepEqual(resolutionKeyDraftForAccount(resolutionKeyDraftOf(record), 'SYN-ACCT-02', [record]), {
    ...emptyResolutionKeyDraft(),
    customerAccountId: 'SYN-ACCT-02',
  });
});

test('空表单、从已登的一版带出来没改的都不算有输入', () => {
  equal(resolutionKeyDirty(emptyResolutionKeyDraft()), false);
  // 从往来单位带着账户与公司打开的，一格没动也不算；动了才算。
  const carried = { ...emptyResolutionKeyDraft(), customerAccountId: 'SYN-ACCT-02', legalEntity: 'SYN-LE-01' };
  equal(resolutionKeyDirty(carried, [], carried), false);
  equal(resolutionKeyDirty({ ...carried, scope: 'SYN-SCOPE-1' }, [], carried), true);
  equal(resolutionKeyDirty(filled()), true);
  equal(resolutionKeyDirty(resolutionKeyDraftOf(record), [record]), false);
  equal(resolutionKeyDirty({ ...resolutionKeyDraftOf(record), scope: 'SYN-OTHER' }, [record]), true);
});

// Covers: 同一时刻起用了几版取版本号最大的，所以一版管到后面任何一版起用为止；起用得不比后面早的一版没有用上过。
test('每一版管哪段时间提交的委托，此刻算哪一版', () => {
  const [third, second, first] = record.versions as [ResolutionKeyVersionRecord, ResolutionKeyVersionRecord, ResolutionKeyVersionRecord];
  equal(resolutionKeyPeriodText(record, first), `${formatInstant('2026-06-30T16:00:00Z')} 之前提交的委托`);
  equal(resolutionKeyPeriodText({ ...record, currentVersion: 1, versions: [first] }, first), '所有委托');
  equal(resolutionKeyPeriodText(record, second), `${formatInstant('2026-06-30T16:00:00Z')} 到 ${formatInstant('2026-12-31T16:00:00Z')} 提交的委托`);
  equal(resolutionKeyPeriodText(record, third), `${formatInstant('2026-12-31T16:00:00Z')} 起提交的委托`);
  deepEqual(record.versions.map((row) => resolutionKeyStanding(record, row)), ['REGISTERED', 'EFFECTIVE', 'SUPERSEDED']);
  equal(latestResolutionKey(record)?.version, 3);
  equal(currentResolutionKey(record)?.version, 2);
  equal(pendingResolutionKey(record)?.version, 3);

  const overtaken: ResolutionKeyRecord = {
    ...record,
    currentVersion: 1,
    versions: [version(3, { effectiveFrom: '2027-01-01T00:00:00Z' }), version(2, { effectiveFrom: '2027-02-01T00:00:00Z' }), version(1)],
  };
  equal(resolutionKeyPeriodText(overtaken, overtaken.versions[1]!), '没有用上过，第 3 版起用得更早');
  equal(pendingResolutionKey(overtaken)?.version, 3);
  equal(pendingResolutionKey({ ...record, currentVersion: 3 }), null);
});

test('版本历史新的在前，每版带登记那一句；列表格的依据按中文名', () => {
  deepEqual(
    resolutionKeyHistory(record, (row) => `登记 ${row.version}`).map((entry) => [entry.version, entry.label, entry.status, entry.note]),
    [
      ['3', '第 3 版', 'REGISTERED', '登记 3'],
      ['2', '第 2 版', 'EFFECTIVE', '登记 2'],
      ['1', '第 1 版', 'SUPERSEDED', '登记 1'],
    ],
  );
  equal(requiredBasesText(['SERVICE_PRODUCT', 'CUSTOMER_SERVICE_RULE']), '服务产品、客户服务规则');
  equal(resolutionKeyCreditText(version(1)), '不看信用政策');
  equal(resolutionKeyCreditText(version(1, { credit: { level: 'SYN-LEVEL', chargeType: 'SYN-TYPE' } })), 'SYN-LEVEL · SYN-TYPE');
});
