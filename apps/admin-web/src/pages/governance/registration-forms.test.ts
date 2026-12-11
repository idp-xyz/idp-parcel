import { test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { buildGuidedPayload, initialGuidedValues, type GuidedFormValues } from '../../components/guided-form/guided-forms';
import type { AdmissionCoverageResponseBody } from './api';
import type { ProposalRecord } from './registration-api';
import {
  goLiveTally,
  instantNow,
  openingPayloadOf,
  openingStepView,
  proposalActions,
  proposalAnswerView,
  proposalSummary,
  registrationAnswerView,
  resumptionForm,
  scopesInUse,
  suggestedScope,
  stageReviewForm,
  suspensionForm,
  takeoverForm,
} from './registration-forms';

const writes = [
  { key: 'OPERATION_DECISION:LOAD_ASSIGNMENT', label: '配载', capability: 'OPERATION_DECISION', code: 'LOAD_ASSIGNMENT' },
  { key: 'OPERATION_DECISION:WAVE_RELEASE', label: '放波次', capability: 'OPERATION_DECISION', code: 'WAVE_RELEASE' },
];

// Covers: 开通请求三格都要有，起点写全秒与时区；所选各项按能力与事实类型带上；一项没选不提交。
test('开通请求核对象范围、起点与依据，逐项带上坐标', () => {
  const built = openingPayloadOf({ objectScope: ' SYN-SCOPE/ops ', startsAt: '2026-12-10T08:00:00Z', basis: 'SYN-BASIS/approval-1' }, writes);
  ok('payload' in built);
  deepEqual(built.payload, {
    objectScope: 'SYN-SCOPE/ops',
    startsAt: '2026-12-10T08:00:00Z',
    basis: 'SYN-BASIS/approval-1',
    items: [
      { capability: 'OPERATION_DECISION', factKind: 'LOAD_ASSIGNMENT' },
      { capability: 'OPERATION_DECISION', factKind: 'WAVE_RELEASE' },
    ],
  });
  const draft = { objectScope: 'SYN-SCOPE/ops', startsAt: '2026-12-10T08:00:00Z', basis: 'SYN-BASIS/approval-1' };
  ok('problem' in openingPayloadOf(draft, []));
  ok('problem' in openingPayloadOf({ ...draft, objectScope: ' ' }, writes));
  ok('problem' in openingPayloadOf({ ...draft, startsAt: '2026-12-10T08:00' }, writes));
  ok('problem' in openingPayloadOf({ ...draft, basis: '' }, writes));
  equal(instantNow(new Date('2026-12-10T08:00:00.123Z')), '2026-12-10T08:00:00Z');
});

// Covers: 对象范围的候选是本公司对照已经用着的，去重、按出现次序；开通各步的状态有词有色调。
test('对象范围候选与开通各步的读法', () => {
  const body: AdmissionCoverageResponseBody = {
    outcome: 'ADMISSION_COVERAGE_ANSWERED',
    configured: true,
    at: '2026-12-10T06:00:00Z',
    requirements: [
      { family: 'WORK_FACT', capability: 'WORK_FACT_REGISTRATION', factKind: 'PICK', standing: 'NOT_COVERED', objectScope: 'SYN-SCOPE/warehouse' },
      { family: 'OPERATION_DECISION', capability: 'OPERATION_DECISION', factKind: 'LOAD_ASSIGNMENT', standing: 'ADMITTED', objectScope: 'SYN-SCOPE/ops' },
      { family: 'WORK_FACT', capability: 'WORK_FACT_REGISTRATION', factKind: 'PACK', standing: 'NOT_COVERED', objectScope: 'SYN-SCOPE/warehouse' },
      { family: 'OPERATION_DECISION', capability: 'OPERATION_DECISION', factKind: 'WAVE_RELEASE', standing: 'NOT_MAPPED' },
    ],
  };
  deepEqual(scopesInUse(body), ['SYN-SCOPE/warehouse', 'SYN-SCOPE/ops']);
  deepEqual(scopesInUse(null), []);
  // 同族只用着一个范围时预填它；这一族还没有对照、所选跨了用着不同范围的族、所选不在读口答的要求里，都不猜。
  const wave = { capability: 'OPERATION_DECISION', code: 'WAVE_RELEASE' };
  const pick = { capability: 'WORK_FACT_REGISTRATION', code: 'PICK' };
  equal(suggestedScope(body, [wave]), 'SYN-SCOPE/ops');
  equal(suggestedScope(body, [wave, pick]), '');
  equal(suggestedScope(body, [{ capability: 'EXTERNAL_FACT', code: 'SYN_UNKNOWN' }]), '');
  equal(suggestedScope({ ...body, requirements: body.requirements.filter((standing) => standing.standing !== 'ADMITTED') }, [wave]), '');
  equal(suggestedScope(null, [wave]), '');
  equal(openingStepView({ state: 'LANDED', conflicts: [] }).tone, 'success');
  equal(openingStepView({ state: 'REFUSED', conflicts: ['x'] }).tone, 'danger');
  equal(openingStepView({ state: 'NOT_REACHED', conflicts: [] }).label, '没走到');
  equal(openingStepView({ state: 'SYN_NEW', conflicts: [] }).label, 'SYN_NEW');
});

function filled(values: GuidedFormValues, overrides: GuidedFormValues): GuidedFormValues {
  return { ...values, ...overrides };
}

// Covers: 暂停九件逐格必填，键名与受控命令行吃的输入同形；执行人预填的名字照样写进报文。
test('暂停表单九件齐了才交，报文与命令行输入同形', () => {
  const values = initialGuidedValues(suspensionForm.fields, { executedBy: 'SYN 值班员' });
  match(String(values.suspensionId), /^SUSPENSION-/);
  const missing = buildGuidedPayload(suspensionForm, values);
  ok(!missing.ok);
  const built = buildGuidedPayload(
    suspensionForm,
    filled(values, {
      suspensionId: 'SYN-SUSPENSION-1',
      scope: 'pilot-scope/intake@v1',
      triggerSource: 'PILOT-RULE/series-gap',
      basis: 'fuel series stale',
      evidence: 'evidence-pack/incident-1',
      occurredAt: '2026-12-10T08:00:00Z',
      effectiveAt: '2026-12-10T08:05:00Z',
      inTransitNote: 'in-transit keeps locked versions',
    }),
  );
  ok(built.ok);
  deepEqual(Object.keys(built.payload).sort(), [
    'basis', 'effectiveAt', 'evidence', 'executedBy', 'inTransitNote', 'occurredAt', 'scope', 'suspensionId', 'triggerSource',
  ]);
  equal(built.payload.executedBy, 'SYN 值班员');
});

const reviewBase: GuidedFormValues = {
  'candidateSet.setId': 'SYN-CANDIDATE-SET-1',
  'candidateSet.scope': 'pilot-scope/intake@v1',
  'candidateSet.parameters': 'params/intake-v1',
  'candidateSet.rules': 'rules/intake-v1',
  'candidateSet.formedAt': '2026-08-20T00:00:00Z',
  'review.objective': 'objective/intake-lp',
  'review.stage': 'SHADOW_RUN',
  'review.evidencePack': 'evidence-pack/shadow-run-intake',
  'review.decidedBy': 'pilot-business-owner',
  'review.decidedAt': '2026-08-22T00:00:00Z',
  'review.effectiveAt': '2026-08-23T00:00:00Z',
};

// Covers: 阶段评审的 Go 带偏差、每件六格齐全；No-Go 必须选四种处理方式之一、不带偏差；证据包缺了不交；授予区间要么不填、
// 要么五格都填；报文按 candidateSet / review / grantedInterval / coverage 嵌套，与命令行输入同形。
test('阶段评审表单：Go 的偏差六件齐全，No-Go 要处理方式，授予区间不填或填全', () => {
  const values = initialGuidedValues(stageReviewForm.fields);
  const go = buildGuidedPayload(
    stageReviewForm,
    filled(values, {
      ...reviewBase,
      'review.verdict': 'GO',
      'review.deviations': [
        { scope: 'SYN-SCOPE', control: 'manual check', owner: 'SYN-OWNER', closeBy: '2026-09-30T00:00:00Z', residualRisk: 'low', acceptanceRef: 'SYN-ACCEPT-1' },
      ],
      coverage: [{ predecessor: 'pilot-scope/pricing@v1', kind: 'UNRELATED' }],
    }),
  );
  ok(go.ok);
  const review = go.payload.review as Record<string, unknown>;
  equal(review.verdict, 'GO');
  equal((review.deviations as unknown[]).length, 1);
  equal(review.disposition, undefined);
  deepEqual(go.payload.coverage, [{ predecessor: 'pilot-scope/pricing@v1', kind: 'UNRELATED' }]);
  equal(go.payload.grantedInterval, undefined);
  equal((go.payload.candidateSet as Record<string, unknown>).setId, 'SYN-CANDIDATE-SET-1');

  const halfDeviation = buildGuidedPayload(
    stageReviewForm,
    filled(values, { ...reviewBase, 'review.verdict': 'GO', 'review.deviations': [{ scope: 'SYN-SCOPE', control: 'manual check' }] }),
  );
  ok(!halfDeviation.ok);

  const noGoWithoutDisposition = buildGuidedPayload(stageReviewForm, filled(values, { ...reviewBase, 'review.verdict': 'NO_GO' }));
  ok(!noGoWithoutDisposition.ok);
  const noGo = buildGuidedPayload(
    stageReviewForm,
    filled(values, {
      ...reviewBase,
      'review.verdict': 'NO_GO',
      'review.disposition': 'FIX_AND_REASSESS',
      // 切到 No-Go 之前填过的偏差不带上：那一格此刻不在表单上。
      'review.deviations': [{ scope: 'SYN-SCOPE', control: 'x', owner: 'y', closeBy: '2026-09-30T00:00:00Z', residualRisk: 'z', acceptanceRef: 'w' }],
    }),
  );
  ok(noGo.ok);
  equal((noGo.payload.review as Record<string, unknown>).disposition, 'FIX_AND_REASSESS');
  equal((noGo.payload.review as Record<string, unknown>).deviations, undefined);

  const noEvidence = buildGuidedPayload(stageReviewForm, filled(values, { ...reviewBase, 'review.verdict': 'GO', 'review.evidencePack': '' }));
  ok(!noEvidence.ok);

  const halfInterval = buildGuidedPayload(
    stageReviewForm,
    filled(values, { ...reviewBase, 'review.verdict': 'GO', 'grantedInterval.objectScope': 'SYN-SCOPE' }),
  );
  ok(!halfInterval.ok);
  ok(!halfInterval.ok && halfInterval.formError !== undefined);
});

// Covers: 恢复与接管带盘点：盘点时间必填，至少一条、每条六格齐全；恢复的暂停编号挂未恢复暂停的建议。
test('恢复与接管的盘点', () => {
  const form = resumptionForm(['SYN-SUSPENSION-1']);
  const suggestions = form.fields.find((field) => field.path === 'suspensionId')?.suggestions;
  deepEqual(typeof suggestions === 'function' ? [] : suggestions, [{ value: 'SYN-SUSPENSION-1', label: 'SYN-SUSPENSION-1' }]);
  const values = initialGuidedValues(form.fields);
  const built = buildGuidedPayload(
    form,
    filled(values, {
      suspensionId: 'SYN-SUSPENSION-1',
      releaseEvidence: 'evidence-pack/release-1',
      consistencyCheck: 'consistency/check-1',
      'inventory.takenAt': '2026-12-10T08:00:00Z',
      decidedBy: 'SYN-OWNER',
      decidedAt: '2026-12-10T08:10:00Z',
      effectiveAt: '2026-12-10T08:20:00Z',
    }),
  );
  ok(!built.ok);
  ok(!built.ok && built.errors['inventory.entries'] !== undefined);
  const entry = {
    objectIdentity: 'SYN-OBJECT-1',
    currentFacts: 'facts/syn-1',
    currentAuthority: 'SYN-AUTHORITY-SELF',
    responsibleParty: 'SYN-PARTY',
    nextAction: 'continue',
    reviewBy: '2026-12-20T00:00:00Z',
  };
  const withEntry = buildGuidedPayload(
    form,
    filled(values, {
      suspensionId: 'SYN-SUSPENSION-1',
      releaseEvidence: 'evidence-pack/release-1',
      consistencyCheck: 'consistency/check-1',
      'inventory.takenAt': '2026-12-10T08:00:00Z',
      'inventory.entries': [entry],
      decidedBy: 'SYN-OWNER',
      decidedAt: '2026-12-10T08:10:00Z',
      effectiveAt: '2026-12-10T08:20:00Z',
    }),
  );
  ok(withEntry.ok);
  deepEqual(withEntry.payload.inventory, { takenAt: '2026-12-10T08:00:00Z', entries: [entry] });

  const takeover = buildGuidedPayload(takeoverForm, initialGuidedValues(takeoverForm.fields));
  ok(!takeover.ok);
  ok(!takeover.ok && takeover.errors['interval.authority'] !== undefined && takeover.errors.stopEvidence !== undefined);
});

// Covers: 登记答复的读法：已登记、已入册待续办、登记册没收（冲突逐条）、输入被拒带原话。
test('登记答复的读法', () => {
  const base = { message: 'suspend: SUSPENSION_RECORDED', conflicts: [], continuations: [] };
  equal(registrationAnswerView({ ...base, verdict: 'REGISTERED', outcome: 'SUSPENSION_RECORDED', landed: true }).tone, 'success');
  const pending = registrationAnswerView({ ...base, verdict: 'GOVERNANCE_ANSWER', landed: true, continuations: ['SYN-HANDOFF-1'] });
  equal(pending.tone, 'warning');
  deepEqual(pending.lines, ['续办引用：SYN-HANDOFF-1']);
  const conflict = registrationAnswerView({ ...base, verdict: 'GOVERNANCE_ANSWER', outcome: 'CONFLICT_BLOCKED', landed: false, conflicts: ['[A] 撞 [B]'] });
  equal(conflict.tone, 'danger');
  deepEqual(conflict.lines, ['冲突：[A] 撞 [B]']);
  const rejected = registrationAnswerView({ ...base, verdict: 'INPUT_REJECTED', landed: false, message: 'suspend: 输入被拒：缺执行人' });
  deepEqual(rejected.lines, ['suspend: 输入被拒：缺执行人']);
});

const proposal: ProposalRecord = {
  proposalId: 'SYN-PROPOSAL-1',
  command: 'stage-review',
  payload: { review: { objective: 'objective/intake-lp', verdict: 'NO_GO', disposition: 'FIX_AND_REASSESS' } },
  proposedBy: 'OPERATOR/https://id.syn.example/dex#SYN-ALICE',
  proposedAt: '2026-12-10T08:00:00Z',
  state: 'PENDING',
};

// Covers: 两人规则在页上的呈现：提议人只看到撤回、别人只看到确认；关上的、认不出自己时都不摆。拒绝说清是哪一条规则挡的。
test('提议人撤回、别人确认，自己确认的拒绝说清规则', () => {
  deepEqual(proposalActions(proposal, 'https://id.syn.example/dex#SYN-BOB'), { mayConfirm: true, mayWithdraw: false });
  const mine = proposalActions(proposal, 'https://id.syn.example/dex#SYN-ALICE');
  equal(mine.mayConfirm, false);
  equal(mine.mayWithdraw, true);
  deepEqual(proposalActions({ ...proposal, state: 'CONFIRMED' }, 'https://id.syn.example/dex#SYN-BOB'), { mayConfirm: false, mayWithdraw: false });
  deepEqual(proposalActions(proposal, null), { mayConfirm: false, mayWithdraw: false });

  equal(proposalSummary(proposal), 'objective/intake-lp · NO_GO · FIX_AND_REASSESS');
  equal(proposalSummary({ ...proposal, command: 'resume', payload: { suspensionId: 'SYN-SUSPENSION-1' } }), '恢复暂停 SYN-SUSPENSION-1');

  const self = proposalAnswerView({ kind: 'callerProblem', status: 409, code: 'SELF_CONFIRMATION_REFUSED', detail: 'x' }, '确认');
  match(self.headline, /提议人不能确认自己的提议/);
  const refused = proposalAnswerView(
    {
      kind: 'outcome',
      status: 200,
      body: {
        outcome: 'PREVIEW_REFUSED',
        registration: { verdict: 'INPUT_REJECTED', message: 'resume: SUSPENSION_NOT_FOUND', landed: false, conflicts: [], continuations: [] },
      },
    },
    '提议',
  );
  equal(refused.tone, 'danger');
  ok(refused.lines.includes('resume: SUSPENSION_NOT_FOUND'));
  equal(proposalAnswerView({ kind: 'outcome', status: 200, body: { outcome: 'CONFIRMED' } }, '确认').tone, 'success');
});

// Covers: 阶段评审旁边那一行机检按状态点数。
test('上线向导机检点数', () => {
  deepEqual(goLiveTally(['done', 'done', 'todo', 'unknown', 'loading']), { done: 2, todo: 1, unknown: 1 });
});
