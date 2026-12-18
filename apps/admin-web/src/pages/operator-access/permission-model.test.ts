import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { OperatorGrantRecord, OperatorRecord } from './api';
import { planGrantChecklist } from './grant-checklist';
import {
  grantHistory, currentBasis, revisionOf, revokeBlock, grantWarnings, permissionsFrom, mergeSelection,
  emptySelection, permissionMatches, grantTemplates, needsPreview,
} from './permission-model';

const now = new Date('2026-12-18T03:00:00Z');
const draft = { basis: '岗位调整', issuer: 'SYN-ISS', subject: 'SYN-TARGET' };
const base: OperatorGrantRecord = {
  grantId: 'SYN-G', capabilityFace: 'MASTER_DATA_AND_OPERATIONS_READ',
  effectiveStartsAt: '2026-01-01T00:00:00Z', recordedAt: '2026-01-01T00:00:00Z', basis: '系统初始化',
};
const selection = { ...emptySelection(), faces: [base.capabilityFace] };
const admin = { ...base, grantId: 'SYN-ADMIN', capabilityFace: 'OPERATOR_ACCESS_ADMINISTRATION' };
const pending = { ...base, grantId: 'SYN-PENDING', effectiveStartsAt: '2027-01-01T00:00:00Z' };
const decision = { ...base, grantId: 'SYN-D', capabilityFace: 'OPERATION_DECISION', decisionKind: 'MANUAL_REVIEW_COMPLETION' };
const visible = { ...base, grantId: 'SYN-V', capabilityFace: 'DATA_VISIBILITY', dataVisibility: { kind: 'WAREHOUSE', reference: '*' } };
const operator: OperatorRecord = { ...draft, recordedAt: base.recordedAt, grants: [admin, decision, visible], self: true };

test('临时授权必须限期，普通授权不能已过期，时间校验保留待生效安排', () => {
  const temporary = { ...draft, basis: '临时授权 · SYN-01' };
  equal(planGrantChecklist(selection, temporary, [], now).payloads.length, 0);
  equal(planGrantChecklist(selection, { ...temporary, effectiveEndsAt: pending.effectiveStartsAt }, [], now).payloads.length, 1);
  equal(planGrantChecklist(selection, { ...draft, effectiveStartsAt: base.effectiveStartsAt, effectiveEndsAt: now.toISOString() }, [], now).payloads.length, 0);
  equal(planGrantChecklist(selection, { ...draft, effectiveStartsAt: pending.effectiveStartsAt }, [], now).payloads.length, 1);
});

test('指定范围拒绝星号，整类授权与指定项互斥', () => {
  const all = { ...emptySelection(), allVisibilityKinds: ['WAREHOUSE'] };
  const one = { kind: 'WAREHOUSE', reference: 'SYN-SHA' };
  equal(planGrantChecklist({ ...selection, visibilities: [{ ...one, reference: ' * ' }] }, draft, [], now).payloads.length, 0);
  equal(planGrantChecklist({ ...all, visibilities: [one] }, draft, [], now).payloads.length, 0);
  equal(planGrantChecklist(all, draft, [], now).payloads[0].dataVisibility?.reference, '*');
  const narrow = { ...emptySelection(), visibilities: [one] };
  equal(planGrantChecklist(narrow, draft, [visible], now).payloads.length, 0);
  deepEqual(planGrantChecklist(narrow, draft, [visible], now, [visible]).payloads[0].dataVisibility, one);
  equal(planGrantChecklist({ ...emptySelection(), workScopes: [{ ...one, reference: '*' }] }, draft, [], now).payloads.length, 0);
});

test('原因更正可追溯，历史按操作人和批次合并，旧记录保持独立', () => {
  const event = { kind: 'GRANT' as const, batchId: 'SYN-1', issuer: 'SYN-I', subject: 'SYN-1', basis: base.basis, recordedAt: base.recordedAt, revision: 0 };
  const corrected: OperatorGrantRecord = { ...base, actions: [event, { ...event, kind: 'CORRECT', batchId: 'SYN-2', revision: 1, basis: '新员工入职', recordedAt: now.toISOString() }] };
  const groups = grantHistory([corrected, { ...decision, actions: [event] }, admin, visible]);
  equal(groups.length, 4);
  equal(groups[0].previous[0], base.basis);
  equal(groups.find((group) => group.batchId === 'SYN-1')?.grants.length, 2);
  equal(currentBasis(corrected), '新员工入职');
  equal(revisionOf(corrected), 1);
  equal(grantHistory([{ ...base, actions: [event] }, { ...decision, actions: [{ ...event, subject:'SYN-OTHER' }] }]).length, 2);
});

test('只禁用本人有效管理权和不可再撤的项，依赖缺失只提示，不自动增权', () => {
  ok(revokeBlock(admin, true, now));
  equal(revokeBlock(admin, false, now), '');
  equal(revokeBlock(pending, true, now), '');
  ok(revokeBlock({ ...base, revocation: { revokedAt: pending.effectiveStartsAt, basis: 'SYN' } }, true, now));
  ok(grantWarnings(operator.grants, [], [], now).some((w) => w.includes('数据查看')));
  ok(grantWarnings([base], [], [], now).some((w) => w.includes('范围')));
  ok(grantWarnings([base, decision, visible], [], [base], now).some((w) => w.includes('数据查看')));
  ok(grantWarnings([], [], [], now).length === 0);
  equal(needsPreview([base], [], false), false);
  for (const grant of [admin,visible]) equal(needsPreview([grant], [], false), true);
  equal(needsPreview([], [base], false), true);
});

test('岗位模板按产品词表筛选，复制不混入失效或未来授权，增量合并不改变原选择', () => {
  const presets = grantTemplates(['MANUAL_REVIEW_COMPLETION']);
  deepEqual(presets[0].selection.decisionKinds, ['MANUAL_REVIEW_COMPLETION']);
  const copied = permissionsFrom([...operator.grants, pending,
    { ...base, effectiveEndsAt: pending.effectiveStartsAt },
    { ...base, revocation: { basis: 'SYN', revokedAt: pending.effectiveStartsAt } }, { ...base, effectiveEndsAt: now.toISOString() }], now);
  deepEqual(copied.faces, [admin.capabilityFace]);
  deepEqual(copied.allVisibilityKinds, []);
  equal(planGrantChecklist(copied, draft, [], now).payloads.some((g) => g.dataVisibility?.reference === '*'), false);
  const concrete = { kind: 'WAREHOUSE', reference: 'SYN-WH' };
  deepEqual(permissionsFrom([{ ...visible, dataVisibility: concrete }], now).visibilities, [concrete]);
  const merged = mergeSelection(selection, copied);
  deepEqual(merged.faces, [base.capabilityFace, admin.capabilityFace]);
  deepEqual(mergeSelection(merged, copied), merged);
  ok(permissionMatches(decision, '人工复核'));
  ok(permissionMatches(decision, '客服受理'));
});
