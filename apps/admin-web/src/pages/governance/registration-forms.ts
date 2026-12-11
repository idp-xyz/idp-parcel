import type { StatusTone } from '../../components/status-tone';
import { feedbackFor } from '../../components/action-feedback';
import type { GuidedFieldSpec, GuidedFormDefinition, GuidedFormValues } from '../../components/guided-form/guided-forms';
import type { ApiResult } from '../catalogue-api';
import type { AdmissionCoverageResponseBody } from './api';
import type { BlockedWrite } from './admission-coverage-view';
import type { OpeningPayload, OpeningStep, ProposalAnswerBody, ProposalCommand, ProposalRecord, RegistrationAnswer } from './registration-api';
import { dispositionOptions, stageOptions, verdictOptions } from './stage-review-view';

// 试点治理页登记动作的表单与答复读法（纯 TypeScript，node:test 直接测）。字段与受控命令行吃的输入同形——键名照
// cmd/internal/governanceregistration 的 translate.go，那里翻译严格、未知字段拒收；这里不替租户填任何业务取值，只把「现在」
// 预填进时间格、把当前操作者的名字预填进执行人（改得掉，册上记的是填的那一格）。

/** RFC 3339 到秒、UTC：表单时间格与服务端都认这个写法。 */
export function instantNow(now: Date = new Date()): string {
  return now.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// —— 开通 ——

export interface OpeningDraft {
  objectScope: string;
  startsAt: string;
  basis: string;
}

const instantPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** 开通请求：对象范围、起点、依据三格都要有，起点写全秒与时区。答 problem 时不提交。 */
export function openingPayloadOf(draft: OpeningDraft, writes: readonly BlockedWrite[]): { payload: OpeningPayload } | { problem: string } {
  if (writes.length === 0) return { problem: '先勾选要开通的写入。' };
  if (draft.objectScope.trim() === '') return { problem: '请填对象范围：这几项写入落到治理登记册里的哪个范围。' };
  if (!instantPattern.test(draft.startsAt.trim()) || Number.isNaN(Date.parse(draft.startsAt.trim()))) {
    return { problem: '生效起点请写全秒与时区（如 2026-12-10T08:00:00Z）。' };
  }
  if (draft.basis.trim() === '') return { problem: '请填依据：凭哪份批准开通（批准单号、会议纪要引用）。' };
  return {
    payload: {
      objectScope: draft.objectScope.trim(),
      startsAt: draft.startsAt.trim(),
      basis: draft.basis.trim(),
      items: writes.map((write) => ({ capability: write.capability, factKind: write.code })),
    },
  };
}

/** 对象范围的候选：本公司对照已经用着的那几个，按出现次序去重。也可以填一个新的。 */
export function scopesInUse(body: AdmissionCoverageResponseBody | null): string[] {
  const scopes: string[] = [];
  for (const standing of body?.requirements ?? []) {
    if (standing.objectScope && !scopes.includes(standing.objectScope)) scopes.push(standing.objectScope);
  }
  return scopes;
}

/**
 * 「开通」对话框里对象范围的预填：所选各项所在的族，本公司对照此刻只用着一个范围时就是它——同族的写入落在同一个范围是
 * 常态，不该让人去别处抄一串引用回来。同族用着两个以上、所选跨了用着不同范围的族、或这一族还一项对照都没有，都不猜，留空。
 * 预填的是本公司自己册上的值，改得掉。
 */
export function suggestedScope(body: AdmissionCoverageResponseBody | null, writes: readonly Pick<BlockedWrite, 'capability' | 'code'>[]): string {
  const requirements = body?.requirements ?? [];
  const families = new Set<string>();
  for (const write of writes) {
    const own = requirements.find((standing) => standing.capability === write.capability && standing.factKind === write.code);
    if (own === undefined) return '';
    families.add(own.family);
  }
  const scopes = new Set<string>();
  for (const standing of requirements) {
    if (families.has(standing.family) && standing.objectScope) scopes.add(standing.objectScope);
  }
  if (scopes.size !== 1) return '';
  return [...scopes][0] ?? '';
}

const openingStepWords: Record<string, { label: string; tone: StatusTone }> = {
  LANDED: { label: '已登', tone: 'success' },
  ALREADY_IN_PLACE: { label: '已在位', tone: 'success' },
  REFUSED: { label: '没登上', tone: 'danger' },
  NOT_REACHED: { label: '没走到', tone: 'warning' },
  UNDECIDED: { label: '不知道落没落', tone: 'warning' },
};

export function openingStepView(step: OpeningStep): { label: string; tone: StatusTone } {
  return openingStepWords[step.state] ?? { label: step.state, tone: 'info' };
}

// —— 暂停、恢复、接管、阶段评审的表单 ——

const required = true;

export const suspensionForm: GuidedFormDefinition = {
  fields: [
    { path: 'suspensionId', label: '暂停编号', kind: 'text', required, autoIdPrefix: 'SUSPENSION' },
    { path: 'scope', label: '范围版本', kind: 'text', required, hint: '暂停哪一个试点范围版本，如 pilot-scope/intake@v1' },
    { path: 'triggerSource', label: '触发来源', kind: 'text', required },
    { path: 'basis', label: '依据', kind: 'text', required },
    { path: 'evidence', label: '证据引用', kind: 'text', required },
    { path: 'executedBy', label: '执行人', kind: 'text', required, hint: '预填的是你登记的名字；册上记的是这一格写的' },
    { path: 'occurredAt', label: '发生时间', kind: 'datetime', required },
    { path: 'effectiveAt', label: '生效时间', kind: 'datetime', required },
    { path: 'inTransitNote', label: '在途货物怎么办', kind: 'text', required },
  ],
};

const inventoryRows: GuidedFieldSpec = {
  path: 'inventory.entries',
  label: '盘点条目',
  rowLabel: '盘点条目',
  kind: 'rows',
  // 在途盘点至少一条（领域门 TakeInventory），表单先拦。
  required,
  rowFields: [
    { path: 'objectIdentity', label: '对象', kind: 'text', required },
    { path: 'currentFacts', label: '当前事实', kind: 'text', required },
    { path: 'currentAuthority', label: '当前由谁写', kind: 'text', required },
    { path: 'responsibleParty', label: '责任方', kind: 'text', required },
    { path: 'nextAction', label: '下一步', kind: 'text', required },
    { path: 'reviewBy', label: '复核期限', kind: 'datetime', required },
  ],
};

export function resumptionForm(suspensionIds: readonly string[]): GuidedFormDefinition {
  return {
    fields: [
      {
        path: 'suspensionId',
        label: '恢复哪一条暂停',
        kind: 'text',
        required,
        suggestions: suspensionIds.map((id) => ({ value: id, label: id })),
      },
      { path: 'releaseEvidence', label: '放行证据', kind: 'text', required },
      { path: 'consistencyCheck', label: '一致性核对', kind: 'text', required },
      { path: 'inventory.takenAt', label: '盘点时间', kind: 'datetime', required },
      inventoryRows,
      { path: 'decidedBy', label: '决定人', kind: 'text', required },
      { path: 'decidedAt', label: '决定时间', kind: 'datetime', required },
      { path: 'effectiveAt', label: '生效时间', kind: 'datetime', required },
    ],
  };
}

export const takeoverForm: GuidedFormDefinition = {
  fields: [
    { path: 'stopEvidence', label: '停写证据', kind: 'text', required },
    { path: 'interval.objectScope', label: '对象范围', kind: 'text', required },
    { path: 'interval.capability', label: '能力', kind: 'text', required },
    { path: 'interval.factKind', label: '事实种类', kind: 'text', required },
    { path: 'interval.authority', label: '接手的那条线', kind: 'text', required },
    { path: 'interval.fromAt', label: '接管起点', kind: 'datetime', required },
    { path: 'interval.toAt', label: '接管终点（不填即开放）', kind: 'datetime' },
    { path: 'acceptedFacts', label: '已接受事实', kind: 'text', required },
    { path: 'pendingExternals', label: '外部未决', kind: 'text', required },
    { path: 'actualControl', label: '实际控制', kind: 'text', required },
    { path: 'responsibilities', label: '责任', kind: 'text', required },
    { path: 'nextAction', label: '下一步', kind: 'text', required },
    { path: 'inventory.takenAt', label: '盘点时间', kind: 'datetime', required },
    inventoryRows,
    { path: 'effectiveAt', label: '生效时间', kind: 'datetime', required },
  ],
};

const isGo = (values: GuidedFormValues) => values['review.verdict'] === 'GO';
const isNoGo = (values: GuidedFormValues) => values['review.verdict'] === 'NO_GO';

const grantedIntervalKeys = ['objectScope', 'capability', 'factKind', 'authority', 'fromAt'] as const;

export const stageReviewForm: GuidedFormDefinition = {
  fields: [
    { path: 'candidateSet.setId', label: '候选版本组标识', kind: 'text', required, autoIdPrefix: 'CANDIDATE-SET' },
    { path: 'candidateSet.scope', label: '范围版本', kind: 'text', required },
    { path: 'candidateSet.parameters', label: '参数快照', kind: 'text', required },
    { path: 'candidateSet.rules', label: '规则版本', kind: 'text', required },
    { path: 'candidateSet.formedAt', label: '候选组形成时间', kind: 'datetime', required },
    { path: 'review.objective', label: '评审目标', kind: 'text', required },
    { path: 'review.stage', label: '评审时所处阶段', kind: 'select', required, options: stageOptions },
    { path: 'review.verdict', label: '结论', kind: 'select', required, options: verdictOptions },
    {
      path: 'review.disposition',
      label: 'No-Go 怎么处理',
      kind: 'select',
      required,
      options: dispositionOptions,
      shownWhen: isNoGo,
    },
    {
      path: 'review.deviations',
      label: '带着上线的偏差',
      rowLabel: '偏差',
      kind: 'rows',
      shownWhen: isGo,
      rowFields: [
        { path: 'scope', label: '范围', kind: 'text', required },
        { path: 'control', label: '控制措施', kind: 'text', required },
        { path: 'owner', label: '责任人', kind: 'text', required },
        { path: 'closeBy', label: '关闭期限', kind: 'datetime', required },
        { path: 'residualRisk', label: '残余风险', kind: 'text', required },
        { path: 'acceptanceRef', label: '接受引用', kind: 'text', required },
      ],
    },
    { path: 'review.evidencePack', label: '证据包引用', kind: 'text', required },
    { path: 'review.decidedBy', label: '决定人', kind: 'text', required },
    { path: 'review.decidedAt', label: '决定时间', kind: 'datetime', required },
    { path: 'review.effectiveAt', label: '生效时间', kind: 'datetime', required },
    { path: 'grantedInterval.objectScope', label: '随决定授予的区间：对象范围', kind: 'text' },
    { path: 'grantedInterval.capability', label: '授予区间：能力', kind: 'text' },
    { path: 'grantedInterval.factKind', label: '授予区间：事实种类', kind: 'text' },
    { path: 'grantedInterval.authority', label: '授予区间：由谁写', kind: 'text' },
    { path: 'grantedInterval.fromAt', label: '授予区间：起点', kind: 'datetime' },
    { path: 'grantedInterval.toAt', label: '授予区间：终点（不填即开放）', kind: 'datetime' },
    {
      path: 'coverage',
      label: '与前面范围版本的关系',
      rowLabel: '关系',
      kind: 'rows',
      rowFields: [
        { path: 'predecessor', label: '前一个范围版本', kind: 'text', required },
        {
          path: 'kind',
          label: '关系',
          kind: 'select',
          required,
          options: [
            { value: 'INHERITS_SUSPENSIONS', label: '承接它的暂停' },
            { value: 'UNRELATED', label: '互不相干' },
          ],
        },
      ],
    },
  ],
  // 授予区间可以不给；给了就五格都要有，缺一格服务端整份拒。
  validate: (_values, payload) => {
    const granted = payload.grantedInterval as Record<string, unknown> | undefined;
    if (granted === undefined) return null;
    const missing = grantedIntervalKeys.filter((key) => granted[key] === undefined);
    return missing.length === 0 ? null : '随决定授予的区间要么不填，要么对象范围、能力、事实种类、由谁写、起点都填。';
  },
};

export const proposalForms: Record<ProposalCommand, { title: string; describe: string }> = {
  'stage-review': { title: '提议阶段评审', describe: '固定这次评审的候选版本组，记下 Go 或 No-Go。记下即定、不能改。' },
  resume: { title: '提议恢复', describe: '解除一条暂停。放行证据、一致性核对、盘点与决定人四件缺一不成。' },
  takeover: { title: '提议接管', describe: '原来那条线停写之后，指定范围由新的一条线接着写。' },
};

// —— 答复 ——

export interface AnswerView {
  tone: StatusTone;
  headline: string;
  lines: string[];
}

/** 登记链一次答复的读法：头一句说落没落，下面逐行列冲突与续办引用。 */
export function registrationAnswerView(answer: RegistrationAnswer): AnswerView {
  const lines = [...answer.conflicts.map((conflict) => `冲突：${conflict}`), ...answer.continuations.map((reference) => `续办引用：${reference}`)];
  switch (answer.verdict) {
    case 'REGISTERED':
      return { tone: 'success', headline: `已登记（${answer.outcome ?? answer.verdict}）`, lines };
    case 'GOVERNANCE_ANSWER':
      return answer.landed
        ? { tone: 'warning', headline: '已入册，但区间、覆盖关系或下游意图没追加上；照续办引用补', lines }
        : { tone: 'danger', headline: `登记册没收（${answer.outcome ?? answer.verdict}）`, lines };
    case 'INPUT_REJECTED':
      return { tone: 'danger', headline: '输入被拒', lines: [answer.message, ...lines] };
    default:
      return { tone: 'warning', headline: '不知道落没落，原样再交一次即可续办', lines: [answer.message, ...lines] };
  }
}

const proposalProblems: Record<string, string> = {
  SELF_CONFIRMATION_REFUSED: '提议人不能确认自己的提议，要另一位操作者确认。',
  NOT_THE_PROPOSER: '只有提议人能撤回；不同意就不确认。',
  PROPOSAL_CLOSED: '这条提议已经关上了（落册、撤回或被拒），不能再动。',
  PROPOSAL_NOT_FOUND: '提议册上没有这一条，可能已被删除或编号有误。',
  REGISTRATION_UNDECIDED: '不知道落没落，原样再做一次即可续办。',
};

const proposalOutcomes: Record<string, { tone: StatusTone; headline: string }> = {
  PROPOSED: { tone: 'success', headline: '已提议，等另一位操作者确认' },
  ALREADY_PROPOSED: { tone: 'info', headline: '同一份内容已有一条待确认，没有另立' },
  PREVIEW_REFUSED: { tone: 'danger', headline: '预演没过，没立提议：照下面改了再提' },
  CONFIRMED: { tone: 'success', headline: '已确认，登记已落册' },
  ALREADY_CONFIRMED: { tone: 'info', headline: '这条提议之前已确认落册' },
  REFUSED: { tone: 'danger', headline: '确认了，登记册没收：提议记为被拒' },
  WITHDRAWN: { tone: 'info', headline: '已撤回' },
};

/** 提议、确认、撤回一次的答复读法。拒绝（自己确认、不是提议人、已关上）说清是哪一条规则挡的。 */
export function proposalAnswerView(result: ApiResult<ProposalAnswerBody | { outcome: string; registration: RegistrationAnswer }>, verb: string): AnswerView {
  if (result.kind === 'outcome') {
    const word = proposalOutcomes[result.body.outcome] ?? { tone: 'info' as const, headline: result.body.outcome };
    const registration = result.body.registration;
    return { ...word, lines: registration ? registrationAnswerView(registration).lines.concat(registration.landed ? [] : [registration.message]) : [] };
  }
  if (result.kind === 'callerProblem' || result.kind === 'noAnswer') {
    const known = proposalProblems[result.code];
    if (known) return { tone: 'danger', headline: known, lines: [] };
  }
  return { tone: 'danger', headline: feedbackFor(result, verb).text, lines: [] };
}

// —— 提议列表 ——

export const proposalCommandLabels: Record<string, string> = { 'stage-review': '阶段评审', resume: '恢复', takeover: '接管' };

export const proposalStateWords: Record<string, { label: string; tone: StatusTone }> = {
  PENDING: { label: '待确认', tone: 'warning' },
  CONFIRMED: { label: '已确认落册', tone: 'success' },
  WITHDRAWN: { label: '已撤回', tone: 'info' },
  REFUSED: { label: '被拒', tone: 'danger' },
};

/** 「OPERATOR/<发行方>#<sub>」去掉通道前缀，得到操作者册与姓名册用的那个键。 */
export function operatorKeyOf(channelIdentity: string): string {
  return channelIdentity.replace(/^OPERATOR\//, '');
}

/**
 * 当前操作者对一条提议能做什么。me 是「<发行方>#<sub>」（auth/oidc 的 operatorIdOf）；认不出自己时两样都不摆——服务端照样判，
 * 摆不摆只是呈现。
 */
export function proposalActions(proposal: ProposalRecord, me: string | null): { mayConfirm: boolean; mayWithdraw: boolean; note?: string } {
  if (proposal.state !== 'PENDING' || me === null) return { mayConfirm: false, mayWithdraw: false };
  const mine = operatorKeyOf(proposal.proposedBy) === me;
  return mine
    ? { mayConfirm: false, mayWithdraw: true, note: '你提的：要另一位操作者确认，你可以撤回。' }
    : { mayConfirm: true, mayWithdraw: false };
}

/** 提议一行的摘要：评审写目标与结论，恢复写哪一条暂停，接管写对象范围与接手的线。 */
export function proposalSummary(proposal: ProposalRecord): string {
  const payload = proposal.payload ?? {};
  const field = (object: unknown, key: string) =>
    typeof object === 'object' && object !== null && typeof (object as Record<string, unknown>)[key] === 'string'
      ? ((object as Record<string, unknown>)[key] as string)
      : '';
  switch (proposal.command) {
    case 'stage-review': {
      const review = payload.review;
      const disposition = field(review, 'disposition');
      return `${field(review, 'objective')} · ${field(review, 'verdict')}${disposition ? ` · ${disposition}` : ''}`;
    }
    case 'resume':
      return `恢复暂停 ${field(payload, 'suspensionId')}`;
    case 'takeover':
      return `${field(payload.interval, 'objectScope')} 由 ${field(payload.interval, 'authority')} 接管`;
    default:
      return proposal.command;
  }
}

/** 上线向导各步的判断按状态点数：阶段评审表单旁边摆的那一行。 */
export function goLiveTally(states: readonly string[]): { done: number; todo: number; unknown: number } {
  return {
    done: states.filter((state) => state === 'done').length,
    todo: states.filter((state) => state === 'todo').length,
    unknown: states.filter((state) => state === 'unknown').length,
  };
}
