import type { GuidedFieldSpec, GuidedFormDefinition, GuidedFormValues, GuidedSelectOption } from '../../components/guided-form/guided-forms';
import {
  caseEstablishmentFormWith,
  caseEstablishmentPrefill,
  noCaseEstablishmentSources,
  type CaseEstablishmentSources,
} from './case-establishment-form';
import { OWN } from './declaration-handling';
import type { CustomsDecisionKind } from './decisions';

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({
  path,
  label,
  kind: 'text',
  required: true,
  ...extra,
});

const direction = (path: string, label: string): GuidedFieldSpec => ({
  path,
  label,
  kind: 'select',
  required: true,
  options: [
    { value: 'IMPORT', label: '进口' },
    { value: 'EXPORT', label: '出口' },
  ],
});

const guardedActions = [
  { value: 'OUTBOUND_RELEASE', label: '出库' },
  { value: 'LOADING_DEPARTURE', label: '装载出发' },
  { value: 'CROSS_CUSTOMS_MOVEMENT', label: '跨关区移动' },
  { value: 'FINAL_DELIVERY', label: '交付' },
] as const;

const gateAction: GuidedFieldSpec = {
  path: 'action',
  label: '检查哪一步',
  kind: 'select',
  required: true,
  options: guardedActions,
};

const resultLayer: GuidedFieldSpec = {
  path: 'layer',
  label: '结果层',
  kind: 'select',
  required: true,
  options: [
    { value: 'REGULATORY_RECEIPT', label: '海关已接收' },
    { value: 'BUSINESS_ACCEPTANCE', label: '海关已受理' },
    { value: 'PROCESS_DECISION', label: '过程决定' },
    { value: 'ASSESSED_DUTY', label: '核定税费' },
    { value: 'RELEASE_RESULT', label: '放行结果' },
    { value: 'DISPOSITION_DECISION', label: '处置决定' },
  ],
};

const originalHint = '编号或存档引用';

const releaseKind: GuidedFieldSpec = {
  path: 'release.kind',
  label: '放行种类',
  kind: 'select',
  options: [
    { value: 'FULL', label: '完整放行' },
    { value: 'PARTIAL', label: '部分放行' },
    { value: 'CONDITIONAL', label: '附条件放行' },
  ],
};

/**
 * 随申报一起写明由谁报关：选项从供应商协议册来，读回之前只有「本公司自己报」。不必填——不写也能申报，报关费等写了才算得出来。
 * 它不进申报那份报文，交的时候另走一口（decisions 的 submitDeclarationWithHandling）。
 */
function handlingField(options: readonly GuidedSelectOption[]): GuidedFieldSpec {
  return {
    path: 'handling',
    label: '由谁报关',
    kind: 'select',
    options,
    hint: '海关全部放行之后照这份协议算报关费。现在不填也能申报，以后在「报关批次」签补写',
  };
}

function form(fields: readonly GuidedFieldSpec[], validate?: GuidedFormDefinition['validate']): GuidedFormDefinition {
  return validate ? { fields, validate } : { fields };
}

const forms: Record<CustomsDecisionKind, GuidedFormDefinition> = {
  'case-establishment': form([
    text('jurisdiction', '辖区'),
    direction('direction', '方向'),
    text('procedure', '监管程序'),
    text('obligation', '关务义务', { hint: '指名这一次申报，写成「义务名/运单号」；辖区、方向、程序、义务四项相同即同一张清关单' }),
    { path: 'parcels', label: '包裹号', kind: 'string-list', required: true, hint: '一行一个包裹号；同一票的几件建在同一张里' },
    {
      path: 'roles',
      label: '参与方角色',
      kind: 'rows',
      required: true,
      rowLabel: '角色',
      hint: '从待建清关单点进来时，照这个客户同一监管程序最近的一张带出；没有先例的留空。建好之后改不了，提交前请核对',
      rowFields: [
        text('role', '角色', { hint: '例如申报人' }),
        text('party', '参与方', { hint: '公司主体，或代理报关的供应商' }),
        text('authority', '授权依据', { hint: '海关备案号，或委托报关协议号；这一家用过的会列出来' }),
      ],
    },
  ]),
  'readiness-registration': form([
    text('unitId', '报关批次'),
    text('basisRef', '就绪依据', { hint: '资料核对单或存档引用' }),
    { path: 'judgedAt', label: '判定时间', kind: 'datetime', required: true },
  ]),
  'readiness-revocation': form([
    text('unitId', '报关批次'),
    text('cause', '撤销原因'),
    { path: 'at', label: '撤销时间', kind: 'datetime', required: true },
  ]),
  'obligation-catalog': form([
    text('caseRef', '清关单'),
    { path: 'registeredAt', label: '建立时间', kind: 'datetime', required: true },
  ]),
  'obligation-item': form(
    [
      text('caseRef', '清关单'),
      text('obligation', '义务', { hint: '例如：申报、放行、税费' }),
      text('scope', '范围', { hint: '例如报关批次号' }),
      {
        path: 'state',
        label: '现况',
        kind: 'select',
        required: true,
        options: [
          { value: 'CONCLUDED', label: '已了结' },
          { value: 'HANDED_OVER', label: '已移交' },
          { value: 'UNRESOLVED', label: '未解决' },
          { value: 'CONFLICT', label: '冲突' },
        ],
      },
      text('basis', '依据', { hint: '例如放行回执的标识' }),
      text('handedTo', '接收责任方', { required: false, hint: '已移交时填写' }),
      { path: 'conflictsWith', label: '相互矛盾的事实', kind: 'string-list', hint: '冲突时填写，至少两条，一行一条' },
      {
        path: 'appliesFrom',
        label: '从何时起适用',
        kind: 'datetime',
        required: true,
        hint: '情况变了就用更晚的时间再登一版，从那一刻起顶替前一版',
      },
    ],
    // 承接对象与冲突依据只属各自那一格，服务端双向拒；这里先说清，免得一次提交白跑。
    (_values, payload) => {
      const conflicts = (payload.conflictsWith as string[] | undefined) ?? [];
      if (payload.state === 'HANDED_OVER' && !payload.handedTo) return '已移交要填接收责任方';
      if (payload.state !== 'HANDED_OVER' && payload.handedTo) return '接收责任方只在已移交时填写';
      if (payload.state === 'CONFLICT' && new Set(conflicts).size < 2) return '冲突要填至少两条相互矛盾的事实';
      if (payload.state !== 'CONFLICT' && conflicts.length > 0) return '相互矛盾的事实只在冲突时填写';
      return null;
    },
  ),
  'submission-authorization': form([text('unitId', '报关批次')]),
  'declaration-submission': form([
    text('unitId', '报关批次'),
    text('caseId', '清关单'),
    text('procedure', '监管程序'),
    { path: 'members', label: '成员包裹号', kind: 'string-list', required: true },
    text('dossier', '申报资料快照引用'),
    text('roles', '角色快照引用'),
    text('target', '申报通道'),
    handlingField([{ value: OWN, label: '本公司自己报（没有报关费）' }]),
  ]),
  'release-gate-verification': form([text('scope', '申报范围（报关批次）'), gateAction, text('boundary', '边界（监管程序）')]),
  'case-closure': form([
    text('caseId', '清关单'),
    { path: 'cutoffAt', label: '截点', kind: 'datetime', required: true },
  ]),
  'manual-lodgement': form([
    text('version', '提交版本', { hint: '在「申报记录」签点那一行就会带进来' }),
    text('original', '递交凭据', { hint: '回单、邮件或受理单的编号或存档引用' }),
    { path: 'lodgedAt', label: '实际递交时间', kind: 'datetime', hint: '不填则取现在；不能晚于现在，也不能早于这一版形成的时间' },
    text('reference', '受理号', { required: false, hint: '对方给的受理号' }),
  ]),
  'external-result-entry': form(
    [
      text('sourceId', '结果标识', { hint: '同一份回执只用一个；系统会加上 MANUAL/' }),
      resultLayer,
      text('role', '发出机构角色'),
      text('rawSemantics', '回执原文'),
      text('claimedVersion', '对应申报版本'),
      { path: 'attempt', label: '第几次提交', kind: 'integer', required: true },
      text('scope', '申报范围（报关批次）'),
      { path: 'occurredAt', label: '回执上的业务时间', kind: 'datetime', required: true },
      text('original', '所凭原件', { hint: originalHint }),
      text('correctsSourceId', '更正哪一条', { required: false, hint: '更正人工录入的结果时带上 MANUAL/；更正接口送来的结果要另有「更正接口送来的海关结果」授予' }),
      releaseKind,
      text('release.authority', '放行机构', { required: false }),
      text('release.condition', '放行条件', { required: false, hint: '附条件放行时填写' }),
    ],
    // 放行三格与结果层对不上时不替人改：把放行内容悄悄去掉再交，一份放行回执就会被记成低一层的结果，而结果不可改写。
    (_values, payload) => {
      const release = payload.release as { kind?: string; authority?: string; condition?: string } | undefined;
      if (payload.layer !== 'RELEASE_RESULT') {
        return release
          ? '结果层不是放行结果，放行种类、放行机构与放行条件要留空；这份是放行回执的话，请把结果层改成放行结果'
          : null;
      }
      if (!release?.kind || !release.authority) return '放行结果要填放行种类和放行机构';
      if (release.kind === 'CONDITIONAL' && !release.condition) return '附条件放行要填写条件';
      if (release.kind === 'FULL' && release.condition) return '完整放行不带放行条件';
      return null;
    },
  ),
  'manifest-reference-entry': form([
    text('manifestId', '舱单号'),
    text('version', '版本'),
    text('procedure', '监管程序'),
    direction('direction', '方向'),
    text('scope', '范围'),
    text('carrier', '责任承运商'),
    text('original', '所凭原件', { hint: originalHint }),
  ]),
  'manifest-revision-entry': form([
    text('manifestId', '舱单号'),
    text('version', '新版本'),
    text('scope', '新范围'),
    text('carrier', '责任承运商'),
    text('original', '所凭原件', { hint: originalHint }),
  ]),
  'regulatory-restriction': form([
    text('restrictionId', '限制标识', { hint: '给这条限制起的标识，解除时要用' }),
    text('decision', '依据的海关结果', { hint: '那条海关结果的标识' }),
    { path: 'constrains', label: '限制哪几步', kind: 'choices', required: true, options: guardedActions },
  ]),
  'regulatory-restriction-release': form([text('restrictionId', '要解除的限制'), text('result', '依据的海关结果', { hint: '那条放行或决定的标识' })]),
};

export function customsDecisionForm(kind: CustomsDecisionKind): GuidedFormDefinition {
  return forms[kind];
}

/** 申报提交表单，「由谁报关」换上读回来的那几份协议。 */
export function declarationSubmissionFormWith(options: readonly GuidedSelectOption[]): GuidedFormDefinition {
  const base = forms['declaration-submission'];
  return { ...base, fields: base.fields.map((field) => (field.path === 'handling' ? handlingField(options) : field)) };
}

/** 建立清关单的表单，接上读回来的候选。 */
export function caseEstablishmentForm(sources: CaseEstablishmentSources): GuidedFormDefinition {
  return caseEstablishmentFormWith(forms['case-establishment'], sources);
}

export type CustomsDecisionPrefill = Partial<Record<CustomsDecisionKind, GuidedFormValues>>;

/** 只留行上的原始标识：空的、占位的横线、几项并成一格的都不带。 */
function known(values: Record<string, string | undefined>): GuidedFormValues {
  const out: GuidedFormValues = {};
  for (const [path, value] of Object.entries(values)) {
    if (value && value !== '—' && !value.includes('\n')) out[path] = value;
  }
  return out;
}

/**
 * 清关列表的一行给哪一口带哪几格。按口分开写，不按格名合并：「版本」在线下递交上是申报版本，在舱单上是舱单版本。
 * 只带指名已有单据的格。新版本号、更正对象这类要人判断的格不带——带了就会被原样交出去。
 * 申报范围与边界：放行检查与海关结果按报关批次与它的监管程序判。
 * establishment 只有待建的一行用得上：关务义务的写法与参与方角色照先例带。
 */
export function customsDecisionPrefill(
  row: { key: string; values: Record<string, string> },
  establishment: CaseEstablishmentSources = noCaseEstablishmentSources,
): CustomsDecisionPrefill {
  const v = row.values;
  switch (row.key.slice(0, row.key.indexOf(':'))) {
    case 'case':
      return {
        'declaration-submission': known({ caseId: v.id, handling: v.handlingChoice }),
        'obligation-catalog': known({ caseRef: v.id }),
        'obligation-item': known({ caseRef: v.id }),
        'case-closure': known({ caseId: v.id }),
      };
    case 'unit':
      return {
        'readiness-registration': known({ unitId: v.id }),
        'readiness-revocation': known({ unitId: v.id }),
        'submission-authorization': known({ unitId: v.id }),
        'declaration-submission': known({ unitId: v.id, caseId: v.caseId, procedure: v.procedure, handling: v.handlingChoice }),
        'external-result-entry': known({ scope: v.id }),
        'release-gate-verification': known({ scope: v.id, boundary: v.procedure }),
      };
    case 'snapshot':
      return {
        'declaration-submission': known({ unitId: v.unit, procedure: v.procedure, dossier: v.dossier, roles: v.roles }),
        'manual-lodgement': known({ version: v.version }),
      };
    case 'submission':
      return {
        'manual-lodgement': known({ version: v.version }),
        'external-result-entry': known({ claimedVersion: v.version, scope: v.unit }),
      };
    case 'manifest':
      return { 'manifest-revision-entry': known({ manifestId: v.manifest, carrier: v.carrier }) };
    case 'pending':
      return { 'case-establishment': caseEstablishmentPrefill(v, establishment) };
    default:
      return {};
  }
}
