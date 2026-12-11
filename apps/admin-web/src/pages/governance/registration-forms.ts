import type { StatusTone } from '../../components/status-tone';
import { feedbackFor } from '../../components/action-feedback';
import type { GuidedFieldSpec, GuidedFormDefinition, GuidedFormValues, GuidedSelectOption } from '../../components/guided-form/guided-forms';
import type { ApiResult } from '../catalogue-api';
import type { AdmissionCoverageResponseBody } from './api';
import { requirementLabel, type BlockedWrite } from './admission-coverage-view';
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
  if (writes.length === 0) return { problem: '请先勾选要放行的写入。' };
  if (draft.objectScope.trim() === '') return { problem: '请选择对象范围：这些写入归入哪个试点范围版本。' };
  if (!instantPattern.test(draft.startsAt.trim()) || Number.isNaN(Date.parse(draft.startsAt.trim()))) {
    return { problem: '请填写生效起点。' };
  }
  if (draft.basis.trim() === '') return { problem: '请填写放行依据：谁批准、凭什么放行，一句话即可。' };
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
  LANDED: { label: '已登记', tone: 'success' },
  ALREADY_IN_PLACE: { label: '此前已登记', tone: 'success' },
  REFUSED: { label: '未登记成功', tone: 'danger' },
  NOT_REACHED: { label: '未执行', tone: 'warning' },
  UNDECIDED: { label: '结果未知', tone: 'warning' },
};

export function openingStepView(step: OpeningStep): { label: string; tone: StatusTone } {
  return openingStepWords[step.state] ?? { label: step.state, tone: 'info' };
}

// —— 改归范围 ——

export interface RescopeDraft {
  toScope: string;
  switchAt: string;
  basis: string;
}

/**
 * 改归范围的提议载荷。新范围、切换时刻、依据三格都要有；所选各项要都带着此刻的归属，且至少有一项不在新范围上。切换时刻
 * 不早于此刻——改归不追溯，服务端在确认时按它自己的钟再判一遍。答 problem 时不提交。
 */
export function rescopePayloadOf(
  draft: RescopeDraft,
  writes: readonly (BlockedWrite & { objectScope?: string })[],
  now: Date,
): { payload: Record<string, unknown> } | { problem: string } {
  if (writes.length === 0) return { problem: '请先勾选要改归的写入。' };
  const toScope = draft.toScope.trim();
  if (toScope === '') return { problem: '请选择新的对象范围。' };
  if (writes.every((write) => write.objectScope === toScope)) return { problem: '所选写入已经都归在这个范围上。' };
  const switchAt = draft.switchAt.trim();
  if (!instantPattern.test(switchAt) || Number.isNaN(Date.parse(switchAt))) return { problem: '请填写切换时刻。' };
  if (Date.parse(switchAt) < now.getTime()) return { problem: '切换时刻已经过去。改归不追溯，请选一个留得出确认时间的时刻。' };
  if (draft.basis.trim() === '') return { problem: '请填写改归依据：谁批准、凭什么改归，一句话即可。' };
  return {
    payload: {
      toScope,
      switchAt,
      basis: draft.basis.trim(),
      items: writes.map((write) => ({ capability: write.capability, factKind: write.code })),
    },
  };
}

/** 一条改归提议里的各项读成名字；读不出的格跳过。 */
export function rescopeItemLabels(payload: Record<string, unknown>): string[] {
  const items = Array.isArray(payload.items) ? payload.items : [];
  return items.flatMap((item) =>
    typeof item === 'object' && item !== null && typeof (item as Record<string, unknown>).factKind === 'string'
      ? [requirementLabel({ factKind: (item as Record<string, unknown>).factKind as string })]
      : [],
  );
}

// —— 暂停、恢复、接管、阶段评审的表单 ——

const required = true;

export const suspensionForm: GuidedFormDefinition = {
  fields: [
    { path: 'suspensionId', label: '暂停编号', kind: 'text', required, autoIdPrefix: 'SUSPENSION' },
    { path: 'scope', label: '范围版本', kind: 'text', required, hint: '暂停哪一个试点范围版本，如 pilot-scope/intake@v1' },
    { path: 'triggerSource', label: '触发来源', kind: 'text', required, placeholder: '例如：客服接到客户投诉' },
    { path: 'basis', label: '依据', kind: 'text', required, placeholder: '例如：连续三票运单计费错误' },
    { path: 'evidence', label: '证据', kind: 'text', required, placeholder: '例如：工单编号，或截图的存放位置' },
    { path: 'executedBy', label: '执行人', kind: 'text', required, hint: '已预填你登记的姓名，可修改；登记以此栏为准' },
    { path: 'occurredAt', label: '发生时间', kind: 'datetime', required },
    { path: 'effectiveAt', label: '生效时间', kind: 'datetime', required },
    { path: 'inTransitNote', label: '在途货物的处理方式', kind: 'text', required, placeholder: '例如：已揽收的照常派送，新单暂不受理' },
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
    { path: 'objectIdentity', label: '对象', kind: 'text', required, placeholder: '例如：运单号或批次号' },
    { path: 'currentFacts', label: '现在的状态', kind: 'text', required, placeholder: '例如：已到港，待清关' },
    { path: 'currentAuthority', label: '现在由谁在处理', kind: 'text', required, placeholder: '例如：原系统，或本系统' },
    { path: 'responsibleParty', label: '责任方', kind: 'text', required, placeholder: '姓名、岗位或部门' },
    { path: 'nextAction', label: '下一步', kind: 'text', required, placeholder: '例如：清关放行后转入本系统派送' },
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
      { path: 'releaseEvidence', label: '放行证据', kind: 'text', required, placeholder: '例如：修复后的复测报告编号', hint: '凭什么认为可以恢复' },
      {
        path: 'consistencyCheck',
        label: '一致性核对',
        kind: 'text',
        required,
        placeholder: '例如：已核对暂停期间的 12 票运单，无差异',
        hint: '暂停期间的数据核对过没有、结果如何',
      },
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
    {
      path: 'stopEvidence',
      label: '停写证据',
      kind: 'text',
      required,
      placeholder: '例如：原系统停用通知的编号',
      hint: '原来那条线已经停止写入的凭据',
    },
    { path: 'interval.objectScope', label: '对象范围', kind: 'text', required },
    { path: 'interval.capability', label: '能力', kind: 'text', required },
    { path: 'interval.factKind', label: '事实种类', kind: 'text', required },
    { path: 'interval.authority', label: '接手的那条线', kind: 'text', required },
    { path: 'interval.fromAt', label: '接管起点', kind: 'datetime', required },
    { path: 'interval.toAt', label: '接管终点（不填即持续有效）', kind: 'datetime' },
    { path: 'acceptedFacts', label: '已接受事实', kind: 'text', required, placeholder: '例如：截至接管起点已签收的 30 票，照原记录认' },
    { path: 'pendingExternals', label: '外部未决', kind: 'text', required, placeholder: '例如：承运商还有 2 票的签收回传没到；没有就写「无」' },
    { path: 'actualControl', label: '实际控制', kind: 'text', required, placeholder: '例如：货在本公司仓内，由调度组看管' },
    { path: 'responsibilities', label: '责任', kind: 'text', required, placeholder: '例如：接管前的差错由原责任方处理' },
    { path: 'nextAction', label: '下一步', kind: 'text', required, placeholder: '例如：一周后复核在途各票' },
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
    {
      path: 'candidateSet.setId',
      label: '评审对象编号',
      kind: 'text',
      required,
      autoIdPrefix: 'CANDIDATE-SET',
      hint: '系统已生成，一般不用改。它给下面的范围、配置、规则这一组编个号，评审针对的就是这一组',
    },
    { path: 'candidateSet.scope', label: '范围版本', kind: 'text', required, hint: '评审针对哪个试点范围版本，与放行写入时的对象范围同一种写法，如 pilot-scope/intake@v1' },
    {
      path: 'candidateSet.parameters',
      label: '评审时的配置',
      kind: 'text',
      required,
      placeholder: '例如：12 月 9 日导出的价格与路由配置清单',
      hint: '评审的是哪一版业务配置。说得清是哪一天、哪一份即可，日后据此回查',
    },
    {
      path: 'candidateSet.rules',
      label: '规则与合同',
      kind: 'text',
      required,
      placeholder: '例如：12 月版运价规则、现行承运商合同',
      hint: '评审时实际采用的业务规则与对外合同是哪一版',
    },
    { path: 'candidateSet.formedAt', label: '评审对象定下的时间', kind: 'datetime', required },
    {
      path: 'review.objective',
      label: '评审目标',
      kind: 'text',
      required,
      placeholder: '例如：是否从影子运行进入限量生产',
      hint: '这次评审要决定什么，用一句话写。同一目标对同一评审对象只能决定一次',
    },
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
        { path: 'scope', label: '哪里没达标', kind: 'text', required, placeholder: '例如：报关资料仍需手工粘贴录入' },
        { path: 'control', label: '上线期间怎么防', kind: 'text', required, placeholder: '例如：客服双人复核后再提交' },
        { path: 'owner', label: '责任人', kind: 'text', required, placeholder: '姓名或岗位' },
        { path: 'closeBy', label: '最晚何时解决', kind: 'datetime', required },
        { path: 'residualRisk', label: '仍可能出的问题', kind: 'text', required, placeholder: '例如：手工录入偶有错字' },
        { path: 'acceptanceRef', label: '批准依据', kind: 'text', required, placeholder: '例如：评审会纪要编号；谁批准带着它上线' },
      ],
    },
    {
      path: 'review.evidencePack',
      label: '评审依据的材料',
      kind: 'text',
      required,
      placeholder: '例如：验收报告编号，或材料的存放位置',
      hint: '结论凭哪些材料得出。系统不保存材料本身，只记它在哪里',
    },
    { path: 'review.decidedBy', label: '决定人', kind: 'text', required, placeholder: '姓名或岗位', hint: '拍板的人，不一定是填表的人' },
    { path: 'review.decidedAt', label: '决定时间', kind: 'datetime', required },
    { path: 'review.effectiveAt', label: '生效时间', kind: 'datetime', required },
    { path: 'grantedInterval.objectScope', label: '对象范围', kind: 'text' },
    { path: 'grantedInterval.capability', label: '能力', kind: 'text' },
    { path: 'grantedInterval.factKind', label: '事实种类', kind: 'text' },
    { path: 'grantedInterval.authority', label: '由谁写入', kind: 'text' },
    { path: 'grantedInterval.fromAt', label: '起点', kind: 'datetime' },
    { path: 'grantedInterval.toAt', label: '终点（不填即持续有效）', kind: 'datetime' },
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

// —— 表单从页上已知的东西里取候选 ——

/**
 * 表单能从页上取到的候选。字段定义本身（上面几张表单）不带候选，与命令行吃的输入同形；页上打开时用 formWithContext 挂上：
 * 范围格挂已有的范围（写的是名称，照样可以手填一个新的），写入方挂区间册上出现过的，能力与事实种类两格换成一个「写入项」
 * 下拉——那两格要的是一对编码，让人照着敲等于让人背词表。
 */
export interface FormContext {
  writes: readonly { capability: string; factKind: string; label: string }[];
  scopes: readonly GuidedSelectOption[];
  authorities: readonly string[];
}

/** 本公司准入现状里的各项写入，给「写入项」下拉用。两项同名时后面带上能力编码，免得选不准。 */
export function writeOptionsOf(body: AdmissionCoverageResponseBody | null): FormContext['writes'] {
  const writes = (body?.requirements ?? []).map((standing) => ({ capability: standing.capability, factKind: standing.factKind, label: requirementLabel(standing) }));
  const seen = new Map<string, number>();
  for (const write of writes) seen.set(write.label, (seen.get(write.label) ?? 0) + 1);
  return writes
    .map((write) => ((seen.get(write.label) ?? 0) > 1 ? { ...write, label: `${write.label}（${write.capability}）` } : write))
    .sort((left, right) => left.label.localeCompare(right.label, 'zh-Hans-CN'));
}

const scopePaths = new Set(['scope', 'candidateSet.scope', 'interval.objectScope', 'grantedInterval.objectScope']);
const authorityPaths = new Set(['interval.authority', 'grantedInterval.authority']);
const writeKey = (write: { capability: string; factKind: string }) => `${write.capability}:${write.factKind}`;

function contextualField(field: GuidedFieldSpec, context: FormContext): GuidedFieldSpec[] {
  if (scopePaths.has(field.path) && context.scopes.length > 0) {
    return [{ ...field, suggestions: context.scopes, hint: '点开可从已有的范围里选，候选旁写着名称；也可以填一个新的范围编号' }];
  }
  if (authorityPaths.has(field.path) && context.authorities.length > 0) {
    return [{ ...field, suggestions: context.authorities.map((authority) => ({ value: authority, label: authority })), hint: field.hint ?? '由谁在生产上写入。点开可从登记过的写入方里选' }];
  }
  if (field.kind === 'rows' && field.path === 'coverage' && context.scopes.length > 0) {
    return [{ ...field, rowFields: field.rowFields?.map((each) => (each.path === 'predecessor' ? { ...each, suggestions: context.scopes } : each)) }];
  }
  const group = field.path.endsWith('.capability') ? field.path.slice(0, -'.capability'.length) : null;
  if (context.writes.length === 0) return [field];
  if (group !== null) {
    // 人选的是一项写入，能力与事实种类由它带进报文：那两格不画（carried），报文照旧是两格。
    return [
      {
        path: `${group}.write`,
        label: '写入项',
        kind: 'select',
        local: true,
        required: field.required,
        options: context.writes.map((write) => ({ value: writeKey(write), label: write.label })),
        fills: (value) => {
          const picked = context.writes.find((write) => writeKey(write) === value);
          return { [`${group}.capability`]: picked?.capability ?? '', [`${group}.factKind`]: picked?.factKind ?? '' };
        },
      },
      { ...field, carried: true },
    ];
  }
  if (field.path.endsWith('.factKind')) return [{ ...field, carried: true }];
  return [field];
}

/** 一张表单挂上页上的候选。 */
export function formWithContext(definition: GuidedFormDefinition, context: FormContext): GuidedFormDefinition {
  return { ...definition, fields: definition.fields.flatMap((field) => contextualField(field, context)) };
}

export const proposalForms: Record<ProposalCommand, { title: string; describe: string }> = {
  'stage-review': { title: '提议阶段评审', describe: '写明这次评审的对象（哪个范围、当时的配置与规则），并登记 Go 或 No-Go 的结论。登记后不可更改。' },
  resume: { title: '提议恢复', describe: '解除一条暂停。放行证据、一致性核对、盘点与决定人四项缺一不可。' },
  takeover: { title: '提议接管', describe: '原来那条线停写之后，指定范围改由新的一条线写入。' },
};

/**
 * 表单的分组：一张表单二十来格平铺成两列时，人分不出哪几格说的是一件事、哪几格可以不填。组只管摆法，报文照字段定义
 * 生成；没归进任何一组的格由对话框排在最后，不会丢。
 */
export interface FormSection {
  title: string;
  hint?: string;
  paths: readonly string[];
}

export const formSections: Record<'suspend' | ProposalCommand, readonly FormSection[]> = {
  suspend: [
    { title: '暂停范围', paths: ['suspensionId', 'scope'] },
    { title: '暂停原因', paths: ['triggerSource', 'basis', 'evidence'] },
    { title: '执行与生效', paths: ['executedBy', 'occurredAt', 'effectiveAt'] },
    { title: '在途货物', hint: '暂停只拦新委托，不取消、不回退在途的货物；这里写明在途货物如何处理。', paths: ['inTransitNote'] },
  ],
  'stage-review': [
    {
      title: '评审对象',
      hint: '这次评的是哪个范围、哪一版配置与规则。登记后这一组不能再改；范围扩大或配置、规则换了版，要另起一次评审。',
      paths: ['candidateSet.setId', 'candidateSet.scope', 'candidateSet.parameters', 'candidateSet.rules', 'candidateSet.formedAt'],
    },
    { title: '评审结论', paths: ['review.objective', 'review.stage', 'review.verdict', 'review.disposition', 'review.evidencePack', 'review.deviations'] },
    { title: '决定人与时间', paths: ['review.decidedBy', 'review.decidedAt', 'review.effectiveAt'] },
    {
      title: '随决定授予的生产权威区间（可选）',
      hint: '不需要授予时整组留空；需要时除终点外都要填写。',
      paths: ['grantedInterval.objectScope', 'grantedInterval.write', 'grantedInterval.capability', 'grantedInterval.factKind', 'grantedInterval.authority', 'grantedInterval.fromAt', 'grantedInterval.toAt'],
    },
    { title: '与此前范围版本的关系（可选）', paths: ['coverage'] },
  ],
  resume: [
    { title: '恢复对象', paths: ['suspensionId'] },
    { title: '放行依据', paths: ['releaseEvidence', 'consistencyCheck'] },
    { title: '在途盘点', paths: ['inventory.takenAt', 'inventory.entries'] },
    { title: '决定人与时间', paths: ['decidedBy', 'decidedAt', 'effectiveAt'] },
  ],
  takeover: [
    { title: '接管范围', paths: ['interval.objectScope', 'interval.write', 'interval.capability', 'interval.factKind', 'interval.authority', 'interval.fromAt', 'interval.toAt'] },
    { title: '原写入方的现状', paths: ['stopEvidence', 'acceptedFacts', 'pendingExternals', 'actualControl', 'responsibilities', 'nextAction'] },
    { title: '在途盘点', paths: ['inventory.takenAt', 'inventory.entries'] },
    { title: '生效', paths: ['effectiveAt'] },
  ],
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
        ? { tone: 'warning', headline: '已登记，但区间、覆盖关系或下游意图未能追加；请按续办引用补办', lines }
        : { tone: 'danger', headline: `登记未被接受（${answer.outcome ?? answer.verdict}）`, lines };
    case 'INPUT_REJECTED':
      return { tone: 'danger', headline: '输入未通过校验', lines: [answer.message, ...lines] };
    default:
      return { tone: 'warning', headline: '登记结果未知，请按原内容再提交一次，系统会自动续办', lines: [answer.message, ...lines] };
  }
}

const proposalProblems: Record<string, string> = {
  SELF_CONFIRMATION_REFUSED: '提议人不能确认自己的提议，需由另一位操作者确认。',
  NOT_THE_PROPOSER: '只有提议人可以撤回；不同意时不确认即可。',
  PROPOSAL_CLOSED: '这条提议已经结束（已登记、已撤回或被拒绝），不能再操作。',
  PROPOSAL_NOT_FOUND: '找不到这条提议，可能已被删除或编号有误。',
  REGISTRATION_UNDECIDED: '登记结果未知，请按原样再操作一次，系统会自动续办。',
};

const proposalOutcomes: Record<string, { tone: StatusTone; headline: string }> = {
  PROPOSED: { tone: 'success', headline: '已提议，等待另一位操作者确认' },
  ALREADY_PROPOSED: { tone: 'info', headline: '相同内容已有一条待确认的提议，未重复生成' },
  PREVIEW_REFUSED: { tone: 'danger', headline: '预演未通过，未生成提议；请按下列提示修改后重新提议' },
  CONFIRMED: { tone: 'success', headline: '已确认并完成登记' },
  ALREADY_CONFIRMED: { tone: 'info', headline: '这条提议此前已确认并登记' },
  REFUSED: { tone: 'danger', headline: '已确认，但登记未被接受；提议记为被拒绝' },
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

export const proposalCommandLabels: Record<string, string> = { 'stage-review': '阶段评审', resume: '恢复', takeover: '接管', 'admission-rescope': '改归范围' };

export const proposalStateWords: Record<string, { label: string; tone: StatusTone }> = {
  PENDING: { label: '待确认', tone: 'warning' },
  CONFIRMED: { label: '已确认登记', tone: 'success' },
  WITHDRAWN: { label: '已撤回', tone: 'info' },
  REFUSED: { label: '被拒绝', tone: 'danger' },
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
    ? { mayConfirm: false, mayWithdraw: true, note: '这是你的提议：需由另一位操作者确认，你可以撤回。' }
    : { mayConfirm: true, mayWithdraw: false };
}

/** 提议一行的摘要：评审写目标与结论，恢复写哪一条暂停，接管写对象范围与接手的线。 */
export function proposalSummary(proposal: ProposalRecord, scopeLabel: (scope: string) => string = (scope) => scope): string {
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
      return `${scopeLabel(field(payload.interval, 'objectScope'))} 由 ${field(payload.interval, 'authority')} 接管`;
    case 'admission-rescope':
      return `${rescopeItemLabels(payload).length} 项写入改归 ${scopeLabel(field(payload, 'toScope'))}`;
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
