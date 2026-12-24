import type { GuidedFieldSpec, GuidedFormDefinition } from '../../components/guided-form/guided-forms';
import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { postMasterData } from '../catalogue-api';

/**
 * 定渠道的登记口：一个业务范围里出面单时从哪几家渠道里选——客户有没有渠道约束、各家凭哪条账号使用授权、哪份供应商协议、哪张
 * 采购价卡。这几样都是租户取值，没有默认；一家没登进来就不参加比价，整个业务范围没登过就比不了价。每次登记是该范围的一条新修订，
 * 此后按最新一条取。协议与价卡的版本两格留空即随协议换版、随价卡调价，比价时认那一刻在用的那一版；填了即锁定那一版。协议与价卡
 * 换版是常态，所以留空在前、锁定要人显式填，同供应商协议约定价卡的两种写法。
 *
 * 本文件是「其他登法」里逐格填写的那一张；平常用的是面单页「渠道怎么选」里的表单，两张走同一口。
 */

export const channelSelectionSourcingEndpoint = '/channel-selection-sourcing-registrations';

const channelSelectionSourcingOutcomeLabels: Record<string, string> = {
  REGISTERED: '登记好了：这个业务范围此后照它比价',
};

const constraintLabels: Record<string, string> = {
  UNCONSTRAINED: '客户没有渠道约束',
  CONSTRAINED: '只许点名的渠道',
};

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({ path, label, kind: 'text', required: true, ...extra });

const channelSelectionSourcingForm: GuidedFormDefinition = {
  fields: [
    text('scope', '业务范围'),
    {
      path: 'constraint',
      label: '客户渠道约束',
      kind: 'select',
      required: true,
      options: Object.entries(constraintLabels).map(([value, label]) => ({ value, label })),
    },
    { path: 'allowedChannels', label: '许用的渠道', kind: 'string-list', hint: '约束为「只许点名的渠道」时填，一行一个；没有约束时留空' },
    text('pricingScope', '采购价卡所在的计价范围', { hint: '各家的采购价卡要登在这个计价范围下，才比得到一起' }),
    {
      path: 'candidates',
      label: '从哪几家里选',
      kind: 'rows',
      rowLabel: '渠道',
      hint: '一家渠道一行；没登进来的不参加比价。账号使用授权要授给、供应商协议要由这一票的签约公司签——按单核对，不在这里填',
      rowFields: [
        text('candidate', '渠道'),
        text('authorization', '账号使用授权'),
        text('agreement', '供应商协议'),
        text('agreementVersion', '协议版本', {
          required: false,
          hint: '留空即随协议换版：比价时认那一刻在用的那一版。填了即锁定这一版（锁价合同），那一版不在用了这家就不参加比价',
        }),
        text('buyPlan', '采购价卡方案'),
        text('buyPlanVersion', '价卡版本', {
          required: false,
          hint: '留空即随价卡调价：比价时认那一刻在用的那一版。填了即锁定这一版，那一版不在用了这家就算不出价',
        }),
      ],
    },
  ],
  validate: (_values, payload) => {
    const allowed = Array.isArray(payload.allowedChannels) ? payload.allowedChannels.length : 0;
    if (payload.constraint === 'CONSTRAINED' && allowed === 0) return '约束为「只许点名的渠道」时，至少点名一个许用的渠道';
    if (payload.constraint === 'UNCONSTRAINED' && allowed > 0) return '客户没有渠道约束时，许用的渠道要留空';
    const rows = Array.isArray(payload.candidates) ? (payload.candidates as Record<string, unknown>[]) : [];
    const seen = new Set<unknown>();
    for (const row of rows) {
      if (seen.has(row.candidate)) return `渠道 ${String(row.candidate)} 登了两行`;
      seen.add(row.candidate);
    }
    return null;
  },
};

/** 「其他登法」里的那一项。 */
export const channelSelectionSourcingTarget: RegistrationTarget = {
  id: 'sourcing',
  label: '定渠道',
  title: '定一个业务范围从哪几家渠道里选',
  endpoint: `POST ${channelSelectionSourcingEndpoint}`,
  snapshotHint:
    '请填 scope（业务范围）、constraint（UNCONSTRAINED 客户没有渠道约束 / CONSTRAINED 只许点名的渠道）、allowedChannels（约束时点名的渠道）、' +
    'pricingScope（采购价卡所在的计价范围）、candidates（一家一条：candidate、authorization、agreement、buyPlan；agreementVersion、buyPlanVersion ' +
    '不给即随协议换版、随价卡调价，给了即锁定那一版）。' +
    '登记是整份替换：这一次没列的渠道此后不参加比价。需要持有「登记渠道择优取数」的授予。',
  form: channelSelectionSourcingForm,
  submit: (snapshot) => postMasterData<RegistrationResponseBody>(channelSelectionSourcingEndpoint, snapshot),
  outcomeLabels: channelSelectionSourcingOutcomeLabels,
};
