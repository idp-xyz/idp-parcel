import type { QuoteLine, UseStep } from './quote-book';

// 客户点头之后，到「新运单按这套价算」要走的几步。差在哪一步由 quote-book 的 useOf 判，这里只排次序、配词。

export interface UseStepLine {
  label: string;
  state: 'done' | 'now' | 'wait';
}
const labels = ['客户接受', '开客户账户', '合同写明这套价', '发布这版价格', '新运单按它算'] as const;
const at: Record<UseStep, number> = { account: 1, contract: 2, products: 2, pending: 2, publish: 3, later: 4, yield: 4, clash: 4, stopped: 4, behind: 4, using: 5, replaced: 5, unknown: 1 };

export function stepsOf({ use }: Pick<QuoteLine, 'use'>): UseStepLine[] {
  if (!use) return [];
  // 等日子的可能是合同，也可能是价卡。
  const now = use.step === 'later' && use.contract ? 2 : at[use.step];
  return labels.map((label, i) => ({ label, state: i < now ? 'done' : i === now ? 'now' : 'wait' }));
}

export function quotationPublicationRequirementText(requirement: string | undefined): string {
  switch (requirement) {
    case 'REQUIRED':
      return '公司规定：报过价的价格，要先有客户接受才能发布。';
    case 'NOT_REQUIRED':
      return '公司规定：客户没接受也可以先发布价格。';
    default:
      return '报过价的价格，发布前要不要先有客户接受，公司还没定；没定之前不拦。';
  }
}

export const quotationPublicationRequirementOutcomeLabels: Record<string, string> = {
  RECORDED: '已保存。',
  ALREADY_RECORDED: '已经是这样定的，没有改动。',
  CONTENT_CONFLICT: '已经定过另一种，没有覆盖。',
};
