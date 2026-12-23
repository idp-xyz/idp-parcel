// 清关设置、税费与扣货两页各登记口，外加清关单页登记监管凭证的逐格表单（纯 TypeScript，node:test 钉着）。
//
// 表单装出的就是受控登记命令 parcel-customs-register 吃的那一份快照，只差 tenantId 一格：在线口的租户取登录的操作者，带了即拒。
// 键与形状照服务端清关登记的译装（registrationjson 包）写；监管程序、辖区、读法这些是租户的引用，表单不替租户挑默认值。
//
// 放行检查要判得出来，目录、税费付款规则、毛重差异规则三样都得登（目录写明不受放行检查的那一步除外）：两条规则里
// 「不是这一步的前提」也算登了。三张表单的提示照这一条写，见 presentation.ts 的 registrationFormHints。

import {
  type GuidedFieldSpec,
  type GuidedFormDefinition,
  type GuidedSelectOption,
} from '../../components/guided-form/guided-forms';
import { labelFor } from '../../vocabulary/status';
import type { CustomsRegistrationKind, DutyRegistrationKind } from './api';

/** 有逐格表单的各口：配置登记各口与税费两口；监管凭证摆在清关单页，表单也在这里。 */
export type CustomsFormKind = CustomsRegistrationKind | DutyRegistrationKind;

/** 挑选框的候选，都取已有的读口；读不回时是空表，格照样能手填。 */
export interface CustomsFormChoices {
  /** 租户启用着的国家 / 地区。 */
  countries: readonly GuidedSelectOption[];
  /** 已登的口岸。 */
  ports: readonly GuidedSelectOption[];
  /** 网络目录里的网点。 */
  nodes: readonly GuidedSelectOption[];
  /** 基础数据里重量一类的单位。 */
  weightUnits: readonly GuidedSelectOption[];
  /** 放行检查项目里已登的监管程序。 */
  boundaries: readonly GuidedSelectOption[];
  /** 基础数据目录里的全部国家 / 地区，不论启用没有：辖区覆盖哪些国家是辖区的事实，不是租户做哪国生意。 */
  catalogueCountries: readonly GuidedSelectOption[];
  /** 随产品发布的国家组，连同成员，给辖区覆盖成批填名单用。 */
  countryGroups: readonly CountryGroupChoice[];
  /** 建案要求规则里已经出现过的辖区。 */
  jurisdictions: readonly GuidedSelectOption[];
}

export interface CountryGroupChoice extends GuidedSelectOption {
  members: readonly string[];
}

export const emptyCustomsFormChoices: CustomsFormChoices = {
  countries: [],
  ports: [],
  nodes: [],
  weightUnits: [],
  boundaries: [],
  catalogueCountries: [],
  countryGroups: [],
  jurisdictions: [],
};

function codes(values: readonly string[], scope?: string): GuidedSelectOption[] {
  return values.map((value) => ({ value, label: labelFor(value, scope) }));
}

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({
  path,
  label,
  kind: 'text',
  required: true,
  ...extra,
});

const appliesFrom: GuidedFieldSpec = { path: 'appliesFrom', label: '从何时起用', kind: 'datetime', required: true };

const directionField: GuidedFieldSpec = {
  path: 'direction',
  label: '方向',
  kind: 'select',
  required: true,
  options: codes(['EXPORT', 'IMPORT']),
};

/** 受放行检查约束的动作四值。 */
const actionField: GuidedFieldSpec = {
  path: 'action',
  label: '检查哪一步',
  kind: 'select',
  required: true,
  options: codes(['OUTBOUND_RELEASE', 'LOADING_DEPARTURE', 'CROSS_CUSTOMS_MOVEMENT', 'FINAL_DELIVERY']),
};

function gateKeyFields(choices: CustomsFormChoices): GuidedFieldSpec[] {
  return [
    actionField,
    text('boundaryRef', '监管程序', { suggestions: choices.boundaries }),
    {
      path: 'scopeRef',
      label: '报关批次',
      kind: 'text',
      hint: '不填即这个监管程序下全部报关批次；个别批次例外时才填批次号',
    },
  ];
}

/** 两条门禁规则的二选一：选「不是这一步的前提」报文写 notAPrecondition: true，另一边不写这一格（缺省即假）。 */
function precondition(label: string, waived: string, checked: string): GuidedFieldSpec {
  return {
    path: 'notAPrecondition',
    label,
    kind: 'select',
    required: true,
    asBoolean: true,
    omitWhenFalse: true,
    options: [
      { value: 'false', label: checked },
      { value: 'true', label: waived },
    ],
  };
}

/** 付款核对的覆盖三值；PARTIAL 在全局词表里是「部分放行」，这里取 duty-coverage 那一册的「部分覆盖」。 */
const coverageOptions: GuidedSelectOption[] = [
  { value: 'NONE', label: labelFor('NONE') },
  { value: 'PARTIAL', label: labelFor('PARTIAL', 'duty-coverage') },
  { value: 'COVERED', label: labelFor('COVERED') },
];

const checked = (values: Record<string, unknown>) => values.notAPrecondition === 'false';

/** 一口的逐格表单。choices 只供挑选，不进报文；读不回时传空表。 */
export function customsRegistrationForm(kind: CustomsFormKind, choices: CustomsFormChoices): GuidedFormDefinition {
  switch (kind) {
    case 'candidate-port':
      return {
        fields: [
          text('portRef', '口岸编码'),
          { path: 'displayName', label: '显示名称', kind: 'text', hint: '可不填，不填就以口岸编码称呼' },
          text('country', '所在国家 / 地区', { suggestions: choices.countries, hint: '须是本公司启用着的' }),
          appliesFrom,
        ],
      };
    case 'declaration-path':
      return {
        fields: [
          text('pathRef', '路径编码'),
          text('portRef', '经哪个口岸', { suggestions: choices.ports }),
          directionField,
          text('declarationMode', '申报模式'),
          appliesFrom,
        ],
      };
    case 'node-zone':
      return {
        fields: [
          text('nodeRef', '网点', { suggestions: choices.nodes }),
          text('zoneRef', '关务区域', {
            suggestions: choices.countries,
            hint: '填国家 / 地区码，如 CN、US。清关单只管它辖区里的动作，系统靠这一格认出网点在哪国；写成别的码，进口清关单在出口国也会卡货',
          }),
          { ...appliesFrom, label: '从何时起', hint: '填网点实际归入的时间。放行检查按货动的那一刻找区域，起点登晚了，之前做过的动作重新检查也过不了' },
        ],
      };
    case 'interpretation-rule':
      return {
        fields: [
          {
            path: 'resultLayer',
            label: '海关结果哪一层',
            kind: 'select',
            required: true,
            options: codes([
              'REGULATORY_RECEIPT',
              'BUSINESS_ACCEPTANCE',
              'PROCESS_DECISION',
              'ASSESSED_DUTY',
              'RELEASE_RESULT',
              'DISPOSITION_DECISION',
            ]),
          },
          text('jurisdictionRef', '辖区'),
          text('ruleRef', '读法'),
          appliesFrom,
        ],
      };
    case 'case-requirement':
      return {
        fields: [
          text('jurisdictionRef', '辖区'),
          directionField,
          text('procedureRef', '监管程序'),
          {
            path: 'required',
            label: '要不要立清关单',
            kind: 'select',
            required: true,
            asBoolean: true,
            options: [
              { value: 'true', label: '要立' },
              { value: 'false', label: '不用立' },
            ],
          },
          text('basis', '依据'),
        ],
      };
    case 'jurisdiction-coverage':
      return {
        fields: [
          text('jurisdictionRef', '辖区', { suggestions: choices.jurisdictions, hint: '与「何时要立清关单」里写的辖区同一个写法' }),
          // 国家组只是填名单的省事办法，不进报文：成员照登记这一刻的名单落进下面各行，之后国家组变了不会带着这一版变。
          ...(choices.countryGroups.length > 0
            ? [
                {
                  path: 'countryGroup',
                  label: '按国家组填名单',
                  kind: 'select',
                  local: true,
                  options: choices.countryGroups,
                  hint: '选一个国家组，它的成员就填进下面的名单；填进来的照样能增删',
                  fills: (value: string) => {
                    const group = choices.countryGroups.find((candidate) => candidate.value === value);
                    return group ? { countries: group.members.map((code) => ({ country: code })) } : undefined;
                  },
                } satisfies GuidedFieldSpec,
              ]
            : []),
          {
            path: 'countries',
            label: '覆盖的国家 / 地区',
            kind: 'rows',
            required: true,
            rowLabel: '国家 / 地区',
            itemPath: 'country',
            rowFields: [text('country', '国家 / 地区', { suggestions: choices.catalogueCountries, placeholder: '两位代码，如 DE' })],
          },
          { ...appliesFrom, label: '从何时起' },
          text('basis', '依据'),
        ],
      };
    case 'gate-catalog':
      return {
        fields: [
          ...gateKeyFields(choices),
          {
            path: 'notGuarded',
            label: '这一步不受放行检查',
            kind: 'boolean',
            omitWhenFalse: true,
            hint: '不勾：这一步要等海关放行才放过',
          },
          { path: 'registeredAt', label: '登记时刻', kind: 'datetime', required: true },
        ],
      };
    case 'duty-payment-gate-rule':
      return {
        fields: [
          ...gateKeyFields(choices),
          precondition('税费付款这一道', '税费付款不是这一步的前提', '要看税费付款核对的结果'),
          { path: 'acceptCoverage', label: '覆盖情况', kind: 'choices', required: true, options: coverageOptions, shownWhen: checked },
          {
            path: 'acceptDelta',
            label: '差额',
            kind: 'choices',
            required: true,
            options: codes(['NO_DELTA', 'SHORT', 'EXCESS']),
            shownWhen: checked,
          },
          {
            path: 'acceptValidity',
            label: '有效性',
            kind: 'choices',
            required: true,
            options: codes(['VALID', 'INVALIDATED']),
            shownWhen: checked,
            hint: '三项都勾上算放过的结果；待确认、冲突的核对结果不能算放过',
          },
        ],
      };
    case 'weight-discrepancy-gate-rule':
      return {
        fields: [
          ...gateKeyFields(choices),
          precondition('毛重差异这一道', '不比毛重', '实测与申报毛重之差不超过容差才放过'),
          { path: 'maxDelta', label: '容差', kind: 'decimal', required: true, allowZero: true, shownWhen: checked },
          text('unit', '重量单位', { suggestions: choices.weightUnits, shownWhen: checked }),
        ],
      };
    case 'payer-requirement':
      return {
        fields: [
          text('procedureRef', '监管程序', { suggestions: choices.boundaries }),
          {
            path: 'payerRequired',
            label: '付款流水上要不要写明付款人',
            kind: 'select',
            required: true,
            asBoolean: true,
            options: [
              { value: 'true', label: '必须写明' },
              { value: 'false', label: '不用' },
            ],
          },
        ],
      };
    case 'duty-collaboration':
      return {
        fields: [
          {
            path: 'kind',
            label: '付款依据',
            kind: 'select',
            required: true,
            options: [
              { value: 'ASSESSED_DUTY', label: '按海关核定税费付' },
              { value: 'EXPLICITLY_NOT_REQUIRED', label: labelFor('EXPLICITLY_NOT_REQUIRED') },
            ],
          },
          text('dutyRef', '核定税费', { shownWhen: (values) => values.kind === 'ASSESSED_DUTY' }),
          text('dutyRef', '哪一笔不用付', { required: false, hint: '海关已经核下来的，一笔登一份；一笔都还没核就空着，说的是整批', shownWhen: (values) => values.kind === 'EXPLICITLY_NOT_REQUIRED' }),
          text('noPayBasis', '无需付款的依据', { shownWhen: (values) => values.kind === 'EXPLICITLY_NOT_REQUIRED' }),
          text('scopeRef', '申报范围'),
          text('obligorRef', '法定义务人'),
          text('requirementRef', '付款要求来源'),
          text('targetRef', '交接给谁'),
        ],
      };
    case 'duty-payment-verification':
      return {
        fields: [
          text('dutyRef', '税费版本'),
          text('fundsRef', '收付款'),
          text('fundsVersion', '收付款的版本'),
          text('scopeRef', '申报范围'),
          text('procedureRef', '按哪个程序的规则判'),
          { path: 'coverage', label: '覆盖情况', kind: 'select', required: true, options: coverageOptions },
          { path: 'delta', label: '差额', kind: 'select', required: true, options: codes(['NO_DELTA', 'SHORT', 'EXCESS', 'PENDING']) },
          {
            path: 'validity',
            label: '有效性',
            kind: 'select',
            required: true,
            options: codes(['VALID', 'INVALIDATED', 'CONFLICTING', 'PENDING']),
          },
          text('basis', '凭什么把这笔钱对到这笔税费'),
        ],
      };
    case 'regulatory-credential':
      return {
        fields: [
          text('credentialId', '凭证号'),
          text('issuerRef', '签发机构'),
          text('holderRef', '持有人'),
          text('procedureRef', '适用程序'),
          { path: 'validFrom', label: '有效期自', kind: 'datetime', required: true },
          { path: 'validTo', label: '有效期至', kind: 'datetime', required: true, hint: '要晚于有效期自' },
          {
            path: 'uses',
            label: '次数额度',
            kind: 'integer',
            allowZero: true,
            omitWhenZero: true,
            // 领域把缺席与 0 同记成「来源未提供次数额度」，填 0 与不填装出同一份报文。
            hint: '原件写了可用几次才填；没写就空着',
          },
        ],
      };
  }
}
