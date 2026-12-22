import { agreementInstant } from './agreement-period';
import { approvalLabel, draftFacts } from './pending-publications';
import { emptySupplierAgreementDraft, supplierAgreementPayloadOf } from './supplier-agreement-form';
import type { PublicationDraftRecord } from './publication-draft-api';
import { chargeSummary } from './agreement-terms';
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import type { SupplierAgreementRecord } from './api';
import { deferredPlan, renewalDates, scopeCandidates, renewalIssue, releaseNotice } from './agreement-options';
import { afterLastDay, annualEnd, endLabel, periodText, localClock, lastDay } from './agreement-period';
import { liabilityKey, planBrief } from './agreement-terms';
import { wallTimeToRfc3339 } from '../moment';

const r = {
  objectId: 'SYN-SA',
  version: 'v1',
  legalEntity: 'SYN-B',
  supplier: 'SYN-S',
  scope: 'SYN-C',
  status: 'EFFECTIVE',
  contentRegistered: true,
  effectiveStartsAt: '2026-01-01T00:00:00Z',
  effectiveEndsAt: '2027-01-15T16:00:00Z',
  purchasePlan: 'BUY-SYN-SA@v1',
  publishedAt: '2026-01-01T00:00:00Z',
} satisfies SupplierAgreementRecord;
test('午夜截止的日期按显示时区含末日，非午夜保留精确时分秒', () => {
  assert.equal(endLabel(r.effectiveEndsAt, 'Asia/Shanghai'), '2027-01-15');
  assert.equal(endLabel(r.effectiveEndsAt, 'UTC'), '2027-01-15 16:00:00 前');
  assert.equal(endLabel(undefined), '长期有效');
  assert.equal(periodText('2026-12-21T16:00:00Z', r.effectiveEndsAt, 'Asia/Shanghai'), '2026-12-22 至 2027-01-15（含）');
  assert.equal(wallTimeToRfc3339(afterLastDay('2027-01-15'), 'Asia/Shanghai')?.slice(0, 19), '2027-01-15T16:00:00');
});
test('自然日换算覆盖闰年、换年、夏令时与无效日期', () => {
  assert.equal(afterLastDay('2027-12-31'), '2028-01-01T00:00:00');
  assert.equal(afterLastDay('2027-02-29'), '');
  assert.equal(annualEnd('2028-02-29T00:00:00'), '2029-03-01T00:00:00');
  for (const d of ['2026-03-08', '2026-11-01']) {
    const zone = 'America/New_York';
    assert.equal(lastDay(localClock(wallTimeToRfc3339(afterLastDay(d), zone)!, zone)), d);
  }
});
test('续签按上一版截止衔接，提前终止、待审、长期或历史版本不能批量续签', () => {
  const at = new Date('2026-12-21T07:00:00Z');
  assert.deepEqual(renewalDates(r, at, 'Asia/Shanghai'), { effectiveStartsAt: '2027-01-16T00:00:00', effectiveEndsAt: '2028-01-16T00:00:00' });
  assert.equal(renewalDates(r, at, 'Asia/Shanghai', '2027-09-30').effectiveEndsAt, '2027-10-01T00:00:00');
  // 早于起点、写坏了的截止日不采用，照旧按一年。
  for (const until of ['2027-01-10', '2027-02-30', '']) assert.equal(renewalDates(r, at, 'Asia/Shanghai', until).effectiveEndsAt, '2028-01-16T00:00:00');
  assert.equal(renewalIssue(r, [r], new Set(), +at), '');
  assert.ok(renewalIssue(r, [r], new Set([r.objectId]), +at));
  assert.ok(renewalIssue({ ...r, events: [{ action: 'TERMINATED', at: r.publishedAt, actor: 'SYN' }] }, [r], new Set(), +at));
  assert.ok(renewalIssue({ ...r, effectiveEndsAt: undefined }, [r], new Set(), +at));
  assert.ok(renewalIssue(r, [r, { ...r, version: 'v2', publishedAt: at.toISOString() }], new Set(), +at));
});
test('已有范围按签约主体和供应商推荐，重名、无历史和多候选不猜测', () => {
  const scopes = ['SYN-C', 'SYN-O', 'SYN-N'].map((scope) => ({ name: 'SYN', scope }));
  const records = [r, { ...r, scope: 'SYN-O', legalEntity: 'SYN-OTHER' }];
  const pick = scopeCandidates(scopes, records, r.legalEntity, r.supplier, [], '');
  assert.deepEqual(
    pick.choices.map((c) => c.scope),
    ['SYN-C', 'SYN-N'],
  );
  assert.equal(pick.recommended, 'SYN-C');
  assert.equal(scopeCandidates(scopes, [...records, { ...r, scope: 'SYN-N' }], r.legalEntity, r.supplier, [], '').recommended, '');
});
test('后配价格不误用已有协议或锁定方案，真实限额变化必须进入差异', () => {
  assert.equal(deferredPlan('SYN-SA', [r], []), 'BUY-SYN-SA-2');
  assert.equal(deferredPlan('', [], []), '');
  assert.equal(planBrief(['P@v1', 'B@v2']), '锁价 · 2 张');
  const item = { claimKind: 'LOSS', basis: 'PROVEN_VALUE', ratioBasisPoints: 10000, parcelCapMinor: 10000 };
  assert.equal(liabilityKey({ compensations: [item] }) === liabilityKey({ compensations: [{ ...item, parcelCapMinor: 9999 }] }), false);
});

test('精确时刻保留秒以下精度，跨午夜的截止当日仍有效', () => {
  const instant = '2027-01-15T16:00:00.123456Z';
  const wall = localClock(instant, 'Asia/Shanghai');
  assert.equal(agreementInstant(wall, 'Asia/Shanghai'), instant);
  assert.equal(lastDay(wall), '2027-01-16');
  assert.equal(agreementInstant('2026-10-01T10:00:00.12.345', 'UTC'), null);
  const dto = supplierAgreementPayloadOf({ ...emptySupplierAgreementDraft(), effectiveEndsAt: wall }, 'Asia/Shanghai');
  assert.equal(dto.supplierAgreement?.effectiveEndsAt, instant);
  assert.equal(dto.effectiveEndsAt, instant);
});
test('审批显示相同的含末日有效期，退回状态优先，批准仍待发布', () => {
  const item = {
    ...r,
    kind: 'SUPPLIER_AGREEMENT',
    status: 'APPROVED',
    submittedAt: r.publishedAt,
    submitter: 'SYN',
    references: [],
  } as unknown as PublicationDraftRecord;
  assert.equal(approvalLabel(item), '已批准待发布');
  assert.equal(approvalLabel({ ...item, returnReason: 'SYN' }), '已退回');
  assert.equal(approvalLabel({ status: 'PENDING_APPROVAL' }), '待审批');
  assert.match(draftFacts(item, 'Asia/Shanghai').find((f) => f.label === '有效期')!.value, /2027-01-15（含）$/);
});
test('按仓储清单核对、未约定和明确不计费分别展示', () => {
  assert.equal(chargeSummary({ profile: { name: 'SYN', services: ['WAREHOUSING'], reminderDays: 0 } }), '按仓储清单核对');
  assert.equal(chargeSummary({}), '未约定自动计费');
  assert.match(chargeSummary({ chargeConditions: [{ reason: 'BOOKING', charged: false }] }), /不计费/);
});

test('已批准稿在生效日之前提示手动发布，到界后仅保留必需凭证提示', () => {
  const at = '2027-01-15T16:00:00Z';
  const before = Date.parse(at) - 1;
  assert.equal(releaseNotice(at, before, false, 'Asia/Shanghai'), '2027-01-16 起可手动发布');
  assert.match(releaseNotice(at, before, true, 'Asia/Shanghai'), /登记签署凭证/);
  assert.equal(releaseNotice(at, before + 1, true, 'Asia/Shanghai'), '发布前请登记签署凭证');
  assert.equal(releaseNotice(at, before + 1, false, 'Asia/Shanghai'), '');
});
