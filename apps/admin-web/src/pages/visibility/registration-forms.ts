// 追踪规则、对客显示与通知、索赔范围与申请人三页各册，外加录入预计到达的逐格表单（纯 TypeScript，node:test 钉着）。
//
// 表单装出的就是受控登记命令 parcel-ve-register 吃的那一份快照，只差 tenantId 一格：在线口的租户取登录的操作者，带了即拒。
// 键与形状照服务端 VE 登记的译装（registrationjson 包）写；同一版里两条管同一件事、要告诉客户却没写文案这类，都归受理门答。
//
// 异常信号类型与可信度在分诊、异常告知、动态矛盾、放行拦截四册里都是下拉：取用语词典 exception-signal、signal-confidence 两册的码，
// 那是系统会报上来的那几种，册外的码登进去也匹配不上任何一条信号。

import type { GuidedFieldSpec, GuidedFormDefinition, GuidedSelectOption } from '../../components/guided-form/guided-forms';
import { labelFor, scopeLabels } from '../../vocabulary/status';
import type { VisibilityCatalogueKind } from './catalogue-api';
import { sourceContextLabels } from './presentation';

/** 有逐格表单的各口：七本规则册、两本索赔前置册，外加录入预计到达；索赔材料收讫在「索赔与追偿」的索赔详情里逐件登，不走这里。 */
export type VisibilityFormKind = VisibilityCatalogueKind | 'ETA_ENTRY';

/** 挑选框的候选，都取已有的读口；读不回时是空表，格照样能手填。 */
export interface VisibilityFormChoices {
  customers: readonly GuidedSelectOption[];
  /** 怎么通知要跟着的那几版「异常告不告诉」规则。 */
  toldVersions: readonly GuidedSelectOption[];
  /** 可以索赔的类型：随产品的几种加上租户在「类型与材料」登记的。两处都读回才给，给了就是选单。 */
  claimKinds: readonly GuidedSelectOption[];
  /**
   * 生效的客户合同，带合同指名的客户账户。读回来了才给，给了就是选单：可索赔范围按合同号对，手抄的编号对不上一份合同，那份合同下的
   * 索赔就一直找不到范围。
   */
  contracts: readonly ContractChoice[];
}

export interface ContractChoice extends GuidedSelectOption {
  /** 合同指名的客户账户；合同正文没登记时缺席。 */
  customer?: string;
}

export const emptyVisibilityFormChoices: VisibilityFormChoices = { customers: [], toldVersions: [], claimKinds: [], contracts: [] };

function optionsOf(labels: Readonly<Record<string, string>>): GuidedSelectOption[] {
  return Object.entries(labels).map(([value, label]) => ({ value, label }));
}

function codes(values: readonly string[]): GuidedSelectOption[] {
  return values.map((value) => ({ value, label: labelFor(value) }));
}

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({
  path,
  label,
  kind: 'text',
  required: true,
  ...extra,
});

const signalKindOptions = () => optionsOf(scopeLabels('exception-signal'));
const confidenceOptions = () => optionsOf(scopeLabels('signal-confidence'));

/** 源上下文：译装认的六个，词取物流动态那份词表。 */
const sourceOptions: GuidedSelectOption[] = [
  'PARCEL_SHIPMENT',
  'NETWORK_ROUTING',
  'NODE_OPERATIONS',
  'TRANSPORT_FULFILLMENT',
  'CUSTOMS_COMPLIANCE',
  'WAREHOUSE_FULFILLMENT',
].map((value) => ({ value, label: sourceContextLabels[value] }));

/** 标准里程碑的建议值：用语词典「物流动态 · 标准里程碑」那一段的码；里程碑是开放词表，册外的照样能填。 */
const milestoneSuggestions = codes([
  'PICKED_UP',
  'IN_TRANSIT',
  'DEPARTED',
  'ARRIVED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'DELIVERY_FAILED',
  'CUSTOMS_SUBMITTED',
  'CUSTOMS_HOLD',
  'CUSTOMS_MOVEMENT',
  'CUSTOMS_CLEARED',
  'EXCEPTION',
]);

/**
 * 各源事实类型的建议值：产品各上下文真会报上来的那几种，照一件包裹走的先后排（定义在 visibility-exception 各消费侧适配器的
 * 类型词里）。写成别的词也登得进，但永远对不上一条事实，那一类动态就一直未归类——所以只列真有的。
 */
const factKindSuggestions = codes([
  'initial-route-formed',
  'initial-route-no-current-route',
  'offsite-pickup',
  'node-intake',
  'warehouse-outbound-confirmed',
  'movement-departure',
  'movement-in-transit',
  'movement-arrival',
  'handover-handed-over',
  'handover-pending-confirmation',
  'handover-refused',
  'customs-case-established',
  'declaration-submission-formed',
  'external-result-regulatory-receipt',
  'external-result-business-acceptance',
  'external-result-process-decision',
  'external-result-assessed-duty',
  'external-result-release-full',
  'external-result-release-partial',
  'external-result-release-conditional',
  'external-result-disposition-decision',
  'external-carrier-tracking',
  'exception-journey-alternate',
  'exception-journey-return',
  'effective-delivery',
  'effective-delivery-revoked',
  'final-outcome-adopted',
  'final-outcome-not-adopted',
  'final-outcome-revoked',
]);

const headerFields: readonly GuidedFieldSpec[] = [
  text('version', '版本号', { hint: '给这一版起个编号，如 VE-MAP-V2；用过的不能再用' }),
  text('approvedBy', '批准人'),
  { path: 'effectiveFrom', label: '从何时起用', kind: 'datetime', required: true },
  { path: 'effectiveTo', label: '用到何时', kind: 'datetime', hint: '一般不填：登了新的一版，这一版到新版起用时自动截止' },
];

/** 可索赔范围与代提名单一份只有一条在用：改它要指名换下哪一版，不写就当头一次登。 */
const replacesField: GuidedFieldSpec = { path: 'replaces', label: '换下哪一版', kind: 'text', hint: '头一次登不填；改已有的，写现在在用那一版的版本号' };

const dimensions: readonly [string, string][] = [
  ['milestones', '物流状态'],
  ['eta', '预计送达'],
  ['final', '最终结果'],
  ['note', '备注'],
];

const dimensionStateOptions: GuidedSelectOption[] = [
  { value: 'SHOWN', label: '显示' },
  { value: 'PENDING_CONFIRMATION', label: '待确认' },
  { value: 'NOT_DISCLOSED', label: '不显示' },
];

function customerField(choices: VisibilityFormChoices): GuidedFieldSpec {
  return text('customer', '客户', { suggestions: choices.customers });
}

/** 一口的逐格表单。choices 只供挑选，不进报文；读不回时传空表。 */
export function visibilityRegistrationForm(kind: VisibilityFormKind, choices: VisibilityFormChoices): GuidedFormDefinition {
  switch (kind) {
    case 'MILESTONE_MAPPING':
      return {
        fields: [
          ...headerFields,
          {
            path: 'entries',
            label: '归类条目',
            kind: 'rows',
            required: true,
            rowLabel: '条目',
            hint: '同一版里同一环节的同一动态只能写一条',
            rowFields: [
              { path: 'source', label: '环节', kind: 'select', required: true, options: sourceOptions },
              text('factKind', '报上来的动态', { suggestions: factKindSuggestions }),
              text('milestone', '归成的状态', { suggestions: milestoneSuggestions }),
            ],
          },
        ],
      };
    case 'TRIAGE_RULE':
      return {
        fields: [
          ...headerFields,
          {
            path: 'entries',
            label: '分流条目',
            kind: 'rows',
            required: true,
            rowLabel: '条目',
            rowFields: [
              { path: 'kind', label: '异常信号', kind: 'select', required: true, options: signalKindOptions() },
              { path: 'confidence', label: '可信度', kind: 'select', required: true, options: confidenceOptions() },
              { path: 'outcome', label: '怎么处理', kind: 'select', required: true, options: codes(['AUTO_ESTABLISH', 'ATTACH_TO_EXISTING', 'MANUAL_REVIEW', 'NO_CASE']) },
              text('team', '负责团队', { shownWhen: (row) => row.outcome === 'AUTO_ESTABLISH', hint: '自动立案的案件交给谁' }),
            ],
          },
        ],
      };
    case 'CONFLICT_SIGNAL_RULE':
    case 'DEPARTURE_GATE_SIGNAL_RULE':
      return {
        fields: [
          { path: 'signalKind', label: '记成哪类信号', kind: 'select', required: true, options: signalKindOptions() },
          text('version', '版本号'),
          { path: 'confidence', label: '可信度依据', kind: 'select', required: true, options: confidenceOptions() },
          text('approvedBy', '批准人'),
        ],
      };
    case 'NOTIFICATION_POLICY':
      return {
        fields: [
          text('policy', '跟着哪一版异常告不告诉', { suggestions: choices.toldVersions, hint: '填那一版的版本号；一版只能写一次' }),
          text('channel', '通知渠道', { suggestions: codes(['EMAIL']) }),
          text('deadlineAfter', '多久之内', { placeholder: '72h', hint: '写时长，如 72h、1h30m；必须大于零' }),
          text('obligation', '怎样算通知到', { suggestions: codes(['CUSTOMER_NOTIFIED']) }),
          text('approvedBy', '批准人'),
        ],
      };
    case 'DISCLOSURE_POLICY':
      return {
        fields: [
          ...headerFields,
          {
            path: 'entries',
            label: '各客户的显示口径',
            kind: 'rows',
            required: true,
            rowLabel: '客户',
            hint: '每个客户一条；四项各选显示、待确认或不显示，显示的写上用哪一份文案',
            rowFields: [
              customerField(choices),
              ...dimensions.flatMap(([dimension, label]): GuidedFieldSpec[] => [
                { path: `${dimension}.state`, label, kind: 'select', required: true, options: dimensionStateOptions },
                text(`${dimension}.content`, `${label}的文案`, { shownWhen: (row) => row[`${dimension}.state`] === 'SHOWN' }),
              ]),
            ],
          },
        ],
      };
    case 'EXCEPTION_DISCLOSURE_RULE':
      return {
        fields: [
          ...headerFields,
          {
            path: 'entries',
            label: '告知条目',
            kind: 'rows',
            required: true,
            rowLabel: '条目',
            hint: '同一版里同一客户、同一异常类型、同一可信度只能写一条',
            rowFields: [
              customerField(choices),
              { path: 'signalKind', label: '异常类型', kind: 'select', required: true, options: signalKindOptions() },
              { path: 'confidence', label: '可信度', kind: 'select', required: true, options: confidenceOptions() },
              {
                path: 'disclosable',
                label: '告诉客户吗',
                kind: 'select',
                required: true,
                asBoolean: true,
                options: [
                  { value: 'true', label: '告诉客户' },
                  { value: 'false', label: '不告诉' },
                ],
              },
              {
                path: 'autoRelease',
                label: '告诉之前',
                kind: 'select',
                required: true,
                asBoolean: true,
                shownWhen: (row) => row.disclosable === 'true',
                options: [
                  { value: 'true', label: '不用再确认' },
                  { value: 'false', label: '要再有人确认一次' },
                ],
              },
              text('content', '文案', { shownWhen: (row) => row.disclosable === 'true' }),
            ],
          },
        ],
      };
    case 'CLAIM_ELIGIBILITY':
      return {
        // 客户要与合同指名的那一个对上：对不上时资格审核拿索赔所属客户去找范围，永远找不到这一条，而这里却显示已设。
        validate: (_values, payload) => {
          const named = choices.contracts.find((contract) => contract.value === payload.contract)?.customer;
          return named !== undefined && payload.customer !== named ? `这份合同指名的客户是 ${named}，客户请填这一个` : null;
        },
        fields: [
          text('version', '版本号'),
          replacesField,
          text('approvedBy', '批准人'),
          choices.contracts.length > 0
            ? { path: 'contract', label: '合同', kind: 'select', required: true, options: choices.contracts, hint: '只列生效的客户合同' }
            : text('contract', '合同', { hint: '填客户合同的合同号' }),
          customerField(choices),
          {
            path: 'coveredKinds',
            label: '可索赔的类型',
            kind: 'rows',
            required: true,
            rowLabel: '类型',
            itemPath: 'kind',
            // 租户登记的类型，引用的是系统给的代码；让人手写等于要他去抄一串码，所以候选读得全时只给选。
            rowFields: [
              choices.claimKinds.length > 0
                ? { path: 'kind', label: '索赔类型', kind: 'select', required: true, options: choices.claimKinds, hint: '没有要的类型，先到「类型与材料」加上' }
                : text('kind', '索赔类型', { suggestions: optionsOf(scopeLabels('claim-kind')) }),
            ],
          },
        ],
      };
    case 'CLAIM_AUTHORIZATION':
      return {
        fields: [
          text('version', '版本号'),
          replacesField,
          text('approvedBy', '批准人'),
          customerField(choices),
          {
            path: 'applicants',
            label: '可以代提索赔的人',
            kind: 'rows',
            rowLabel: '代提人',
            itemPath: 'applicant',
            emitEmptyArray: true,
            hint: '一个都不填，就是这家客户没有人能代提',
            rowFields: [text('applicant', '代提人')],
          },
        ],
      };
    case 'ETA_ENTRY':
      return {
        fields: [
          text('parcel', '包裹号'),
          text('milestone', '到哪个里程碑', { suggestions: milestoneSuggestions }),
          {
            path: 'source',
            label: '从哪来',
            kind: 'select',
            required: true,
            options: [
              { value: 'CARRIER_PROVIDED', label: '承运商告知的' },
              { value: 'OPERATOR_DERIVED', label: '我们自己估的' },
            ],
            hint: '两种各算各的',
          },
          { path: 'rangeFrom', label: '最早', kind: 'datetime', required: true },
          { path: 'rangeTo', label: '最晚', kind: 'datetime', required: true, hint: '要晚于最早；只知道一个时间点时照材料给出前后的余量' },
          text('confidence', '可信度'),
          text('original', '所凭原件', { hint: '承运商邮件、通话记录或内部估算单的编号或存档引用' }),
        ],
      };
  }
}

/**
 * 表单装出的报文 → 登记口吃的快照。只有异常告知要补一格：不告诉客户时「怎么发出」收起了，快照里照命令行的写法写 false
 * （译装对缺席也读成 false，补上是为了两口写出同一份）。
 */
export function visibilitySnapshotOf(kind: VisibilityFormKind, payload: unknown): unknown {
  if (kind !== 'EXCEPTION_DISCLOSURE_RULE' || typeof payload !== 'object' || payload === null || Array.isArray(payload)) return payload;
  const document = payload as Record<string, unknown>;
  if (!Array.isArray(document.entries)) return payload;
  return {
    ...document,
    entries: document.entries.map((entry) =>
      typeof entry === 'object' && entry !== null && !('autoRelease' in entry) ? { ...entry, autoRelease: false } : entry,
    ),
  };
}
