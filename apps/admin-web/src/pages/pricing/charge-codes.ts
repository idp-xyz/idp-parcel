// 「费用代码」签的登记表单与答案（POST /pricing-charge-code-registrations）：一个代码、一个名称。改名照同一个代码再登一次，
// 追加一版，旧名称留在记录里；同一代码、同一名称再登读回原样。纯函数，node:test 钉着；组件只负责摆。

import { postMasterData, type ApiResult } from '../catalogue-api';
import { scopeLabels } from '../../vocabulary/status';
import type { ChargeCodeCatalogue } from '../../vocabulary/charge-code-catalogue';
import { afterPricingWrite } from './pricing-writes';

export const chargeCodeRegistrationPath = '/pricing-charge-code-registrations';

/** 与计价领域 ChargeCode 的判据同一条：大写字母开头，只含大写字母、数字与下划线。 */
export const chargeCodeShape = /^[A-Z][A-Z0-9_]*$/;
const maxNameLength = 40;

export interface ChargeCodeDraft {
  chargeCode: string;
  name: string;
}

export interface ChargeCodeRegistrationAnswer {
  outcome: string;
  chargeCode?: string;
  field?: string;
}

export const chargeCodeRegistrationOutcomeLabels: Record<string, string> = {
  REGISTERED: '已登记',
  ALREADY_REGISTERED: '这个代码已经是这个名称，没有变化',
  NOT_ACCEPTED: '没有登记：代码或名称不合规',
};

/** 未受理时按服务端点名的那一格说清楚。 */
export function chargeCodeRefusalText(answer: ChargeCodeRegistrationAnswer): string {
  if (answer.outcome !== 'NOT_ACCEPTED') return chargeCodeRegistrationOutcomeLabels[answer.outcome] ?? answer.outcome;
  if (answer.field === 'chargeCode') return '没有登记：代码只能是大写字母、数字和下划线，且以字母开头';
  if (answer.field === 'name') return `没有登记：名称不能为空，最多 ${maxNameLength} 个字`;
  return chargeCodeRegistrationOutcomeLabels.NOT_ACCEPTED;
}

/** 输入时就规整成代码的写法：小写转大写，空格与连字符换成下划线。 */
export function normalizeChargeCode(text: string): string {
  return text.toUpperCase().replace(/[\s-]+/g, '_');
}

export function chargeCodeDraftProblems(draft: ChargeCodeDraft): string[] {
  const problems: string[] = [];
  if (!chargeCodeShape.test(draft.chargeCode.trim())) problems.push('代码只能是大写字母、数字和下划线，且以字母开头');
  const name = draft.name.trim();
  if (name === '') problems.push('请填写名称');
  else if ([...name].length > maxNameLength) problems.push(`名称最多 ${maxNameLength} 个字`);
  return problems;
}

/**
 * 常用代码：随产品发布的参考译法里、目录上还没有的那些，登记时点一下就带出代码与参考名称。内置的最低、最高收费不必登，
 * 不列。
 */
export function suggestedChargeCodes(catalogue: ChargeCodeCatalogue): { code: string; name: string }[] {
  const present = new Set(catalogue.entries.map((entry) => entry.chargeCode));
  return Object.entries(scopeLabels('charge-code'))
    .filter(([code]) => !present.has(code) && code !== 'MINIMUM_CHARGE' && code !== 'MAXIMUM_CHARGE')
    .map(([code, name]) => ({ code, name }));
}

export function registerChargeCode(draft: ChargeCodeDraft): Promise<ApiResult<ChargeCodeRegistrationAnswer>> {
  return afterPricingWrite(
    postMasterData<ChargeCodeRegistrationAnswer>(chargeCodeRegistrationPath, {
      chargeCode: draft.chargeCode.trim(),
      name: draft.name.trim(),
    }),
  );
}
