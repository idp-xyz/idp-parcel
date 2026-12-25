import type { GuidedFieldSpec, GuidedFormDefinition, GuidedFormValues } from '../../components/guided-form/guided-forms';
import type { StatementDecisionKind } from './decisions';
import { declaredTotalProblem } from './statement-publication';

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({
  path,
  label,
  kind: 'text',
  required: true,
  ...extra,
});

const forms: Record<StatementDecisionKind, GuidedFormDefinition> = {
  'statement-publication': {
    fields: [
      text('account', '结算账户'),
      text('period', '账期'),
      text('version', '版本', { placeholder: 'v1' }),
      text('currency', '币种'),
      { path: 'charges', label: '费用', kind: 'string-list', hint: '勾上带走调整与赔付时可以不列' },
      { path: 'lastAttributionDate', label: '本期最后归属日', kind: 'date', required: true },
      text('declaredTotal', '申明总额', { hint: '照元写，默认是勾上的费用合计；勾上带走调整与赔付时只报费用' }),
      { path: 'cutOffAt', label: '截单时间', kind: 'datetime', required: true },
      {
        path: 'carryUnbilledAdjustments',
        label: '把还没出账的调整与赔付随这张单带走',
        kind: 'boolean',
        omitWhenFalse: true,
        hint: '勾上之后申明总额只报费用，费用可以一笔都不列',
      },
    ],
    validate: (_values, payload) => {
      const total = declaredTotalProblem(payload.declaredTotal, payload.currency);
      if (total) return total;
      if (!payload.carryUnbilledAdjustments && !payload.charges) return '请至少勾上一笔费用';
      return null;
    },
  },
  'statement-void': { fields: [text('statement', '对账单号'), text('basis', '作废依据')] },
  'late-charge-inclusion': {
    fields: [
      text('inclusion', '纳入标识'),
      text('statement', '原对账单号'),
      text('charge', '后到的已确认费用'),
      text('subsequentPeriod', '后续账期'),
    ],
  },
  'adjustment-inclusion': {
    fields: [
      text('inclusion', '纳入标识'),
      text('statement', '原对账单号'),
      text('adjustment', '已登记的调整'),
      text('subsequentPeriod', '后续账期'),
    ],
  },
};

export function settlementDecisionForm(kind: StatementDecisionKind): GuidedFormDefinition {
  return forms[kind];
}

type SettlementDecisionPrefill = Partial<Record<StatementDecisionKind, GuidedFormValues>>;

/** 点中的对账单带进作废与两种纳入。发布不带：发布形成的是新单。 */
export function statementDecisionPrefill(statement: string | null): SettlementDecisionPrefill {
  return statement
    ? { 'statement-void': { statement }, 'late-charge-inclusion': { statement }, 'adjustment-inclusion': { statement } }
    : {};
}
