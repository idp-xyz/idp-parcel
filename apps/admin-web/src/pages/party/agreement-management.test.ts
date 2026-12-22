import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import type { PriceCardRecord } from '../pricing/api';
import type { SupplierAgreementRecord } from './api';
import {
  agreementChoices,
  agreementDue,
  agreementFacts,
  agreementPricing,
  agreementState,
  agreementTemplates,
  applyTemplate,
  checkPlan,
  draftRecord,
  newProfile,
  revisedDraft,
  versionToOpen,
  type AgreementDirectory,
} from './agreement-management';
import { supplierAgreementDraftFromRecord, supplierAgreementPayloadOf } from './supplier-agreement-form';
import type { PublicationDraftRecord } from './publication-draft-api';
import { draftDecisions } from './pending-publications';
const start = '2026-01-01T00:00:00Z';
const end = '2026-04-01T00:00:00Z';
const now = Date.parse('2026-03-01T00:00:00Z');
const card = { planId: 'P', planVersion: 'v1', direction: 'BUY', scope: 'CN', effectiveFrom: start, effectiveTo: end } as PriceCardRecord;
const record: SupplierAgreementRecord = {
  objectId: 'SA-A',
  version: 'v1',
  supplier: 'A',
  legalEntity: 'L',
  scope: 'CN',
  purchasePlan: 'P',
  status: 'EFFECTIVE',
  contentRegistered: true,
  effectiveStartsAt: start,
  effectiveEndsAt: end,
  publishedAt: start,
};
test('签约资格按主体、角色、方向和半开时间区间收窄', () => {
  const basis = { holderId: 'A', counterpartyId: 'B', role: 'SUPPLIER', status: 'EFFECTIVE', effectiveStartsAt: start, effectiveEndsAt: end };
  const data = {
    entities: [{ legalEntityId: 'L', partyId: 'B', effectiveFrom: start }],
    parties: ['A', 'B', 'C', 'D', 'E', 'F'].map((partyId) => ({ partyId, effectiveFrom: start })),
    relations: [
      basis,
      { ...basis, holderId: 'B' },
      { ...basis, holderId: 'C', role: 'CUSTOMER' },
      { ...basis, holderId: 'D', role: 'CARRIER_AGENT' },
      { ...basis, holderId: 'E', status: 'CANDIDATE' },
      { ...basis, holderId: 'F', counterpartyId: 'D' },
    ],
  } as AgreementDirectory;
  const pick = (date: number) => agreementChoices(data, date, now, 'L').suppliers.map((p) => p.partyId);
  assert.deepEqual(pick(Date.parse(start)), ['A', 'D']);
  assert.deepEqual(pick(Date.parse(end)), []);
  assert.deepEqual(pick(Date.parse(start) - 1), []);
  data.parties[1].deactivatedAt = new Date(now).toISOString();
  assert.deepEqual(pick(Date.parse(start)), []);
});
test('价格表不存在可后配，已登记的价卡逐项核对方向、范围、版本与有效期', () => {
  assert.equal(checkPlan('P', 'CN', now, []), '待配置价格表');
  assert.equal(checkPlan('P@v1', 'CN', now, [card]), '');
  for (const c of [
    { ...card, direction: 'SELL' },
    { ...card, scope: 'US' },
    { ...card, retiredAt: start },
    { ...card, selectionEndsAt: start },
    { ...card, planVersion: 'v3' },
  ])
    assert.ok(checkPlan('P@v1', 'CN', now, [c]));
  assert.ok(checkPlan('P', 'CN', Date.parse(end), [card]));
  assert.ok(checkPlan('P@', 'CN', now, [card]));
  assert.ok(checkPlan('P@v1@v2', 'CN', now, [card]));
});
test('生效、供应资格、实际计价条件分开判断，未约定与不计费不同', () => {
  assert.equal(agreementState(record, now), '已生效');
  assert.equal(agreementPricing(record, [card], now, false), '供应关系失效');
  assert.equal(agreementPricing(record, [], now, true), '待配置价格表');
  assert.equal(agreementPricing(record, [card], now, true), '未约定计费');
  assert.equal(agreementPricing({ ...record, chargeConditions: [{ reason: 'BOOKING', charged: false }] }, [card], now, true), '已选项目不计费');
});
test('提醒使用协议截止和旧版截止的较早时间，提前终止优先', () => {
  assert.ok(agreementDue({ ...record, selectionEndsAt: '2026-03-03T00:00:00Z' }, now));
  assert.equal(agreementState(record, Date.parse(end)), '已到期');
  assert.equal(agreementState({ ...record, events: [{ action: 'TERMINATED', actor: 'SYN', at: start }] }, now), '已终止');
  assert.equal(agreementState({ ...record, profile: { ...newProfile(), reminderDays: 0 } }, Date.parse(end) - 1), '已生效');
});
test('四类模板只预填约定，报关按票，仓储未约定，末端按件', () => {
  assert.deepEqual(
    agreementTemplates.map((t) => Object.values(applyTemplate(t, newProfile()).chargeConditions).filter(Boolean)),
    [['PER_SEGMENT'], ['PER_DECLARATION'], [], ['PER_PIECE']],
  );
});
test('续签不复制归档原件。退回后继续编辑保留同号同版，审批与发布动作收回', () => {
  const profile = {
    ...newProfile(),
    name: '合成协议',
    services: ['WAREHOUSING'],
    documents: [{ kind: 'CONTRACT' as const, fileName: 'SYN', sha256: 'a'.repeat(64), libraryIndex: 'SYN' }],
  };
  const body = { ...record, profile };
  const next = supplierAgreementDraftFromRecord(body);
  assert.equal(next.effectiveStartsAt, '');
  assert.equal(next.version, '');
  assert.deepEqual(next.profile?.documents, []);
  const draft = {
    ...record,
    kind: 'SUPPLIER_AGREEMENT',
    readable: true,
    status: 'PENDING_APPROVAL',
    returnReason: '请修正',
    content: { supplierAgreement: body },
  } as unknown as PublicationDraftRecord;
  assert.deepEqual(draftDecisions(draft), { approve: false, publish: false });
  const previous = draftRecord(draft)!;
  const same = revisedDraft(previous);
  assert.equal(same.version, 'v1');
  assert.equal(same.profile?.documents?.[0].libraryIndex, 'SYN');
  assert.equal(supplierAgreementPayloadOf(same).supplierAgreement?.profile?.name, '合成协议');
  assert.equal(agreementFacts(previous).采购价格表 === agreementFacts({ ...previous, purchasePlan: 'P@v1' }).采购价格表, false);
});

test('受控版本先于采购条款生效时，不提前显示可计价。附件类别同样参与版本比较', () => {
  const planned = { ...record, agreementEffectiveStartsAt: '2026-03-02T00:00:00Z' };
  assert.equal(agreementState(planned, now), '待生效');
  assert.equal(agreementPricing(planned, [card], now, true), '未生效或已结束');
  const document = { kind: 'QUOTE' as const, fileName: 'SYN.pdf', libraryIndex: 'SYN', sha256: 'a'.repeat(64) };
  const a = agreementFacts({ ...record, profile: { ...newProfile(), documents: [document] } });
  const b = agreementFacts({ ...record, profile: { ...newProfile(), documents: [{ ...document, kind: 'CONTRACT' }] } });
  assert.equal(a.凭证附件 === b.凭证附件, false);
});

test('两条前后相接的已批准供应关系分别覆盖起点和当前', () => {
  const data = {
    entities: [{ legalEntityId: 'L', partyId: 'B', effectiveFrom: start }],
    parties: ['A', 'B'].map((partyId) => ({ partyId, effectiveFrom: start })),
    relations: [
      { holderId: 'A', counterpartyId: 'B', role: 'SUPPLIER', effectiveStartsAt: start, endedAt: '2026-02-01T00:00:00Z', status: 'EXPIRED' },
      { holderId: 'A', counterpartyId: 'B', role: 'SUPPLIER', effectiveStartsAt: '2026-02-01T00:00:00Z', status: 'EFFECTIVE' },
    ],
  } as AgreementDirectory;
  assert.equal(agreementChoices(data, Date.parse(start), now, 'L').suppliers.length, 1);
});

test('即将到期不从生效协议里扣除', () => {
  const expiring = { ...record, selectionEndsAt: '2026-03-03T00:00:00Z' };
  assert.equal(agreementState(expiring, now), '已生效');
  assert.equal(agreementDue(expiring, now), true);
});

// Covers: 「最近打开」只记得协议编号——在用的那一版优先于后来才生效的续签，都不在用时看最近发布的，别的协议不算。
test('只说了编号时先看在用的那一版', () => {
  const version = (v: string, more: Partial<SupplierAgreementRecord>) => ({ ...record, objectId: 'SYN-A1', version: v, ...more }) as SupplierAgreementRecord;
  const current = version('v1', { publishedAt: '2026-01-01T00:00:00Z' });
  const upcoming = version('v2', { publishedAt: '2026-02-20T00:00:00Z', effectiveStartsAt: '2027-01-01T00:00:00Z', agreementEffectiveStartsAt: '2027-01-01T00:00:00Z', effectiveEndsAt: undefined, agreementEffectiveEndsAt: undefined, selectionEndsAt: undefined });
  assert.equal(agreementState(current, now), '已生效');
  assert.equal(agreementState(upcoming, now), '待生效');
  assert.equal(versionToOpen([upcoming, current], 'SYN-A1', now)?.version, 'v1');
  const retired = [version('v1', { status: 'RETIRED' }), version('v2', { status: 'RETIRED', publishedAt: '2026-02-20T00:00:00Z' })];
  assert.equal(versionToOpen(retired, 'SYN-A1', now)?.version, 'v2');
  assert.equal(versionToOpen([current], 'SYN-A2', now), undefined);
});
test('原条款换序并省略零运费返还时，续签没有变化', () => {
  const t = {
    claimLimits: [{ startsFrom: 'SERVICE', noticeDays: 2, claimDays: 15, calendar: 'NATURAL-DAYS:Asia/Shanghai', countsWhen: 'SENT' }],
    compensations: [{ basis: 'PROVEN_VALUE', ratioBasisPoints: 10000, currency: 'CNY', parcelCapMinor: 30000, freightRefundBasisPoints: 0 }],
  };
  const base = { ...record, liability: t };
  const changed = supplierAgreementPayloadOf(
    supplierAgreementDraftFromRecord(base, () => 2),
    'UTC',
    () => 2,
  ).supplierAgreement!;
  assert.equal(agreementFacts(base).责任与索赔条款, agreementFacts({ ...base, liability: changed.liability }).责任与索赔条款);
});
