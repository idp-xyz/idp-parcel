// 业务范围格的纯逻辑（node:test 直接测）。范围是本公司自己起的编号，各册的版本、合同、规则、价格靠它对到一起；
// 名册给编号配一个叫法。组件在 ScopePicker.tsx。

import type { ScopeNameRecord } from './api';
import type { PickerOption } from './PublicationFormFields';

/** 名册里的范围排成候选：叫法在前、编号在后，按编号排——同一份名册在各张表单上次序相同。 */
export function scopeOptionsOf(scopes: readonly ScopeNameRecord[]): PickerOption[] {
  return [...scopes]
    .sort((left, right) => left.scope.localeCompare(right.scope))
    .map((item) => ({ value: item.scope, label: `${item.name} · ${item.scope}` }));
}

export interface ScopeRegistrationDraft {
  scope: string;
  name: string;
}

export const emptyScopeRegistrationDraft: ScopeRegistrationDraft = { scope: '', name: '' };

/** 新登记一个范围前，本地先看这两格。答 null 即可以提交。编号撞没撞由服务端答。 */
export function scopeRegistrationProblem(draft: ScopeRegistrationDraft): string | null {
  const scope = draft.scope.trim();
  const name = draft.name.trim();
  if (scope === '' && name === '') return '范围编号和叫法都要填。';
  if (scope === '') return '还差范围编号。';
  if (name === '') return '还差叫法。';
  if (/\s/.test(scope)) return '范围编号里不能有空格。';
  return null;
}

/**
 * 登记口的答复读成一句话。done 为真即这个编号现在可以选了：新登上、或册上本来就是同一个叫法。
 * 同一编号已有另一个叫法时不覆盖（服务端的规矩），编号本身仍然可选，所以也算 done，只是话不一样。
 */
export function scopeRegistrationNote(outcome: string, draft: ScopeRegistrationDraft): { done: boolean; text: string } {
  const scope = draft.scope.trim();
  switch (outcome) {
    case 'SAVED':
      return { done: true, text: `已登记「${draft.name.trim()}」（${scope}），并选上了。` };
    case 'ALREADY_REGISTERED':
      return { done: true, text: `名册里已经有 ${scope}，叫法相同，直接选上了。` };
    case 'CONTENT_CONFLICT':
      return { done: true, text: `名册里已经有 ${scope}，叫法是另一个，没有改；这个编号已选上。` };
    default:
      return { done: false, text: `没有登上（${outcome}）。` };
  }
}
