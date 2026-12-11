import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { AdmissionCoverageResponseBody, StageReviewRecord, SuspensionRecord } from './api';
import {
  coordinateText,
  admissionRemedy,
  coverageHeadline,
  latestDecisionLine,
  requirementLabel,
  standingLabel,
  summarizeCoverage,
  suspensionLine,
} from './admission-coverage-view';

const body: AdmissionCoverageResponseBody = {
  outcome: 'ADMISSION_COVERAGE_ANSWERED',
  configured: true,
  at: '2026-12-10T06:00:00Z',
  requirements: [
    { family: 'WORK_FACT', capability: 'WORK_FACT_REGISTRATION', factKind: 'PICK', standing: 'NOT_COVERED', objectScope: 'SYN-SCOPE/warehouse' },
    { family: 'WORK_FACT', capability: 'WORK_FACT_REGISTRATION', factKind: 'PACK', standing: 'NOT_COVERED', objectScope: 'SYN-SCOPE/warehouse' },
    { family: 'WORK_FACT', capability: 'WORK_FACT_REGISTRATION', factKind: 'SHORTAGE', standing: 'NOT_COVERED', objectScope: 'SYN-SCOPE/other' },
    { family: 'OPERATION_DECISION', capability: 'OPERATION_DECISION', factKind: 'LOAD_ASSIGNMENT', standing: 'ADMITTED', objectScope: 'SYN-SCOPE/ops' },
    { family: 'OPERATION_DECISION', capability: 'OPERATION_DECISION', factKind: 'SYN_UNKNOWN_KIND', standing: 'NOT_MAPPED' },
    { family: 'SYN_NEW_FAMILY', capability: 'SYN_CAP', factKind: 'SYN_FACT', standing: 'MAPPING_CONFLICT' },
  ],
};

// Covers: 按族点数，族按固定次序、没收录的族排在后面；未放行的按族、再按卡在哪与对象范围归组，补法每组一份，组内各项带上
// 登记文件要填的能力与事实类型；放行的不列。
test('放行情况按族点数，未放行的按格与对象范围归组', () => {
  const summary = summarizeCoverage(body);
  equal(summary.total, 6);
  equal(summary.admitted, 1);
  deepEqual(
    summary.tallies.map((tally) => [tally.family.label, tally.total, tally.admitted, tally.blocked]),
    [
      ['运营决定', 2, 1, 1],
      ['作业事实', 3, 0, 3],
      ['SYN_NEW_FAMILY', 1, 0, 1],
    ],
  );
  deepEqual(
    summary.blocked.map((group) => [group.family.code, group.standing, group.objectScope, group.writes.map((write) => write.label)]),
    [
      ['OPERATION_DECISION', 'NOT_MAPPED', undefined, ['SYN_UNKNOWN_KIND']],
      ['WORK_FACT', 'NOT_COVERED', 'SYN-SCOPE/warehouse', ['拣货确认', '打包称重']],
      ['WORK_FACT', 'NOT_COVERED', 'SYN-SCOPE/other', ['短少观察登记']],
      ['SYN_NEW_FAMILY', 'MAPPING_CONFLICT', undefined, ['SYN_FACT']],
    ],
  );
  deepEqual(summary.blocked[1].writes[0], { key: 'WORK_FACT_REGISTRATION:PICK', label: '拣货确认', capability: 'WORK_FACT_REGISTRATION', code: 'PICK' });
  equal(summary.blocked[1].remedy.note.includes('SYN-SCOPE/warehouse'), true);
  equal(coverageHeadline(body), '6 项中已放行 1 项，5 项未放行');
});

// Covers: 三格未放行各有自己的离线命令；缺区间的补法点名对照指到的对象范围；放行的没有补法。
// Covers: 能力词与事实类型词是同一个词的（仓配运营决定按字面量判准入）只写一遍，其余两格都写。
test('一项写入的坐标给人看的写法', () => {
  equal(coordinateText({ capability: 'STOCK_FREEZE', code: 'STOCK_FREEZE' }), 'STOCK_FREEZE');
  equal(coordinateText({ capability: 'WORK_FACT_REGISTRATION', code: 'PICK' }), 'WORK_FACT_REGISTRATION · PICK');
});

test('每一格未放行的补法', () => {
  equal(admissionRemedy(body.requirements[0])?.command, 'parcel-governance-register authority-interval -input <登记文件>');
  equal(admissionRemedy(body.requirements[0])?.note.includes('SYN-SCOPE/warehouse'), true);
  equal(admissionRemedy(body.requirements[4])?.command, 'parcel-access-register admission-scope-mapping-register -input <登记文件>');
  equal(admissionRemedy(body.requirements[5])?.command, 'parcel-access-register admission-scope-mapping-end -input <登记文件>');
  equal(admissionRemedy(body.requirements[3]), null);
  equal(standingLabel('NOT_COVERED'), '缺生产权威区间');
  equal(standingLabel('SYN_UNKNOWN'), 'SYN_UNKNOWN');
  equal(requirementLabel({ factKind: 'LOAD_ASSIGNMENT' }), '装载分派');
  equal(requirementLabel({ factKind: 'RETURN_DISPOSITION' }), '退货处置');
});

// Covers: 没配置是确定陈述，不说「零项放行」；全部放行时说全部放行。
test('页头放行一格：没配置与全部放行', () => {
  equal(coverageHeadline({ ...body, configured: false, at: undefined, requirements: [] }), '本产品在治理登记册里的身份还没配置：本公司的生产写入一项都不放行');
  equal(coverageHeadline({ ...body, requirements: [body.requirements[3]] }), '1 项中已放行 1 项，全部放行');
});

const review: StageReviewRecord = {
  objective: 'SYN-OBJ-SHADOW',
  candidateSetId: 'SYN-CS-1',
  stage: 'SHADOW_RUN',
  scope: 'SYN-SCOPE@v1',
  parameters: 'SYN-PARAM@v1',
  rules: 'SYN-RULES@v1',
  evidencePack: 'SYN-EVIDENCE',
  verdict: 'NO_GO',
  disposition: 'FIX_AND_REASSESS',
  deviations: [],
  decidedBy: 'SYN-DECIDER',
  decidedAt: '2026-12-10T02:00:00Z',
  effectiveAt: '2026-12-10T02:00:00Z',
};

// Covers: 最近阶段决定取头一行，带结论、评审时所处阶段与决定时间；没有时如实说没有。
test('页头最近阶段决定一格', () => {
  deepEqual(latestDecisionLine([]), { headline: '还没有阶段决定' });
  const line = latestDecisionLine([review, { ...review, verdict: 'GO', disposition: undefined }]);
  equal(line.headline.startsWith('No-Go · 修复后重评 · 影子运行阶段评审 · '), true);
  equal(line.detail, '评审目标 SYN-OBJ-SHADOW');
});

const suspension: SuspensionRecord = {
  suspensionId: 'SYN-SUS-1',
  triggerSource: 'SYN-TRIGGER',
  basis: 'SYN-BASIS',
  evidence: 'SYN-EVIDENCE',
  scope: 'SYN-SCOPE@v1',
  executedBy: 'SYN-EXECUTOR',
  occurredAt: '2026-12-10T01:00:00Z',
  effectiveAt: '2026-12-10T01:00:00Z',
  inTransitNote: 'SYN-NOTE',
};

// Covers: 未恢复的暂停按生效时间分生效中与待生效；超过一页时按 total 报总数；没有时说没有生效中的暂停。
test('页头暂停一格', () => {
  const now = new Date('2026-12-10T06:00:00Z');
  deepEqual(suspensionLine([], 0, now), { headline: '没有生效中的暂停' });
  const later = { ...suspension, suspensionId: 'SYN-SUS-2', scope: 'SYN-SCOPE@v2', effectiveAt: '2026-12-11T00:00:00Z' };
  const line = suspensionLine([suspension, later], 2, now);
  equal(line.headline, '1 项生效中，1 项待生效');
  equal(line.detail, '拦的是这些范围版本上的新委托纳入：SYN-SCOPE@v1、SYN-SCOPE@v2');
  equal(suspensionLine([suspension], 3, now).headline, '1 项生效中（共 3 条未恢复，这里列前 1 条）');
});
