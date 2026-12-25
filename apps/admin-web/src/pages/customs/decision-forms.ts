// 「税费与扣货」整份 JSON 登记里，监管限制建立与解除两张表单的格子。
import type { GuidedFieldSpec, GuidedFormDefinition } from '../../components/guided-form/guided-forms';

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({ path, label, kind: 'text', required: true, ...extra });

const guardedActions = [
  { value: 'OUTBOUND_RELEASE', label: '出库' },
  { value: 'LOADING_DEPARTURE', label: '装载出发' },
  { value: 'CROSS_CUSTOMS_MOVEMENT', label: '跨关区移动' },
  { value: 'FINAL_DELIVERY', label: '交付' },
] as const;

export const restrictionForms: Record<'regulatory-restriction' | 'regulatory-restriction-release', GuidedFormDefinition> = {
  'regulatory-restriction': {
    fields: [
      text('restrictionId', '限制标识', { hint: '给这条限制起的标识，解除时要用' }),
      text('decision', '依据的海关结果', { hint: '那条海关结果的标识' }),
      { path: 'constrains', label: '限制哪几步', kind: 'choices', required: true, options: guardedActions },
    ],
  },
  'regulatory-restriction-release': { fields: [text('restrictionId', '要解除的限制'), text('result', '依据的海关结果', { hint: '那条放行或决定的标识' })] },
};
