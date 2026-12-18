import { test } from 'node:test';
import { deepEqual, equal, notEqual } from 'node:assert/strict';
import { createGrantNumbering, grantBasis, grantReasons, heldGrantLines, isGrantRecorded, planGrantChecklist } from './grant-checklist';
import type { OperatorGrantRecord } from './api';

const now = new Date('2026-11-27T08:00:00Z');
const draft = {
  basis: '岗位调整',
  effectiveStartsAt: '2026-11-27T00:00:00Z',
  issuer: 'http://iss',
  subject: 'sub',
};

function grant(partial: Partial<OperatorGrantRecord> & Pick<OperatorGrantRecord, 'grantId' | 'capabilityFace'>): OperatorGrantRecord {
  return {
    effectiveStartsAt: '2026-01-01T00:00:00Z',
    basis: 'SYN-OLD',
    recordedAt: '2026-01-01T00:00:00Z',
    ...partial,
  };
}

test('必须选择授权原因，补充说明可选', () => {
  deepEqual(grantReasons, ['系统初始化', '新员工入职', '岗位调整', '临时授权', '其他']);
  equal(grantBasis({ reason: '', note: '审批单' }), '');
  equal(grantBasis({ reason: '   ', note: '审批单' }), '');
  for (const reason of grantReasons) equal(grantBasis({ reason, note: '  ' }), reason);
  equal(grantBasis({ reason: '其他', note: '  项目支援  ' }), '其他 · 项目支援');
});

test('首次登记和原样重试都能确认授权，内容冲突不能当作成功', () => {
  equal(isGrantRecorded('RECORDED'), true);
  equal(isGrantRecorded('ALREADY_REGISTERED'), true);
  equal(isGrantRecorded('CONTENT_CONFLICT'), false);
});

test('批量授权共用原因，每笔自动编号，重试沿用原号', () => {
  const plan = planGrantChecklist(
    { faces: ['REGISTRY_CONFIGURATION_WRITE', 'MASTER_DATA_AND_OPERATIONS_READ'], decisionKinds: [], workScopes: [] },
    draft,
    [],
    now,
  );
  equal(plan.problem, null);
  const numberGrant = createGrantNumbering();
  const [write, read] = plan.payloads.map(numberGrant);
  equal(write.basis, '岗位调整');
  equal(read.basis, '岗位调整');
  notEqual(write.grantId.trim(), '');
  notEqual(write.grantId, read.grantId);
  equal(numberGrant({ ...plan.payloads[0] }).grantId, write.grantId);
  notEqual(createGrantNumbering()(plan.payloads[0]).grantId, write.grantId);
  notEqual(numberGrant({ ...plan.payloads[0], subject: 'another' }).grantId, write.grantId);
  equal(plan.payloads[0].decisionKind, undefined);
});

test('运营决定与作业范围带上细分，不带细分的那两格被丢掉', () => {
  const plan = planGrantChecklist(
    {
      faces: ['OPERATION_DECISION', 'WORK_FACT_REGISTRATION'],
      decisionKinds: ['WAVE_RELEASE'],
      workScopes: [{ kind: 'NODE', reference: 'SYN-NODE-SHA-HUB' }],
    },
    draft,
    [],
    now,
  );
  equal(plan.problem, null);
  deepEqual(
    plan.payloads.map((payload) => [payload.capabilityFace, payload.decisionKind, payload.workScope?.reference]),
    [
      ['OPERATION_DECISION', 'WAVE_RELEASE', undefined],
      ['WORK_FACT_REGISTRATION', undefined, 'SYN-NODE-SHA-HUB'],
    ],
  );
});

test('数据可见范围带上引用，全部与名为 ALL 的账户各有编号，裸面被丢掉', () => {
  const plan = planGrantChecklist(
    {
      faces: ['DATA_VISIBILITY'],
      decisionKinds: [],
      workScopes: [],
      visibilities: [
        { kind: 'CUSTOMER_ACCOUNT', reference: '*' },
        { kind: 'CUSTOMER_ACCOUNT', reference: 'ALL' },
        { kind: 'WAREHOUSE', reference: 'IDP-WH-PVG' },
      ],
    },
    draft,
    [],
    now,
  );
  equal(plan.problem, null);
  const numbered = plan.payloads.map(createGrantNumbering());
  equal(new Set(numbered.map((grant) => grant.grantId)).size, 3);
  deepEqual(
    plan.payloads.map((payload) => [payload.capabilityFace, payload.dataVisibility?.reference]),
    [
      ['DATA_VISIBILITY', '*'],
      ['DATA_VISIBILITY', 'ALL'],
      ['DATA_VISIBILITY', 'IDP-WH-PVG'],
    ],
  );
});

test('已经生效或未到的同一格跳过，已撤销的可以再授', () => {
  const plan = planGrantChecklist(
    { faces: ['REGISTRY_CONFIGURATION_WRITE'], decisionKinds: ['WAVE_RELEASE', 'SEGMENT_CLOSURE'], workScopes: [] },
    draft,
    [
      grant({ grantId: 'OLD-READ', capabilityFace: 'REGISTRY_CONFIGURATION_WRITE' }),
      grant({
        grantId: 'OLD-FUTURE',
        capabilityFace: 'OPERATION_DECISION',
        decisionKind: 'WAVE_RELEASE',
        effectiveStartsAt: '2027-01-01T00:00:00Z',
      }),
      grant({
        grantId: 'OLD-REVOKED',
        capabilityFace: 'OPERATION_DECISION',
        decisionKind: 'SEGMENT_CLOSURE',
        revocation: { revokedAt: '2026-06-01T00:00:00Z', basis: 'SYN-REVOKE' },
      }),
    ],
    now,
  );
  equal(plan.problem, null);
  equal(plan.skipped, 2);
  deepEqual(plan.payloads.map((payload) => payload.decisionKind), ['SEGMENT_CLOSURE']);
  notEqual(createGrantNumbering()(plan.payloads[0]).grantId, 'OLD-REVOKED');
});

// Covers: 表单标「已有」的口径与跳过的口径相同——生效中、未到的算，已撤销、已到期的不算；带细分的单独标记整类可见范围。
test('已有的各格：生效中与未到的算，已撤销与已到期的不算', () => {
  const held = heldGrantLines(
    [
      grant({ grantId: 'G-READ', capabilityFace: 'MASTER_DATA_AND_OPERATIONS_READ' }),
      grant({ grantId: 'G-ADMIN-ENDED', capabilityFace: 'OPERATOR_ACCESS_ADMINISTRATION', effectiveEndsAt: '2026-06-01T00:00:00Z' }),
      grant({ grantId: 'G-FUTURE', capabilityFace: 'OPERATION_DECISION', decisionKind: 'WAVE_RELEASE', effectiveStartsAt: '2027-01-01T00:00:00Z' }),
      grant({
        grantId: 'G-REVOKED',
        capabilityFace: 'OPERATION_DECISION',
        decisionKind: 'SEGMENT_CLOSURE',
        revocation: { revokedAt: '2026-06-01T00:00:00Z', basis: 'SYN-REVOKE' },
      }),
      grant({ grantId: 'G-VIS', capabilityFace: 'DATA_VISIBILITY', dataVisibility: { kind: 'CUSTOMER_ACCOUNT', reference: '*' } }),
    ],
    now,
  );
  deepEqual([...held.faces], ['MASTER_DATA_AND_OPERATIONS_READ']);
  deepEqual([...held.decisionKinds], ['WAVE_RELEASE']);
  deepEqual([...held.allVisibilityKinds], ['CUSTOMER_ACCOUNT']);
});

test('默认按保存时刻生效且长期有效，高级设置可以指定区间，结束必须晚于开始', () => {
  const selection = { faces: ['MASTER_DATA_AND_OPERATIONS_READ'], decisionKinds: [], workScopes: [] };
  const immediate = { ...draft, effectiveStartsAt: undefined };
  const plan = planGrantChecklist(selection, immediate, [], now);
  equal(plan.problem, null);
  equal(plan.payloads[0].effectiveStartsAt, now.toISOString());
  equal(plan.payloads[0].effectiveEndsAt, undefined);
  const incomplete = planGrantChecklist(selection, { ...immediate, effectiveEndsAt: '' }, [], now);
  equal(incomplete.problem, '请检查结束时间。');
  equal(incomplete.payloads.length, 0);
  const end = '2026-12-01T11:00:00Z';
  const scheduled = planGrantChecklist(selection, { ...draft, effectiveEndsAt: end }, [], now);
  equal(scheduled.payloads[0].effectiveStartsAt, draft.effectiveStartsAt);
  equal(scheduled.payloads[0].effectiveEndsAt, end);
  for (const effectiveEndsAt of [now.toISOString(), draft.effectiveStartsAt]) {
    const invalid = planGrantChecklist(selection, { ...immediate, effectiveEndsAt }, [], now);
    equal(invalid.problem, '结束时间必须晚于生效时间。');
    equal(invalid.payloads.length, 0);
  }
});

test('未选原因时也统计新增项，已有权限和重复勾选不计数', () => {
  const selection = { faces: ['OPERATOR_ACCESS_ADMINISTRATION', 'MASTER_DATA_AND_OPERATIONS_READ'], decisionKinds: ['WAVE_RELEASE', 'WAVE_RELEASE'], workScopes: [] };
  const existing = [grant({ grantId: 'ADMIN', capabilityFace: 'OPERATOR_ACCESS_ADMINISTRATION' })];
  const plan = planGrantChecklist(selection, { ...draft, basis: '' }, existing, now);
  equal(plan.selectedCount, 2);
  equal(plan.skipped, 1);
  equal(plan.problem, '请选择授权原因。');
  equal(plan.payloads.length, 0);
  const ready = planGrantChecklist(selection, draft, existing, now);
  equal(ready.selectedCount, ready.payloads.length);
  equal(ready.selectedCount, 2);
});

test('授权原因缺失或生效时间无效就不生成', () => {
  const selection = { faces: ['REGISTRY_CONFIGURATION_WRITE'], decisionKinds: [], workScopes: [] };
  equal(planGrantChecklist(selection, { ...draft, basis: '  ' }, [], now).problem, '请选择授权原因。');
  equal(planGrantChecklist(selection, { ...draft, effectiveStartsAt: '' }, [], now).problem, '请检查生效时间。');
  equal(planGrantChecklist({ faces: [], decisionKinds: [], workScopes: [] }, draft, [], now).problem, '请选择要新增的权限。');
  equal(
    planGrantChecklist({ faces: [], decisionKinds: [], workScopes: [{ kind: 'NODE', reference: '  ' }] }, draft, [], now).problem,
    '请选择作业类型并填写范围标识。',
  );
});
